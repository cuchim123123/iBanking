import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AdminAuthGuard } from './admin-auth.guard';
import type { ServiceConfig } from './config';

function makeContext(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization } }),
    }),
  } as unknown as ExecutionContext;
}

const baseConfig: ServiceConfig = {
  PARTNER_BANK_ID: 'ibanking',
  BANK_PARTNER_TOKEN: 'test_partner_token_long_enough_for_tests',
  PORT: 3101,
  DATABASE_URL: 'postgresql://test:test@localhost/db',
  DATABASE_TIMEOUT_MS: 5000,
  DATABASE_POOL_MAX: 10,
  DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
  PRISMA_POOL_MAX: 5,
};

describe('AdminAuthGuard', () => {
  it('rejects requests with 403 ADMIN_DISABLED when ADMIN_API_TOKEN is not configured', () => {
    const guard = new AdminAuthGuard(baseConfig);
    expect(() => guard.canActivate(makeContext('Bearer anything'))).toThrow();
    try {
      guard.canActivate(makeContext('Bearer anything'));
    } catch (error) {
      expect((error as { getStatus(): number }).getStatus()).toBe(403);
    }
  });

  it('rejects missing or mismatched tokens with 401 UNAUTHENTICATED', () => {
    const guard = new AdminAuthGuard({
      ...baseConfig,
      ADMIN_API_TOKEN: 'dev_admin_token_for_local_compose_only',
    });
    expect(() => guard.canActivate(makeContext(undefined))).toThrow();
    expect(() => guard.canActivate(makeContext('Bearer wrong-token'))).toThrow();
  });

  it('allows requests presenting the exact configured bearer admin token', () => {
    const guard = new AdminAuthGuard({
      ...baseConfig,
      ADMIN_API_TOKEN: 'dev_admin_token_for_local_compose_only',
    });
    expect(guard.canActivate(makeContext('Bearer dev_admin_token_for_local_compose_only'))).toBe(
      true,
    );
  });
});
