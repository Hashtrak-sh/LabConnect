import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { IdentityError } from '@labconnect/core';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../common/domain-error.js';
import { AuthGuard } from './auth.guard.js';
import type { AuthenticatedSession, IdentityService } from './identity.service.js';

const session = (): AuthenticatedSession => ({
  rowId: 'row',
  sessionId: 'sid',
  userId: 'user',
  activeMembershipId: null,
  startedAt: new Date(0),
  expiresAt: new Date(1),
});

class Plain {
  handler(): void {
    /* a route */
  }
}

function contextFor(
  controller: new () => { handler(): void },
  headers: Record<string, string | undefined>,
): {
  context: ExecutionContext;
  request: { headers: Record<string, string | undefined>; authSession?: unknown };
} {
  const request: { headers: Record<string, string | undefined>; authSession?: unknown } = {
    headers,
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Reflect.get(controller.prototype, 'handler') as () => void,
    getClass: () => controller,
  } as unknown as ExecutionContext;
  return { context, request };
}

function guardWith(authenticate: (token: string) => Promise<AuthenticatedSession>) {
  return new AuthGuard({ authenticate } as unknown as IdentityService);
}

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return (error as DomainError).code;
  }
  return 'OK';
};

describe('AuthGuard', () => {
  it('lets a valid session through and stores it on the request', async () => {
    const guard = guardWith(() => Promise.resolve(session()));
    const { context, request } = contextFor(Plain, { authorization: 'Bearer abc.def.ghi' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.authSession).toMatchObject({ userId: 'user' });
  });

  it('passes the bare token, not the header, to the identity service', async () => {
    let seen = '';
    const guard = guardWith((token) => {
      seen = token;
      return Promise.resolve(session());
    });
    await guard.canActivate(contextFor(Plain, { authorization: 'Bearer abc.def.ghi' }).context);
    expect(seen).toBe('abc.def.ghi');
  });

  it('answers UNAUTHENTICATED without a usable Authorization header, without asking the service', async () => {
    let asked = false;
    const guard = guardWith(() => {
      asked = true;
      return Promise.resolve(session());
    });
    for (const headers of [
      {},
      { authorization: 'Basic abc' },
      { authorization: 'Bearer' },
      { authorization: 'Bearer ' },
      { authorization: 'bearer abc' },
      { authorization: 'Bearer a b' },
    ]) {
      expect(await codeOf(guard.canActivate(contextFor(Plain, headers).context))).toBe(
        'UNAUTHENTICATED',
      );
    }
    expect(asked).toBe(false);
  });

  it('turns an identity failure into the same UNAUTHENTICATED, and does not swallow anything else', async () => {
    const rejecting = guardWith(() => Promise.reject(new IdentityError('UNAUTHENTICATED')));
    expect(
      await codeOf(rejecting.canActivate(contextFor(Plain, { authorization: 'Bearer x' }).context)),
    ).toBe('UNAUTHENTICATED');
    const broken = guardWith(() => Promise.reject(new Error('database down')));
    await expect(
      broken.canActivate(contextFor(Plain, { authorization: 'Bearer x' }).context),
    ).rejects.toThrow('database down');
  });

  it('does not store a session when it refuses', async () => {
    const guard = guardWith(() => Promise.reject(new IdentityError('UNAUTHENTICATED')));
    const { context, request } = contextFor(Plain, { authorization: 'Bearer x' });
    await codeOf(guard.canActivate(context));
    expect(request.authSession).toBeUndefined();
  });
});
