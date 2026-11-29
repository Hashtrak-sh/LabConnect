import { type NextRequest, NextResponse } from 'next/server';
import { actionGate } from '@/features/access/access';
import { isUuid } from '@/features/common/problem';
import { LABEL_ROLES, labelFormatOf } from '@/features/payment/pay-model';
import { apiBaseUrl } from '@/lib/api';

/**
 * The label sheet (`getBookingLabels`) through this server: the browser never calls the API
 * itself (BFF), and the PDF is passed on unchanged. The API checks the role and the booking, and
 * logs every print; here only the session, the id and the format are checked. Never cached.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const gate = await actionGate(LABEL_ROLES);
  if (!gate.ok) {
    const status = gate.reason === 'signed-out' ? 401 : gate.reason === 'forbidden' ? 403 : 503;
    return new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!isUuid(id)) return new NextResponse(null, { status: 404 });
  const format = labelFormatOf(request.nextUrl.searchParams.get('format'));
  let upstream: Response;
  try {
    upstream = await fetch(
      `${apiBaseUrl()}/bookings/${id}/labels.pdf?format=${encodeURIComponent(format)}`,
      {
        headers: { Authorization: `Bearer ${gate.token}`, Accept: 'application/pdf' },
        cache: 'no-store',
      },
    );
  } catch {
    return new NextResponse(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!upstream.ok || upstream.body === null) {
    // The API's problem is not shown to the browser; the labels page explains what to do.
    const status = [401, 403, 404, 409].includes(upstream.status) ? upstream.status : 502;
    return new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });
  }
  return new NextResponse(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition':
        upstream.headers.get('content-disposition') ?? 'attachment; filename="labels.pdf"',
      'Cache-Control': 'no-store',
    },
  });
}
