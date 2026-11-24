import { describe, expect, it, vi } from 'vitest';
import { RedisDependencyError } from '@ibanking/runtime/redis';
import type { LoginHandler } from '../../application/commands/login/login.handler';
import type { LoginRateLimiterPort } from '../../application/ports/account.ports';
import type { CustomerQueries } from '../../application/queries/customer/customer.queries';
import { CustomerController } from './customer.controller';

describe('CustomerController login rate limiting (F-31)', () => {
  it('blocks repeated failed login attempts with HTTP 429 RATE_LIMITED and resets on success', async () => {
    let shouldSucceed = false;
    const loginHandler = {
      execute: vi.fn(async () =>
        shouldSucceed
          ? {
              accessToken: 'tok',
              tokenType: 'Bearer' as const,
              expiresIn: 3600,
              customer: {
                id: 'payer-1',
                username: 'student1',
                fullName: 'Student One',
                email: 'student1@example.test',
              },
            }
          : null,
      ),
    } as unknown as LoginHandler;

    const controller = new CustomerController(loginHandler, {} as CustomerQueries);

    for (let i = 0; i < 10; i++) {
      await expect(
        controller.login({ username: 'student1', password: 'wrong-password' }, { ip: '10.0.0.5' }),
      ).rejects.toMatchObject({ status: 401 });
    }

    await expect(
      controller.login({ username: 'student1', password: 'wrong-password' }, { ip: '10.0.0.5' }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'RATE_LIMITED' },
    });

    shouldSucceed = true;
    await expect(
      controller.login(
        { username: 'other-user', password: 'correct-password' },
        { ip: '10.0.0.5' },
      ),
    ).resolves.toMatchObject({ accessToken: 'tok' });
  });

  it('fails closed with HTTP 503 DEPENDENCY_UNAVAILABLE when Redis rate limiter is unavailable', async () => {
    const loginHandler = {
      execute: vi.fn(),
    } as unknown as LoginHandler;
    const failingLimiter: LoginRateLimiterPort = {
      consumeAttempt: vi.fn().mockRejectedValue(new RedisDependencyError('Connection is closed')),
      clearAttempts: vi.fn(),
    };

    const controller = new CustomerController(loginHandler, {} as CustomerQueries, failingLimiter);

    await expect(
      controller.login({ username: 'student1', password: 'secret' }, { ip: '10.0.0.5' }),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'DEPENDENCY_UNAVAILABLE' },
    });
    expect(loginHandler.execute).not.toHaveBeenCalled();
  });
});
