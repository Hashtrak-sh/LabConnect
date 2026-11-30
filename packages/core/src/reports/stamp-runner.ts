import { createHash } from 'node:crypto';
import { type PrismaClient, uuidv7, withDbContext } from '@labconnect/database';
import { cleanKey, type FilesConfig } from '../files/keys.js';
import type { ObjectStorage } from '../files/storage.js';
import type { Clock } from '../platform/clock.js';
import { stampReportPdf } from './stamp-pdf.js';

/**
 * The stamp job (ADR-014, FILES_AND_REPORTS.md section 3): for each version IN_REVIEW without a
 * stamped copy, read the original, check it still has the hash recorded when it was validated,
 * stamp the verification QR on a copy, store the copy as a `CLEAN` `REPORT_STAMPED` file and
 * record it on the version. Publication (T-21) waits for this. A version whose stamping fails is
 * left as it is and tried again on the next pass ("Preparing for review"); only counts are
 * reported, never anything about a report.
 *
 * It polls the database rather than consuming an event: the version row is the work list, so a
 * lost message or a crash between steps cannot leave a version unstamped.
 */

/** The report original's limit (FILES_AND_REPORTS.md section 1), with room for the stamp. */
const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;

export interface ReportStampDeps {
  prisma: Pick<PrismaClient, '$transaction'>;
  storage: ObjectStorage;
  clock: Clock;
  files: () => FilesConfig;
  /** The public web origin; the QR encodes `<origin>/v/<verificationCode>`. */
  verifyBaseUrl: string;
}

export interface ReportStampRunResult {
  stamped: number;
  failed: number;
}

interface PendingRow {
  id: string;
  verification_code: string;
  customer_org_id: string;
  lab_org_id: string;
  bucket: string;
  object_key: string;
  sha256: Uint8Array;
}

export function verifyUrlOf(baseUrl: string, verificationCode: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/v/${verificationCode}`;
}

export class ReportStampRunner {
  constructor(private readonly deps: ReportStampDeps) {}

  async runOnce(batchSize = 10): Promise<ReportStampRunResult> {
    const pending = await withDbContext(
      this.deps.prisma,
      { kind: 'system' },
      (tx) => tx.$queryRaw<PendingRow[]>`
        SELECT v.id::text AS id, v.verification_code, v.customer_org_id::text AS customer_org_id,
               v.lab_org_id::text AS lab_org_id, f.bucket, f.object_key, f.sha256
          FROM report_version v JOIN file_object f ON f.id = v.original_file_id
         WHERE v.status = 'IN_REVIEW' AND v.stamped_file_id IS NULL
           AND f.scan_status = 'CLEAN' AND f.sha256 IS NOT NULL
         ORDER BY v.submitted_at, v.id
         LIMIT ${batchSize}`,
    );
    let stamped = 0;
    let failed = 0;
    for (const row of pending) {
      try {
        if (await this.stampOne(row)) stamped += 1;
      } catch {
        failed += 1; // counted, not logged: the next pass tries again
      }
    }
    return { stamped, failed };
  }

  private async stampOne(row: PendingRow): Promise<boolean> {
    const { storage, clock } = this.deps;
    const original = await storage.read(row.bucket, row.object_key, {
      maxBytes: MAX_ORIGINAL_BYTES,
    });
    const digest = createHash('sha256').update(original).digest();
    if (!digest.equals(Buffer.from(row.sha256))) {
      throw new Error('The stored original does not match its recorded hash.');
    }
    const copy = await stampReportPdf(original, {
      verifyUrl: verifyUrlOf(this.deps.verifyBaseUrl, row.verification_code),
      verificationCode: row.verification_code,
    });
    const stampedSha = createHash('sha256').update(copy).digest();
    const config = this.deps.files();
    const fileId = uuidv7(clock.now().getTime());
    const key = cleanKey(config, 'REPORT_STAMPED', fileId);
    const put = await storage.putObject({
      bucket: config.bucket,
      key,
      bytes: copy,
      contentType: 'application/pdf',
    });
    return withDbContext(this.deps.prisma, { kind: 'system' }, async (tx) => {
      const current = await tx.$queryRaw<{ status: string; stamped_file_id: string | null }[]>`
        SELECT status::text AS status, stamped_file_id::text AS stamped_file_id
          FROM report_version WHERE id = ${row.id}::uuid FOR UPDATE`;
      const version = current[0];
      // Returned or stamped by another pass meanwhile: the stored copy is left unreferenced.
      if (version?.status !== 'IN_REVIEW' || version.stamped_file_id !== null) return false;
      const now = clock.now();
      await tx.fileObject.create({
        data: {
          id: fileId,
          ownerOrgId: row.lab_org_id,
          customerOrgId: row.customer_org_id,
          labOrgId: row.lab_org_id,
          purpose: 'REPORT_STAMPED',
          bucket: config.bucket,
          objectKey: key,
          objectVersionId: put.versionId ?? null,
          declaredContentType: 'application/pdf',
          detectedContentType: 'application/pdf',
          sizeBytes: BigInt(copy.byteLength),
          sha256: stampedSha,
          scanStatus: 'CLEAN',
          scanCompletedAt: now,
          retentionClass: 'REPORT_STAMPED',
        },
      });
      await tx.reportVersion.update({
        where: { id: row.id },
        data: {
          stampedFileId: fileId,
          stampedSha256: stampedSha,
          updatedAt: now,
          lockVersion: { increment: 1 },
        },
      });
      return true;
    });
  }
}
