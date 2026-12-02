import { describe, expect, it } from 'vitest';
import { loadMe, signInWithVerifiedEmail } from '../../src/index.js';
import {
  META,
  addMember,
  createCustomer,
  createUser,
  uniqueEmail,
  useIdentity,
} from './identity-support.js';

// P3-03: sign-in, first-time users, sessions and /me against the real tables.

describe('sign-in after a verified email', () => {
  const { db, deps, clock, asSystem, asUser, owner } = useIdentity();

  const signIn = (email: string) =>
    asSystem((tx) => signInWithVerifiedEmail(tx, deps, { email, meta: META }));

  it('creates a customer on first sign-in: ACTIVE, email verified, a full session, no membership', async () => {
    const email = uniqueEmail('new.customer');
    const outcome = await signIn(email.toUpperCase());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome).toMatchObject({ userCreated: true });
    expect(outcome.issued.refreshToken).toBeTypeOf('string');
    expect(outcome.issued.session.activeMembershipId).toBeNull();

    const user = await db().query<{
      email: string;
      status: string;
      email_verified_at: Date;
      full_name: string;
      last_login_at: Date;
    }>('SELECT * FROM app_user WHERE id = $1', [outcome.userId]);
    expect(user.rows[0]).toMatchObject({ email, status: 'ACTIVE', full_name: email.split('@')[0] });
    expect(user.rows[0]?.email_verified_at.toISOString()).toBe(clock.now().toISOString());

    const audit = await db().query<{ action: string; actor_user_id: string; after: unknown }>(
      `SELECT action, actor_user_id, after FROM audit_log
        WHERE actor_user_id = $1 ORDER BY occurred_at, action`,
      [outcome.userId],
    );
    expect(audit.rows.map((row) => row.action).sort()).toEqual(['auth.signin', 'user.create']);
    expect(JSON.stringify(audit.rows)).not.toContain(email);
    expect(JSON.stringify(audit.rows)).not.toContain(outcome.issued.refreshToken);
  });

  it('signs an existing user in without creating another, on their oldest membership', async () => {
    const customer = await owner((tx) => createCustomer(tx));
    const second = await owner((tx) => createCustomer(tx, { segment: 'INDIVIDUAL' }));
    await owner((tx) =>
      addMember(tx, customer.requester ?? '', second.organisationId, 'CUSTOMER_ADMIN'),
    );
    const email = (
      await db().query<{ email: string }>('SELECT email FROM app_user WHERE id = $1', [
        customer.requester,
      ])
    ).rows[0]?.email;
    const outcome = await signIn(email ?? '');
    expect(outcome).toMatchObject({ ok: true, userCreated: false });
    if (!outcome.ok) return;
    expect(outcome.userId).toBe(customer.requester);
    const me = await asUser(outcome.userId, (tx) =>
      loadMe(tx, {
        userId: outcome.userId,
        sessionMembershipId: outcome.issued.session.activeMembershipId,
      }),
    );
    expect(me.memberships).toHaveLength(2);
    expect(me.activeMembershipId).toBe(me.memberships[0]?.id);
    expect(me.memberships[0]?.organisation.id).toBe(customer.organisationId);
    expect(me.memberships[0]?.roles).toEqual(['CUSTOMER_REQUESTER']);
    expect(me.permissions.length).toBeGreaterThan(0);
    const count = await db().query<{ n: string }>(
      'SELECT count(*) AS n FROM app_user WHERE email = $1',
      [email],
    );
    expect(count.rows[0]?.n).toBe('1');
  });

  it('ignores a membership that is deactivated or whose role was revoked', async () => {
    const customer = await owner((tx) => createCustomer(tx));
    await owner(async (tx) => {
      const membership = await tx.membership.findFirstOrThrow({
        where: { userId: customer.finance },
      });
      await tx.membershipRole.updateMany({
        where: { membershipId: membership.id },
        data: { revokedAt: clock.now() },
      });
    });
    const email = (
      await db().query<{ email: string }>('SELECT email FROM app_user WHERE id = $1', [
        customer.finance,
      ])
    ).rows[0]?.email;
    expect(await signIn(email ?? '')).toMatchObject({ ok: true });
  });

  it('refuses a disabled user without saying why', async () => {
    const userId = await owner((tx) =>
      createUser(tx, { email: uniqueEmail('off'), fullName: 'Off' }),
    );
    await db().query("UPDATE app_user SET status = 'DISABLED' WHERE id = $1", [userId]);
    const email = (
      await db().query<{ email: string }>('SELECT email FROM app_user WHERE id = $1', [userId])
    ).rows[0]?.email;
    const before = await db().query<{ n: string }>('SELECT count(*) AS n FROM user_session');
    expect(await signIn(email ?? '')).toEqual({ ok: false, reason: 'DISABLED' });
    const after = await db().query<{ n: string }>('SELECT count(*) AS n FROM user_session');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('lets an invited user in without activating them', async () => {
    const email = uniqueEmail('invited');
    const userId = await owner((tx) => createUser(tx, { email, fullName: 'Invited' }));
    await db().query(
      "UPDATE app_user SET status = 'INVITED', email_verified_at = NULL WHERE id = $1",
      [userId],
    );
    expect(await signIn(email)).toMatchObject({ ok: true, userCreated: false });
    const row = await db().query<{ status: string; email_verified_at: Date | null }>(
      'SELECT status, email_verified_at FROM app_user WHERE id = $1',
      [userId],
    );
    expect(row.rows[0]?.status).toBe('INVITED');
    expect(row.rows[0]?.email_verified_at).not.toBeNull();
  });

  it('creates one user when two first sign-ins race', async () => {
    const email = uniqueEmail('race');
    const results = await Promise.all([signIn(email), signIn(email)]);
    expect(results.every((result) => result.ok)).toBe(true);
    const count = await db().query<{ n: string }>(
      'SELECT count(*) AS n FROM app_user WHERE email = $1',
      [email],
    );
    expect(count.rows[0]?.n).toBe('1');
    expect(results.filter((result) => result.ok && result.userCreated)).toHaveLength(1);
  });
});
