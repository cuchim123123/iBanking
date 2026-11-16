import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AdminApiError,
  createAdminAccount,
  describeAdminError,
  isAdminAuthError,
  listAdminAccounts,
  updateAdminAccount,
} from './admin';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const sampleAccount = {
  customerId: '11111111-1111-4111-8111-111111111111',
  accountId: '22222222-2222-4222-8222-222222222222',
  username: 'demo',
  fullName: 'Demo Payer',
  phone: '0900000001',
  email: 'demo@example.test',
  postedBalanceVnd: '20000000',
  reservedVnd: '0',
  availableBalanceVnd: '20000000',
};

describe('iBanking web admin API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends bearer authorization strictly to Banking admin endpoints', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.headers).toMatchObject({
        authorization: 'Bearer test-admin-secret-token-123456',
      });
      if (url === '/api/admin/v1/accounts' && !init?.method) {
        return jsonResponse({ items: [sampleAccount] }, 200);
      }
      if (url === '/api/admin/v1/accounts' && init?.method === 'POST') {
        return jsonResponse(sampleAccount, 201);
      }
      if (
        url === `/api/admin/v1/accounts/${sampleAccount.customerId}` &&
        init?.method === 'PATCH'
      ) {
        return jsonResponse(
          { ...sampleAccount, postedBalanceVnd: '25000000', availableBalanceVnd: '25000000' },
          200,
        );
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });

    const token = 'test-admin-secret-token-123456';
    expect(await listAdminAccounts(token)).toEqual([sampleAccount]);
    expect(
      await createAdminAccount(token, {
        username: 'demo',
        password: 'password123',
        fullName: 'Demo Payer',
        phone: '0900000001',
        email: 'demo@example.test',
        postedBalanceVnd: '20000000',
      }),
    ).toEqual(sampleAccount);
    expect(
      (await updateAdminAccount(token, sampleAccount.customerId, { postedBalanceVnd: '25000000' }))
        .postedBalanceVnd,
    ).toBe('25000000');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('parses Banking error envelopes and classifies auth errors', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'POSTED_BELOW_RESERVED',
              message: 'Posted balance cannot be less than reserved balance',
            },
          },
          422,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Invalid admin token' } }, 401),
      );

    await expect(
      updateAdminAccount('tok', sampleAccount.customerId, { postedBalanceVnd: '0' }),
    ).rejects.toThrow('Posted balance cannot be less than reserved balance');

    const authErr = await listAdminAccounts('bad-tok').catch((e: unknown) => e);
    expect(isAdminAuthError(authErr)).toBe(true);
    expect(isAdminAuthError(new AdminApiError('Forbidden', 403, 'ADMIN_DISABLED'))).toBe(true);
    expect(isAdminAuthError(new AdminApiError('Conflict', 409, 'DUPLICATE'))).toBe(false);
    expect(describeAdminError(authErr)).toBe('Invalid admin token');
  });
});
