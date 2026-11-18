import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpUniversityClientAdapter } from './http-university-client.adapter';

describe('HttpUniversityClientAdapter', () => {
  const baseUrl = 'http://university.local';
  const partnerBankId = 'banking';
  const bankPartnerToken = 'secret-partner-token';
  const adapter = new HttpUniversityClientAdapter(baseUrl, partnerBankId, bankPartnerToken, 1000);

  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('submitPayment', () => {
    it('returns ACCEPTED on HTTP 200 with terminal result', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          outcome: 'ACCEPTED',
          bankId: 'banking',
          paymentId: '01933df5-0000-7000-8000-000000000001',
          requestFingerprint: 'a'.repeat(64),
          recordedAt: new Date().toISOString(),
          settlementId: '01933df5-0000-7000-8000-000000000002',
        }),
      });

      const res = await adapter.submitPayment({
        paymentId: '01933df5-0000-7000-8000-000000000001',
        body: {
          obligationId: '01933df5-0000-7000-8000-000000000003',
          expectedVersion: 'v1',
          amountVnd: '5000000',
          currency: 'VND',
          acceptUntil: new Date(Date.now() + 60000).toISOString(),
        },
      });

      expect(res.outcome).toBe('ACCEPTED');
      expect(res.settlementId).toBe('01933df5-0000-7000-8000-000000000002');
    });

    it('gracefully parses HTTP 409 business rejection with code ALREADY_PAID', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          code: 'ALREADY_PAID',
          message: 'Tuition obligation is already settled',
        }),
      });

      const res = await adapter.submitPayment({
        paymentId: '01933df5-0000-7000-8000-000000000001',
        body: {
          obligationId: '01933df5-0000-7000-8000-000000000003',
          expectedVersion: 'v1',
          amountVnd: '5000000',
          currency: 'VND',
          acceptUntil: new Date(Date.now() + 60000).toISOString(),
        },
      });

      expect(res.outcome).toBe('REJECTED');
      expect(res.code).toBe('ALREADY_PAID');
    });

    it('gracefully parses HTTP 409 TOO_EARLY as QUEUED', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          code: 'TOO_EARLY',
          message: 'Acceptance window has not elapsed',
        }),
      });

      const res = await adapter.submitPayment({
        paymentId: '01933df5-0000-7000-8000-000000000001',
        body: {
          obligationId: '01933df5-0000-7000-8000-000000000003',
          expectedVersion: 'v1',
          amountVnd: '5000000',
          currency: 'VND',
          acceptUntil: new Date(Date.now() + 60000).toISOString(),
        },
      });

      expect(res.outcome).toBe('QUEUED');
      expect(res.code).toBe('TOO_EARLY');
    });

    it('throws on non-409 HTTP errors (e.g. 500)', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 500,
        body: { cancel: vi.fn() },
      });

      await expect(
        adapter.submitPayment({
          paymentId: '01933df5-0000-7000-8000-000000000001',
          body: {
            obligationId: '01933df5-0000-7000-8000-000000000003',
            expectedVersion: 'v1',
            amountVnd: '5000000',
            currency: 'VND',
            acceptUntil: new Date(Date.now() + 60000).toISOString(),
          },
        }),
      ).rejects.toThrow('University submitPayment failed with status 500');
    });
  });

  describe('inquirePayment', () => {
    it('returns null when University returns 404', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 404,
        body: { cancel: vi.fn() },
      });

      const res = await adapter.inquirePayment('01933df5-0000-7000-8000-000000000001');
      expect(res).toBeNull();
    });

    it('returns ACCEPTED terminal result on HTTP 200', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          outcome: 'ACCEPTED',
          bankId: 'banking',
          paymentId: '01933df5-0000-7000-8000-000000000001',
          requestFingerprint: 'b'.repeat(64),
          recordedAt: new Date().toISOString(),
          settlementId: '01933df5-0000-7000-8000-000000000009',
        }),
      });

      const res = await adapter.inquirePayment('01933df5-0000-7000-8000-000000000001');
      expect(res?.outcome).toBe('ACCEPTED');
      expect(res?.settlementId).toBe('01933df5-0000-7000-8000-000000000009');
    });
  });

  describe('closePayment', () => {
    it('handles HTTP 409 TOO_EARLY and returns QUEUED', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          code: 'TOO_EARLY',
        }),
      });

      const res = await adapter.closePayment({
        paymentId: '01933df5-0000-7000-8000-000000000001',
        body: {},
      });

      expect(res.outcome).toBe('QUEUED');
      expect(res.code).toBe('TOO_EARLY');
    });
  });
});
