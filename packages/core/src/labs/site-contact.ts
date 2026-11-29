import type { Prisma } from '@labconnect/database';

/** The contact a lab site gives its customers (`ContactPerson`). */
export interface LabSiteContactView {
  name: string | null;
  phone: string | null;
  email: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value : null;

/**
 * The contact a lab site set for its customers (`lab_site_private.public_contact`), or `null`
 * when it set none. `lab_site_private` is visible to the lab only (RLS), so the caller runs this
 * under a system scope, and only after deciding that the reader may see it (the customer of a
 * paid booking).
 */
export async function labSitePublicContact(
  tx: Prisma.TransactionClient,
  labSiteId: string,
): Promise<LabSiteContactView | null> {
  const found = await tx.labSitePrivate.findFirst({
    where: { labSiteId },
    select: { publicContact: true },
  });
  const stored = found?.publicContact;
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null;
  const record = stored as Record<string, unknown>;
  const contact = { name: text(record.name), phone: text(record.phone), email: text(record.email) };
  return contact.name === null && contact.phone === null && contact.email === null ? null : contact;
}

/** What a customer needs to drop a sample at a site (FR-LOG-02): the receiving hours and the site's instructions. */
export interface LabSiteDropInfoView {
  submissionInstructions: string | null;
  receivingHours: { weekday: number; opensAt: string; closesAt: string; cutoffAt: string | null }[];
}

/**
 * The site's receiving hours and submission instructions, for the handover of a paid booking
 * (`getBookingHandover`). A read for display: call it only after the booking read has shown that
 * the caller may see the booking (MODULE_BOUNDARIES rule 3, as `labSitePublicContact`).
 */
export async function labSiteDropInfo(
  tx: Prisma.TransactionClient,
  labSiteId: string,
): Promise<LabSiteDropInfoView> {
  const site = await tx.labSite.findFirst({
    where: { id: labSiteId },
    select: { submissionInstructions: true },
  });
  const hours = await tx.$queryRaw<
    { weekday: number; opens_at: string; closes_at: string; cutoff_at: string | null }[]
  >`
    SELECT weekday::int AS weekday, to_char(opens_at, 'HH24:MI') AS opens_at,
           to_char(closes_at, 'HH24:MI') AS closes_at, to_char(cutoff_at, 'HH24:MI') AS cutoff_at
      FROM receiving_hours WHERE lab_site_id = ${labSiteId}::uuid
     ORDER BY weekday, opens_at`;
  return {
    submissionInstructions: text(site?.submissionInstructions),
    receivingHours: hours.map((row) => ({
      weekday: row.weekday,
      opensAt: row.opens_at,
      closesAt: row.closes_at,
      cutoffAt: row.cutoff_at,
    })),
  };
}
