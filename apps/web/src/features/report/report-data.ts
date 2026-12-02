import type { components } from '@labconnect/api-contract';
import { api } from '@/lib/api';

type Schemas = components['schemas'];
export type LabReportView = Schemas['LabReportView'];
export type CustomerReportView = Schemas['CustomerReportView'];
export type LabReportVersion = Schemas['ReportVersion'];
export type TimelineEntry = Schemas['BookingTimelineEntry'];

/** The booking's report as the caller's party sees it (`getBookingReport`), or `null`. */
export async function loadReport(
  token: string,
  bookingId: string,
): Promise<LabReportView | CustomerReportView | null> {
  try {
    const { data } = await api(token).GET('/bookings/{id}/report', {
      params: { path: { id: bookingId } },
    });
    return data ?? null;
  } catch {
    return null;
  }
}

/** The booking timeline, oldest first (`getBookingTimeline`), or `null` when it cannot be read. */
export async function loadTimeline(
  token: string,
  bookingId: string,
): Promise<TimelineEntry[] | null> {
  try {
    const { data } = await api(token).GET('/bookings/{id}/timeline', {
      params: { path: { id: bookingId }, query: { limit: 100 } },
    });
    return data?.data ?? null;
  } catch {
    return null;
  }
}
