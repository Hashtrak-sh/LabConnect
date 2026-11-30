import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { actionGate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { isSameSiteRequest, REPORT_DOWNLOAD_ROLES } from '@/features/report/report-model';
import { api } from '@/lib/api';
import { webOrigin } from '@/lib/session';

/**
 * A report download (`createReportDownloadUrl`): the API checks who may open which copy and logs
 * the download; this server then sends the browser to the 15-minute pre-signed URL. The URL is
 * never logged or kept, and the answer is never cached.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const noStore = { 'Cache-Control': 'no-store' };
  const { id } = await params;
  if (!isSameSiteRequest(request.headers, webOrigin())) {
    return new NextResponse(null, { status: 403, headers: noStore });
  }
  const gate = await actionGate(REPORT_DOWNLOAD_ROLES);
  if (!gate.ok && gate.reason === 'signed-out') {
    // A link followed after the session ended: sign in again (the sign-in page returns home).
    return NextResponse.redirect(new URL('/sign-in', webOrigin()), {
      status: 303,
      headers: noStore,
    });
  }
  if (!gate.ok) {
    const status = gate.reason === 'signed-out' ? 401 : gate.reason === 'forbidden' ? 403 : 503;
    return new NextResponse(null, { status, headers: noStore });
  }
  if (!isUuid(id)) return new NextResponse(null, { status: 404, headers: noStore });
  try {
    const { data, response } = await api(gate.token).POST('/report-versions/{id}/download-url', {
      params: { path: { id }, header: { 'Idempotency-Key': randomUUID() } },
    });
    if (data === undefined) {
      const status = [401, 403, 404].includes(response.status) ? response.status : 502;
      return new NextResponse(null, { status, headers: noStore });
    }
    return NextResponse.redirect(data.downloadUrl, { status: 303, headers: noStore });
  } catch {
    return new NextResponse(null, { status: 503, headers: noStore });
  }
}
