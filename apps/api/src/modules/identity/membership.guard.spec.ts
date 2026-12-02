import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { IdentityError, type CurrentActor } from '@labconnect/core';
import { describe, expect, it, vi } from 'vitest';
import { DomainError } from '../../common/domain-error.js';
import { MembershipGuard } from './membership.guard.js';
import type { AuthenticatedSession, IdentityService } from './identity.service.js';

const NOW = '2026-11-25T10:00:00Z';
const session = (): AuthenticatedSession => ({
  rowId: 'r',
  sessionId: 's',
  userId: 'u',
  activeMembershipId: 'm',
  startedAt: new Date(NOW),
  expiresAt: new Date(NOW),
});

function contextFor(
  controller: new () => object,
  request: Record<string, unknown>,
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Reflect.get(controller.prototype, 'handler') as () => void,
    getClass: () => controller,
  } as unknown as ExecutionContext;
}
class Plain {
  handler(): void {
    /* a route */
  }
}

const failure = async (promise: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    return error instanceof DomainError ? error : new Error('not a DomainError');
  }
  return undefined;
};

describe('MembershipGuard', () => {
  const actor = { userId: 'u' } as CurrentActor;
  const identityWith = (resolveActor: IdentityService['resolveActor']) =>
    ({ resolveActor }) as unknown as IdentityService;

  it('stores the resolved actor on the request', async () => {
    const resolveActor = vi.fn().mockResolvedValue(actor);
    const request = { authSession: session(), headers: {} };
    const guard = new MembershipGuard(identityWith(resolveActor));
    await expect(guard.canActivate(contextFor(Plain, request))).resolves.toBe(true);
    expect((request as { actor?: unknown }).actor).toBe(actor);
    expect(resolveActor).toHaveBeenCalledWith(request.authSession, undefined);
  });

  it('passes X-Active-Membership on as a choice among the user memberships, and nothing else of the request', async () => {
    const resolveActor = vi.fn().mockResolvedValue(actor);
    const request = {
      authSession: session(),
      headers: { 'x-active-membership': 'm-2', 'x-org-id': 'org-evil', 'x-organisation-id': 'e' },
      body: { orgId: 'org-evil', organisationId: 'org-evil' },
      query: { orgId: 'org-evil' },
      params: { orgId: 'org-evil' },
    };
    await new MembershipGuard(identityWith(resolveActor)).canActivate(contextFor(Plain, request));
    expect(resolveActor).toHaveBeenCalledWith(request.authSession, 'm-2');
    expect(resolveActor).toHaveBeenCalledTimes(1);
  });

  it('treats a repeated header as naming nothing the user owns', async () => {
    const resolveActor = vi.fn().mockResolvedValue(actor);
    const request = { authSession: session(), headers: { 'x-active-membership': ['a', 'b'] } };
    await new MembershipGuard(identityWith(resolveActor)).canActivate(contextFor(Plain, request));
    expect(resolveActor).toHaveBeenCalledWith(request.authSession, '');
  });

  it('fails closed with 401 when AuthGuard did not run first', async () => {
    const guard = new MembershipGuard(identityWith(vi.fn()));
    const error = await failure(() => guard.canActivate(contextFor(Plain, { headers: {} })));
    expect(error).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('turns a refusal of the core into the catalogued problem, and lets other errors through', async () => {
    const refuse = (code: 'FORBIDDEN' | 'NOT_FOUND') =>
      new MembershipGuard(identityWith(vi.fn().mockRejectedValue(new IdentityError(code))));
    const request = () => ({ authSession: session(), headers: {} });
    for (const code of ['FORBIDDEN', 'NOT_FOUND'] as const) {
      const error = await failure(refuse(code).canActivate(contextFor(Plain, request())));
      expect(error).toMatchObject({ code });
    }
    const crash = new MembershipGuard(
      identityWith(vi.fn().mockRejectedValue(new Error('db down'))),
    );
    const error = await failure(crash.canActivate(contextFor(Plain, request())));
    expect(error).not.toBeInstanceOf(DomainError);
  });
});
