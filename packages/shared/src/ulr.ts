/** A ULR as NABL prints it, for example TC123426000000001F: no spaces or dashes, upper case. */
const ULR = /^TC\d{6,26}[FP]$/;

/** The ULR in its one stored form (spaces and dashes dropped, upper case), or `null`. */
export function normaliseUlr(raw: string): string | null {
  const ulr = raw.replaceAll(/[\s-]/g, '').toUpperCase();
  return ULR.test(ulr) ? ulr : null;
}
