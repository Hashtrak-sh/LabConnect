import { qrPath } from '@/features/enrol/otpauth';
import { formatClock } from '@/lib/format';
import { type MessageKey, t } from '@/lib/i18n';
import type { BookingHandover } from './pay-model';

/** A QR code drawn as one SVG path (no image request, prints sharp). The payload is ids and a signature only. */
export function QrImage({
  payload,
  label,
  className = 'size-40',
}: {
  payload: string;
  label: string;
  className?: string;
}) {
  const qr = qrPath(payload);
  const size = String(qr.size);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={`${className} max-w-full rounded-md border border-border bg-white`}
    >
      <path d={qr.d} fill="#000" />
    </svg>
  );
}

/** The site's receiving hours, one line per weekday (as on the lab page, B2). */
export function ReceivingHours({ hours }: { hours: BookingHandover['receivingHours'] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {[1, 2, 3, 4, 5, 6, 7].map((weekday) => {
        const windows = hours.filter((w) => w.weekday === weekday);
        return (
          <div key={weekday} className="contents">
            <dt className="font-medium">{t(`lab.weekday${String(weekday)}` as MessageKey)}</dt>
            <dd>
              {windows.length === 0
                ? t('lab.hoursClosed')
                : windows
                    .map(
                      (w) =>
                        `${formatClock(w.opensAt)} – ${formatClock(w.closesAt)}${
                          w.cutoffAt === null
                            ? ''
                            : ` · ${t('lab.hoursCutoff', { time: formatClock(w.cutoffAt) })}`
                        }`,
                    )
                    .join(', ')}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
