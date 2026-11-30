import {
  type FilesScannerMode,
  isDeployedEnvironment,
  isDevScanEnabled,
  QUEUES,
  queueUrlsFromEnv,
  readFilesScannerMode,
} from '@labconnect/core';

export interface FilesWorkerConfig {
  /** Both a worker database and a bucket are configured. Otherwise no files job starts. */
  enabled: boolean;
  /** `QUEUE_URL_LC_FILES` is set: scan results are consumed from the queue. */
  consumeQueue: boolean;
  /** `FILES_DEV_AUTO_SCAN=true` in development or test: uploads are scanned by the fake scanner. */
  devScan: boolean;
  /** `FILES_SCANNER`: whose scan results are trusted. `guardduty` by default; `fake` only in development and test. */
  scanner: FilesScannerMode;
  intervalMs: number;
  batchSize: number;
  /**
   * `WEB_BASE_URL`: the public web origin the report QR points to (`<origin>/v/<code>`). On a
   * developer machine it defaults to the Next.js dev server; in a deployed environment it is
   * required, so a stamped report never points to localhost.
   */
  webBaseUrl: string;
}

function positiveInteger(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
  return value;
}

/**

 * Throws `DevScanForbiddenError` when `FILES_SCANNER=fake` or `FILES_DEV_AUTO_SCAN=true` is set outside development
 * and test, so a misconfigured deployment refuses to start instead of running a fake scanner.
 */
export function readFilesWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): FilesWorkerConfig {
  const scanner = readFilesScannerMode(env);
  const enabled = Boolean(env.WORKER_DATABASE_URL) && Boolean(env.FILES_BUCKET);
  const raw = env.WEB_BASE_URL?.trim();
  if ((raw === undefined || raw === '') && enabled && isDeployedEnvironment(env)) {
    throw new Error('WEB_BASE_URL is not set. The report QR needs it (see .env.example).');
  }
  const base = raw === undefined || raw === '' ? 'http://localhost:3000' : raw;
  if (!/^https?:\/\/[^\s/]+/.test(base)) {
    throw new RangeError('WEB_BASE_URL must be an http(s) URL.');
  }
  return {
    enabled,
    consumeQueue: queueUrlsFromEnv(env)[QUEUES.files] !== undefined,
    devScan: isDevScanEnabled(env),
    scanner,
    intervalMs: positiveInteger(env, 'FILES_POLL_INTERVAL_MS', 2_000),
    batchSize: positiveInteger(env, 'FILES_POLL_BATCH_SIZE', 10),
    webBaseUrl: base.replace(/\/+$/, ''),
  };
}
