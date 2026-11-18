import { describe, expect, it, vi } from 'vitest';
import { AuthoritativeFallbackPaymentDao } from './authoritative-fallback-payment.dao';
import type { PaymentClientPort } from '../../application/ports/authoritative-read-client.port';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';

describe('AuthoritativeFallbackPaymentDao', () => {
  it('retrieves authoritative payment status via gRPC', async () => {
    const mockPaymentClient: PaymentClientPort = {
      getPayment: vi.fn(async () => ({
        payment_id: PAYMENT_ID,
        payer_id: PAYER_ID,
        account_id: '33333333-3333-4333-8333-333333333333',
        obligation_id: '44444444-4444-4444-8444-444444444444',
        student_id: 'SV123456',
        amount_vnd: '2000000',
        status: 'SUCCEEDED',
        failure_code: '',
        version: 3,
        created_at_iso: '2026-11-18T10:00:00.000Z',
        completed_at_iso: '2026-11-18T10:01:00.000Z',
        terms_version: '2026.1',
        recipient_email: 'payer@example.test',
      })),
      getPaymentTimeline: vi.fn(),
    };

    const dao = new AuthoritativeFallbackPaymentDao(mockPaymentClient);
    const result = await dao.find(PAYER_ID, PAYMENT_ID);

    expect(result).not.toBeNull();
    expect(result?.paymentId).toBe(PAYMENT_ID);
    expect(result?.status).toBe('SUCCEEDED');
    expect(result?.amountVnd).toBe('2000000');
  });

  it('returns null when caller is not the owner (payer_id mismatch)', async () => {
    const mockPaymentClient: PaymentClientPort = {
      getPayment: vi.fn(async () => ({
        payment_id: PAYMENT_ID,
        payer_id: 'different-payer-uuid',
        account_id: '33333333-3333-4333-8333-333333333333',
        obligation_id: '44444444-4444-4444-8444-444444444444',
        student_id: 'SV123456',
        amount_vnd: '2000000',
        status: 'SUCCEEDED',
        failure_code: '',
        version: 3,
        created_at_iso: '2026-11-18T10:00:00.000Z',
        completed_at_iso: '2026-11-18T10:01:00.000Z',
        terms_version: '2026.1',
        recipient_email: 'payer@example.test',
      })),
      getPaymentTimeline: vi.fn(),
    };

    const dao = new AuthoritativeFallbackPaymentDao(mockPaymentClient);
    const result = await dao.find(PAYER_ID, PAYMENT_ID);
    expect(result).toBeNull();
  });

  it('retrieves authoritative timeline via gRPC', async () => {
    const mockPaymentClient: PaymentClientPort = {
      getPayment: vi.fn(async () => ({
        payment_id: PAYMENT_ID,
        payer_id: PAYER_ID,
        account_id: '33333333-3333-4333-8333-333333333333',
        obligation_id: '44444444-4444-4444-8444-444444444444',
        student_id: 'SV123456',
        amount_vnd: '2000000',
        status: 'SUCCEEDED',
        failure_code: '',
        version: 3,
        created_at_iso: '2026-11-18T10:00:00.000Z',
        completed_at_iso: '2026-11-18T10:01:00.000Z',
        terms_version: '2026.1',
        recipient_email: 'payer@example.test',
      })),
      getPaymentTimeline: vi.fn(async () => ({
        payment_id: PAYMENT_ID,
        status: 'SUCCEEDED',
        steps: [
          {
            step_name: 'REVALIDATE',
            status: 'EXECUTED',
            executed_at_iso: '2026-11-18T10:00:01.000Z',
          },
          {
            step_name: 'FINALIZATION',
            status: 'EXECUTED',
            executed_at_iso: '2026-11-18T10:00:02.000Z',
          },
        ],
      })),
    };

    const dao = new AuthoritativeFallbackPaymentDao(mockPaymentClient);
    const timeline = await dao.findTimeline(PAYER_ID, PAYMENT_ID);

    expect(timeline).not.toBeNull();
    expect(timeline?.paymentId).toBe(PAYMENT_ID);
    expect(timeline?.steps).toHaveLength(2);
    expect(timeline?.steps[0].stepType).toBe('REVALIDATE');
    expect(timeline?.steps[1].stepType).toBe('FINALIZATION');
  });
});
