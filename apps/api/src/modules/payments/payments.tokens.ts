/** The environment the payments module reads. Replaced in tests. */
export const PAYMENTS_ENV = Symbol('PAYMENTS_ENV');
export type PaymentsEnv = Record<string, string | undefined>;
