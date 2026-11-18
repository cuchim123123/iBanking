import { describe, expect, it, vi } from 'vitest';
import { UniversitySettlementTranslator } from './mappers/university-settlement.translator';
import { HttpUniversityGatewayAdapter } from './adapters/http-university-gateway.adapter';
import type { UniversityClientPort } from '../../../application/ports/payment.ports';

describe('University Anti-Corruption Layer (ACL)', () => {
  describe('UniversitySettlementTranslator', () => {
    it('translates ACCEPTED to CONFIRMED with evidence hash', () => {
      const decision = UniversitySettlementTranslator.translate({
        outcome: 'ACCEPTED',
        settlementId: 'settle-123',
      });
      expect(decision.outcome).toBe('CONFIRMED');
      expect(decision.settlementId).toBe('settle-123');
      expect(decision.rawEvidenceHash).toBeDefined();
    });

    it('translates QUEUED to PENDING_ASYNC', () => {
      const decision = UniversitySettlementTranslator.translate({
        outcome: 'QUEUED',
      });
      expect(decision.outcome).toBe('PENDING_ASYNC');
      expect(decision.rawEvidenceHash).toBeDefined();
    });

    it('translates REJECTED to DEFINITIVELY_DECLINED', () => {
      const decision = UniversitySettlementTranslator.translate({
        outcome: 'REJECTED',
        code: 'OBLIGATION_ALREADY_PAID',
      });
      expect(decision.outcome).toBe('DEFINITIVELY_DECLINED');
      expect(decision.code).toBe('OBLIGATION_ALREADY_PAID');
      expect(decision.declineReason).toBe('OBLIGATION_ALREADY_PAID');
    });

    it('translates CLOSED to DEFINITIVELY_DECLINED', () => {
      const decision = UniversitySettlementTranslator.translate({
        outcome: 'CLOSED',
        code: 'DEADLINE_ELAPSED',
      });
      expect(decision.outcome).toBe('DEFINITIVELY_DECLINED');
      expect(decision.code).toBe('DEADLINE_ELAPSED');
    });
  });

  describe('HttpUniversityGatewayAdapter', () => {
    const mockClient: UniversityClientPort = {
      lookupObligation: vi.fn(),
      submitPayment: vi.fn(),
      inquirePayment: vi.fn(),
      closePayment: vi.fn(),
    };

    const gateway = new HttpUniversityGatewayAdapter(mockClient);

    it('submits settlement and translates response to domain decision', async () => {
      vi.mocked(mockClient.inquirePayment).mockResolvedValueOnce(null);
      vi.mocked(mockClient.submitPayment).mockResolvedValueOnce({
        outcome: 'ACCEPTED',
        settlementId: 'settle-999',
      });

      const decision = await gateway.submitTuitionSettlement({
        paymentId: 'pay-1',
        obligationId: 'ob-1',
        obligationVersion: 'v1',
        amountVnd: 5000000n,
        acceptUntil: new Date('2026-11-18T12:00:00.000Z'),
      });

      expect(decision.outcome).toBe('CONFIRMED');
      expect(decision.settlementId).toBe('settle-999');
      expect(mockClient.submitPayment).toHaveBeenCalledWith({
        paymentId: 'pay-1',
        body: expect.objectContaining({
          obligationId: 'ob-1',
          amountVnd: '5000000',
        }),
      });
    });

    it('returns CONFIRMED on pre-flight inquiry when payment was already accepted (idempotent retry)', async () => {
      vi.mocked(mockClient.inquirePayment).mockResolvedValueOnce({
        outcome: 'ACCEPTED',
        settlementId: 'settle-prior',
      });

      const decision = await gateway.submitTuitionSettlement({
        paymentId: 'pay-retry-1',
        obligationId: 'ob-1',
        obligationVersion: 'v1',
        amountVnd: 5000000n,
        acceptUntil: new Date('2026-11-18T12:00:00.000Z'),
      });

      expect(decision.outcome).toBe('CONFIRMED');
      expect(decision.settlementId).toBe('settle-prior');
      // Did not call submitPayment because pre-flight inquiry proved payment was already accepted
      expect(mockClient.submitPayment).not.toHaveBeenCalledWith(
        expect.objectContaining({ paymentId: 'pay-retry-1' }),
      );
    });

    it('resolves to CONFIRMED when submitPayment returns ALREADY_PAID but authoritative inquiry confirms THIS payment was accepted', async () => {
      vi.mocked(mockClient.inquirePayment)
        .mockResolvedValueOnce(null) // pre-flight inquiry returns 404
        .mockResolvedValueOnce({
          // post-submit verification inquiry
          outcome: 'ACCEPTED',
          settlementId: 'settle-verified',
        });

      vi.mocked(mockClient.submitPayment).mockResolvedValueOnce({
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
      });

      const decision = await gateway.submitTuitionSettlement({
        paymentId: 'pay-conflict-resolved',
        obligationId: 'ob-1',
        obligationVersion: 'v1',
        amountVnd: 5000000n,
        acceptUntil: new Date('2026-11-18T12:00:00.000Z'),
      });

      expect(decision.outcome).toBe('CONFIRMED');
      expect(decision.settlementId).toBe('settle-verified');
    });

    it('resolves to DEFINITIVELY_DECLINED when submitPayment returns ALREADY_PAID and inquiry proves payment was genuinely conflicting', async () => {
      vi.mocked(mockClient.inquirePayment)
        .mockResolvedValueOnce(null) // pre-flight inquiry
        .mockResolvedValueOnce({
          // post-submit verification inquiry confirms rejection
          outcome: 'REJECTED',
          code: 'ALREADY_PAID',
        });

      vi.mocked(mockClient.submitPayment).mockResolvedValueOnce({
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
      });

      const decision = await gateway.submitTuitionSettlement({
        paymentId: 'pay-truly-conflicting',
        obligationId: 'ob-1',
        obligationVersion: 'v1',
        amountVnd: 5000000n,
        acceptUntil: new Date('2026-11-18T12:00:00.000Z'),
      });

      expect(decision.outcome).toBe('DEFINITIVELY_DECLINED');
      expect(decision.code).toBe('ALREADY_PAID');
    });

    it('resolves to PENDING_ASYNC when submitPayment returns ALREADY_PAID and inquiry returns 404 (404 does not prove rejection)', async () => {
      vi.mocked(mockClient.inquirePayment)
        .mockResolvedValueOnce(null) // pre-flight inquiry
        .mockResolvedValueOnce(null); // post-submit verification inquiry returns 404 (not yet visible)

      vi.mocked(mockClient.submitPayment).mockResolvedValueOnce({
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
      });

      const decision = await gateway.submitTuitionSettlement({
        paymentId: 'pay-404-unresolved',
        obligationId: 'ob-1',
        obligationVersion: 'v1',
        amountVnd: 5000000n,
        acceptUntil: new Date('2026-11-18T12:00:00.000Z'),
      });

      expect(decision.outcome).toBe('PENDING_ASYNC');
      expect(decision.code).toBe('UNRESOLVED_ALREADY_PAID');
    });

    it('resolves to PENDING_ASYNC when submitPayment returns ALREADY_PAID but inquiry fails (INV-001 hold preservation)', async () => {
      vi.mocked(mockClient.inquirePayment)
        .mockResolvedValueOnce(null) // pre-flight inquiry
        .mockRejectedValueOnce(new Error('University inquiry timeout')); // verification inquiry fails

      vi.mocked(mockClient.submitPayment).mockResolvedValueOnce({
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
      });

      const decision = await gateway.submitTuitionSettlement({
        paymentId: 'pay-ambiguous-timeout',
        obligationId: 'ob-1',
        obligationVersion: 'v1',
        amountVnd: 5000000n,
        acceptUntil: new Date('2026-11-18T12:00:00.000Z'),
      });

      expect(decision.outcome).toBe('PENDING_ASYNC');
      expect(decision.code).toBe('UNRESOLVED_ALREADY_PAID');
    });

    it('inquires settlement and translates to domain decision', async () => {
      vi.mocked(mockClient.inquirePayment).mockResolvedValueOnce({
        outcome: 'QUEUED',
      });

      const decision = await gateway.inquireTuitionSettlement('pay-1');
      expect(decision?.outcome).toBe('PENDING_ASYNC');
    });

    it('returns null on 404 inquiry', async () => {
      vi.mocked(mockClient.inquirePayment).mockResolvedValueOnce(null);

      const decision = await gateway.inquireTuitionSettlement('pay-1');
      expect(decision).toBeNull();
    });
  });
});
