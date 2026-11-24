import { describe, expect, it, vi } from 'vitest';
import { Customer } from '../../../domain';
import type {
  AuthenticationPort,
  CustomerRepositoryPort,
  PasswordHasherPort,
} from '../../ports/account.ports';
import { LoginHandler } from './login.handler';

describe('LoginHandler', () => {
  const customer = Customer.create({
    id: 'cust-1',
    username: 'john.doe',
    passwordHash: 'scrypt$dummyhash',
    fullName: 'John Doe',
    phone: '0901234567',
    email: 'john@example.com',
  });

  const mockCustomers: CustomerRepositoryPort = {
    findById: vi.fn(async () => customer),
    findByIdForUpdate: vi.fn(async () => customer),
    findByUsername: vi.fn(async (u) => (u === 'john.doe' ? customer : null)),
    save: vi.fn(async () => true),
    update: vi.fn(async () => {}),
    delete: vi.fn(async () => true),
    deleteAll: vi.fn(async () => 1),
  };

  const mockAuth: AuthenticationPort = {
    issueAccessToken: vi.fn(async (customerId) => ({
      accessToken: `token-for-${customerId}`,
      tokenType: 'Bearer' as const,
      expiresInSeconds: 3600,
    })),
    verifyAccessToken: vi.fn(async () => ({ customerId: 'cust-1', username: 'john.doe' })),
  };

  const mockHasher: PasswordHasherPort = {
    hashPassword: vi.fn(async (p) => `hash-${p}`),
    verifyPassword: vi.fn(async (p, h) => p === 'correct-password' && h === 'scrypt$dummyhash'),
  };

  it('authenticates valid credentials and trims username', async () => {
    const handler = new LoginHandler(mockCustomers, mockAuth, mockHasher);
    const result = await handler.execute({
      username: '  john.doe  ',
      password: 'correct-password',
    });

    expect(result).not.toBeNull();
    expect(result?.accessToken).toBe('token-for-cust-1');
    expect(result?.tokenType).toBe('Bearer');
    expect(result?.expiresInSeconds).toBe(3600);
  });

  it('returns null on invalid password', async () => {
    const handler = new LoginHandler(mockCustomers, mockAuth, mockHasher);
    const result = await handler.execute({
      username: 'john.doe',
      password: 'wrong-password',
    });

    expect(result).toBeNull();
  });

  it('executes dummy verifyPassword on unknown username to prevent timing oracle (NEW-06)', async () => {
    const verifySpy = vi.fn(async () => false);
    const handler = new LoginHandler(mockCustomers, mockAuth, {
      ...mockHasher,
      verifyPassword: verifySpy,
    });
    const result = await handler.execute({
      username: 'unknown.user',
      password: 'correct-password',
    });

    expect(result).toBeNull();
    expect(verifySpy).toHaveBeenCalledWith('correct-password', undefined);
  });
});
