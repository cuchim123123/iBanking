import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AdminApiError,
  createAdminAccount,
  createAdminStudent,
  describeAdminError,
  isAdminAuthError,
  listAdminAccounts,
  listAdminStudents,
  setStudentObligation,
  updateAdminAccount,
  updateAdminStudent,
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

const sampleStudentProfile = {
  mssv: '522H0001',
  fullName: 'Nguyen Van A',
  faculty: 'Software Engineering',
  enrollmentStatus: 'ACTIVE' as const,
  studentVersion: 1,
  updatedAt: '2026-11-16T01:00:00.000000Z',
};

const sampleTuitionView = {
  mssv: '522H0001',
  fullName: 'Nguyen Van A',
  faculty: 'Software Engineering',
  enrollmentStatus: 'ACTIVE' as const,
  obligation: {
    obligationId: '33333333-3333-4333-8333-333333333333',
    amountVnd: '6500000',
    version: '1',
    status: 'OPEN' as const,
  },
};

const sampleStudent = {
  ...sampleStudentProfile,
  obligation: sampleTuitionView.obligation,
};

describe('Web admin API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends bearer authorization to bounded-context banking, student, and tuition admin endpoints', async () => {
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
      if (url === '/student-admin/students' && !init?.method) {
        return jsonResponse({ items: [sampleStudentProfile] }, 200);
      }
      if (url === '/tuition-admin/obligations' && !init?.method) {
        return jsonResponse({ items: [sampleTuitionView] }, 200);
      }
      if (url === '/student-admin/students' && init?.method === 'POST') {
        return jsonResponse(sampleStudentProfile, 201);
      }
      if (url === '/student-admin/students/522H0001' && init?.method === 'PATCH') {
        return jsonResponse(
          { ...sampleStudentProfile, fullName: 'Nguyen Van Updated', studentVersion: 2 },
          200,
        );
      }
      if (url === '/tuition-admin/students/522H0001/obligation' && init?.method === 'PUT') {
        const updatedAmount =
          typeof init.body === 'string' && init.body.includes('6500000') ? '6500000' : '7000000';
        return jsonResponse(
          {
            ...sampleTuitionView,
            obligation: {
              ...sampleTuitionView.obligation,
              amountVnd: updatedAmount,
              version: updatedAmount === '6500000' ? '1' : '2',
            },
          },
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

    expect(await listAdminStudents(token)).toEqual([sampleStudent]);
    expect(
      await createAdminStudent(token, {
        mssv: '522H0001',
        fullName: 'Nguyen Van A',
        faculty: 'Software Engineering',
        enrollmentStatus: 'ACTIVE',
        amountVnd: '6500000',
      }),
    ).toEqual(sampleStudent);
    expect(
      (await updateAdminStudent(token, '522H0001', { fullName: 'Nguyen Van Updated' })).fullName,
    ).toBe('Nguyen Van Updated');
    expect((await setStudentObligation(token, '522H0001', '7000000')).obligation?.version).toBe(
      '2',
    );
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it('parses both Banking ({ error }) and University ({ code, message }) error envelopes', async () => {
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
        jsonResponse(
          { code: 'OBLIGATION_ALREADY_PAID', message: 'Settled obligations cannot be changed' },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Invalid admin token' } }, 401),
      );

    await expect(
      updateAdminAccount('tok', sampleAccount.customerId, { postedBalanceVnd: '0' }),
    ).rejects.toThrow('Posted balance cannot be less than reserved balance');
    await expect(setStudentObligation('tok', '522H0001', '5000000')).rejects.toThrow(
      'Settled obligations cannot be changed',
    );

    const authErr = await listAdminAccounts('bad-tok').catch((e: unknown) => e);
    expect(isAdminAuthError(authErr)).toBe(true);
    expect(isAdminAuthError(new AdminApiError('Forbidden', 403, 'ADMIN_DISABLED'))).toBe(true);
    expect(isAdminAuthError(new AdminApiError('Conflict', 409, 'DUPLICATE'))).toBe(false);
    expect(describeAdminError(authErr)).toBe('Invalid admin token');
  });
});
