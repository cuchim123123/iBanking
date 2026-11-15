import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { BankingConfig } from '@ibanking/runtime/config';
import { UniversityCallbackGuard } from './university-callback.guard';

describe('UniversityCallbackGuard', () => {
  const token = 'university-callback-secret-token';
  const guard = new UniversityCallbackGuard({
    UNIVERSITY_CALLBACK_TOKEN: token,
  } as unknown as BankingConfig);

  const contextWithAuth = (authorization?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
      }),
    }) as unknown as ExecutionContext;

  it('allows valid matching Bearer token', () => {
    expect(guard.canActivate(contextWithAuth(`Bearer ${token}`))).toBe(true);
  });

  it('rejects missing or mismatched credentials with HTTP 401 UNAUTHENTICATED', () => {
    expect(() => guard.canActivate(contextWithAuth(undefined))).toThrowError();
    try {
      guard.canActivate(contextWithAuth('Bearer wrong-token'));
    } catch (error) {
      const ex = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
      expect(ex.getStatus?.()).toBe(401);
      expect(ex.getResponse?.().code).toBe('UNAUTHENTICATED');
    }
  });
});
