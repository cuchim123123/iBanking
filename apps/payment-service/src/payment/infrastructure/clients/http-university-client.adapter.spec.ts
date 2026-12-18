import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpUniversityClientAdapter } from './http-university-client.adapter';

const paymentId = '01933df5-0000-7000-8000-000000000001';
const obligationId = '01933df5-0000-7000-8000-000000000002';
const request = {
  paymentId,
  body: {
    obligationId,
    expectedVersion: '1',
    amountVnd: '100',
    currency: 'VND',
    acceptUntil: '2026-12-06T10:00:00.000Z',
  },
} as const;
const accepted = {
  outcome: 'ACCEPTED',
  bankId: 'banking',
  paymentId,
  requestFingerprint: 'a'.repeat(64),
  recordedAt: '2026-12-06T09:59:00.000Z',
  settlementId: '01933df5-0000-7000-8000-000000000003',
};
const adapter = new HttpUniversityClientAdapter(
  'http://university.example.test',
  'banking',
  'test-token',
);

afterEach(() => vi.restoreAllMocks());

describe('University HTTP observations', () => {
  it.each(['submit', 'inquire', 'close'])(
    'retains full terminal evidence for %s',
    async (route) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(accepted));
      const observation =
        route === 'submit'
          ? adapter.submitPayment(request)
          : route === 'close'
            ? adapter.closePayment(request)
            : adapter.inquirePayment(paymentId);
      expect(await observation).toEqual(accepted);
    },
  );

  it.each(['ALREADY_PAID', 'IDEMPOTENCY_CONFLICT', 'TOO_EARLY'])(
    'treats bare 409 %s as unresolved',
    async (code) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ code }, { status: 409 }));
      expect(await adapter.submitPayment(request)).toEqual({ outcome: 'UNRESOLVED' });
    },
  );

  it('distinguishes absence, outage and malformed terminal evidence', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(
        Response.json({ outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' }),
      );
    await expect(adapter.inquirePayment(paymentId)).resolves.toBeNull();
    await expect(adapter.inquirePayment(paymentId)).rejects.toThrow('status 500');
    await expect(adapter.closePayment(request)).rejects.toThrow();
  });

  it('carries the University display name into the payment snapshot and ignores an identifier placeholder', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        studentId: 'SV001',
        fullName: 'Fixture',
        obligationId,
        amountVnd: '100',
        version: '1',
        status: 'OPEN',
      }),
    );
    expect(await adapter.lookupObligation(obligationId)).toMatchObject({
      kind: 'found',
      obligation: { studentId: 'SV001', beneficiaryName: 'Fixture' },
    });
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        studentId: 'SV001',
        fullName: 'SV001',
        obligationId,
        amountVnd: '100',
        version: '1',
        status: 'OPEN',
      }),
    );
    await expect(adapter.lookupObligation(obligationId)).resolves.toMatchObject({
      kind: 'found',
      obligation: { beneficiaryName: null },
    });
  });
});
