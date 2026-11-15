import { describe, expect, it } from 'vitest';
import { LoginCommand } from './login.command';
import { LoginHandler } from './login.handler';

describe('LoginHandler', () => {
  it('issues an access token when credentials exist and password verification succeeds', async () => {
    const handler = new LoginHandler(
      {
        findCredentials: async (username) =>
          username === 'demo' ? { id: 'cust-1', passwordHash: 'scrypt$hash' } : null,
        findProfile: async () => null,
        findBalance: async () => null,
      },
      {
        verifyPassword: async (password, hash) => password === 'secret' && hash === 'scrypt$hash',
        issueAccessToken: async (customerId) => ({
          accessToken: `jwt-for-${customerId}`,
          tokenType: 'Bearer',
          expiresInSeconds: 3600,
        }),
      },
    );

    await expect(
      handler.execute(new LoginCommand({ username: 'demo', password: 'secret' })),
    ).resolves.toEqual({
      accessToken: 'jwt-for-cust-1',
      tokenType: 'Bearer',
      expiresInSeconds: 3600,
    });
  });

  it('always runs password verification for unknown users and never issues a token', async () => {
    let verifiedWith: unknown[] = [];
    let issued = false;

    const handler = new LoginHandler(
      {
        findCredentials: async () => null,
        findProfile: async () => null,
        findBalance: async () => null,
      },
      {
        verifyPassword: async (password, hash) => {
          verifiedWith = [password, hash];
          return false;
        },
        issueAccessToken: async () => {
          issued = true;
          return {
            accessToken: 'unexpected',
            tokenType: 'Bearer',
            expiresInSeconds: 3600,
          };
        },
      },
    );

    await expect(
      handler.execute(new LoginCommand({ username: 'missing', password: 'secret' })),
    ).resolves.toBeNull();
    expect(verifiedWith).toEqual(['secret', undefined]);
    expect(issued).toBe(false);
  });

  it('returns null without issuing a token when password verification fails', async () => {
    let issued = false;

    const handler = new LoginHandler(
      {
        findCredentials: async () => ({ id: 'cust-1', passwordHash: 'scrypt$hash' }),
        findProfile: async () => null,
        findBalance: async () => null,
      },
      {
        verifyPassword: async () => false,
        issueAccessToken: async () => {
          issued = true;
          return {
            accessToken: 'unexpected',
            tokenType: 'Bearer',
            expiresInSeconds: 3600,
          };
        },
      },
    );

    await expect(
      handler.execute(new LoginCommand({ username: 'demo', password: 'wrong' })),
    ).resolves.toBeNull();
    expect(issued).toBe(false);
  });
});
