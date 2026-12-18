import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UniversityAdminApiError,
  createUniversityStudent,
  describeUniversityAdminError,
  isUniversityAdminAuthError,
  listUniversityStudents,
  reconcileStudentSnapshots,
  setStudentObligation,
  updateUniversityStudent,
} from './university-admin';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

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

describe('University web admin API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends bearer authorization strictly to Student and Tuition admin endpoints', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.headers).toMatchObject({
        authorization: 'Bearer test-admin-secret-token-123456',
      });
      if (url === '/student-admin/students?limit=500' && !init?.method) {
        return jsonResponse({ items: [sampleStudentProfile], nextCursor: null }, 200);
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
      if (url === '/tuition-admin/student-snapshots/reconcile' && init?.method === 'POST') {
        return jsonResponse({ fetched: 2, applied: 1, staleSkipped: 1 }, 200);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });

    const token = 'test-admin-secret-token-123456';
    expect(await listUniversityStudents(token)).toEqual([sampleStudent]);
    expect(
      await createUniversityStudent(token, {
        mssv: '522H0001',
        fullName: 'Nguyen Van A',
        faculty: 'Software Engineering',
        enrollmentStatus: 'ACTIVE',
        amountVnd: '6500000',
      }),
    ).toEqual(sampleStudent);
    expect(
      (await updateUniversityStudent(token, '522H0001', { fullName: 'Nguyen Van Updated' }))
        .fullName,
    ).toBe('Nguyen Van Updated');
    expect(
      (
        await setStudentObligation(token, '522H0001', '7000000', {
          obligationId: sampleTuitionView.obligation.obligationId,
          version: '1',
        })
      ).obligation?.version,
    ).toBe('2');
    expect(await reconcileStudentSnapshots(token)).toEqual({
      fetched: 2,
      applied: 1,
      staleSkipped: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('parses University error envelopes and classifies auth errors', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(
          { code: 'OBLIGATION_ALREADY_PAID', message: 'Settled obligations cannot be changed' },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ code: 'UNAUTHENTICATED', message: 'Invalid admin token' }, 401),
      );

    await expect(setStudentObligation('tok', '522H0001', '5000000', null)).rejects.toThrow(
      'Settled obligations cannot be changed',
    );

    const authErr = await listUniversityStudents('bad-tok').catch((e: unknown) => e);
    expect(isUniversityAdminAuthError(authErr)).toBe(true);
    expect(isUniversityAdminAuthError(new UniversityAdminApiError('Forbidden', 403))).toBe(true);
    expect(isUniversityAdminAuthError(new UniversityAdminApiError('Conflict', 409))).toBe(false);
    expect(describeUniversityAdminError(authErr)).toBe('Invalid admin token');
  });
});
