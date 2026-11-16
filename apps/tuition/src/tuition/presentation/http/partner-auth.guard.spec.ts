import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { ServiceConfig } from '@ibanking/runtime/config';
import { PartnerAuthGuard } from './partner-auth.guard';

describe('PartnerAuthGuard', () => {
  const token = 'bank-partner-secret-token';
  const guard = new PartnerAuthGuard({
    BANK_PARTNER_TOKEN: token,
    PARTNER_BANK_ID: 'BANK_TDTU',
  } as unknown as ServiceConfig);

  const makeContext = (authorization?: string, bankId?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization },
          params: bankId === undefined ? {} : { bankId },
        }),
      }),
    }) as unknown as ExecutionContext;

  it('authorizes matching bearer token with absent or matching bankId', () => {
    expect(guard.canActivate(makeContext(`Bearer ${token}`))).toBe(true);
    expect(guard.canActivate(makeContext(`Bearer ${token}`, 'BANK_TDTU'))).toBe(true);
  });

  it('throws 401 UNAUTHENTICATED when bearer token is invalid', () => {
    try {
      guard.canActivate(makeContext('Bearer bad-token', 'BANK_TDTU'));
      expect.fail('Expected guard rejection');
    } catch (error) {
      const ex = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
      expect(ex.getStatus?.()).toBe(401);
      expect(ex.getResponse?.().code).toBe('UNAUTHENTICATED');
    }
  });

  it('throws 403 FORBIDDEN when bankId does not match PARTNER_BANK_ID', () => {
    try {
      guard.canActivate(makeContext(`Bearer ${token}`, 'OTHER_BANK'));
      expect.fail('Expected guard rejection');
    } catch (error) {
      const ex = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
      expect(ex.getStatus?.()).toBe(403);
      expect(ex.getResponse?.().code).toBe('FORBIDDEN');
    }
  });
});
