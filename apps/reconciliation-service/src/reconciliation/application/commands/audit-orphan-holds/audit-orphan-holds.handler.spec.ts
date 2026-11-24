import { describe, expect, it, vi } from 'vitest';
import { ReleaseResult } from '@ibanking/contracts/grpc';
import type { GetPaymentResponse, GetReservationResponse } from '@ibanking/contracts/grpc';
import { AuditOrphanHoldsCommand } from './audit-orphan-holds.command';
import { AuditOrphanHoldsHandler } from './audit-orphan-holds.handler';
import type { AccountClientPort } from '../../ports/clients/account-client.port';
import type { PaymentClientPort } from '../../ports/clients/payment-client.port';
import type { UniversityTerminalExportPort } from '../../ports/clients/university-terminal-export.port';
import type { DiscrepancyRepositoryPort } from '../../ports/repositories/discrepancy.repository.port';
import type { Discrepancy } from '../../../domain/entities/discrepancy.entity';

describe('AuditOrphanHoldsHandler', () => {
  it('ignores active reservations that have not exceeded age threshold (< 20m)', async () => {
    const paymentId = 'pay-recent-hold';
    const mockReservation: GetReservationResponse = {
      reservation_id: 'res-01',
      status: 'ACTIVE',
      amount_vnd: '2000000',
      created_at_iso: new Date(Date.now() - 5 * 60 * 1000).toISOString(), // 5m old
    };

    const accountClient: AccountClientPort = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(null),
    };
    const universityClient: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      inquire: vi.fn().mockResolvedValue(null),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditOrphanHoldsHandler(
      accountClient,
      paymentClient,
      universityClient,
      discrepancyRepo,
    );

    const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));

    expect(result.auditedCount).toBe(1);
    expect(result.orphanCount).toBe(0);
    expect(result.releasedCount).toBe(0);
    expect(accountClient.releaseReservation).not.toHaveBeenCalled();
  });

  it('detects and auto-releases orphan hold when University terminal status is REJECTED (> 20m)', async () => {
    const paymentId = 'pay-orphan';
    const mockReservation: GetReservationResponse = {
      reservation_id: 'res-orphan',
      status: 'ACTIVE',
      amount_vnd: '3000000',
      created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(), // 25m old
    };

    const mockPayment: GetPaymentResponse = {
      payment_id: paymentId,
      payer_id: 'payer-01',
      account_id: 'acc-01',
      obligation_id: 'ob-01',
      student_id: 'st-01',
      amount_vnd: '3000000',
      status: 'FAILED',
      failure_code: 'UNIVERSITY_REJECTED',
      version: 2,
      created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
      completed_at_iso: new Date(Date.now() - 24 * 60 * 1000).toISOString(),
      terms_version: '2026.1',
      recipient_email: 'user@example.com',
    };

    const accountClient: AccountClientPort = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue(mockPayment),
    };
    const universityClient: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'REJECTED', code: 'STUDENT_INACTIVE' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const savedDiscrepancies: Discrepancy[] = [];
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockImplementation((d: Discrepancy) => {
        savedDiscrepancies.push(d);
        return Promise.resolve();
      }),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditOrphanHoldsHandler(
      accountClient,
      paymentClient,
      universityClient,
      discrepancyRepo,
    );

    const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));

    expect(result.auditedCount).toBe(1);
    expect(result.orphanCount).toBe(1);
    expect(result.releasedCount).toBe(1);
    expect(accountClient.releaseReservation).toHaveBeenCalledWith(paymentId, 'ORPHAN_HOLD_CLEANUP');
    expect(savedDiscrepancies).toHaveLength(1);
    expect(savedDiscrepancies[0]!.discrepancyType).toBe('ORPHAN_HOLD_ALERT');
    expect(savedDiscrepancies[0]!.resolved).toBe(true);
  });

  it('strictly forbids release when University confirmed ACCEPTED, flagging UNRESOLVED_SETTLEMENT_MISMATCH', async () => {
    const paymentId = 'pay-accepted-unsettled';
    const mockReservation: GetReservationResponse = {
      reservation_id: 'res-accepted',
      status: 'ACTIVE',
      amount_vnd: '4000000',
      created_at_iso: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    };

    const accountClient: AccountClientPort = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue({ status: 'FAILED' } as GetPaymentResponse),
    };
    const universityClient: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'ACCEPTED', settlementId: 'settle-123' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const savedDiscrepancies: Discrepancy[] = [];
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockImplementation((d: Discrepancy) => {
        savedDiscrepancies.push(d);
        return Promise.resolve();
      }),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditOrphanHoldsHandler(
      accountClient,
      paymentClient,
      universityClient,
      discrepancyRepo,
    );

    const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));

    expect(result.orphanCount).toBe(0);
    expect(result.releasedCount).toBe(0);
    expect(accountClient.releaseReservation).not.toHaveBeenCalled();
    expect(
      savedDiscrepancies.some((d) => d.discrepancyType === 'UNRESOLVED_SETTLEMENT_MISMATCH'),
    ).toBe(true);
  });

  it('strictly forbids release when University status is QUEUED (undecided)', async () => {
    const paymentId = 'pay-queued';
    const mockReservation: GetReservationResponse = {
      reservation_id: 'res-queued',
      status: 'ACTIVE',
      amount_vnd: '4000000',
      created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
    };

    const accountClient: AccountClientPort = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi
        .fn()
        .mockResolvedValue({ status: 'AWAITING_UNIVERSITY' } as GetPaymentResponse),
    };
    const universityClient: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'QUEUED' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditOrphanHoldsHandler(
      accountClient,
      paymentClient,
      universityClient,
      discrepancyRepo,
    );

    const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));

    expect(result.orphanCount).toBe(0);
    expect(result.releasedCount).toBe(0);
    expect(accountClient.releaseReservation).not.toHaveBeenCalled();
  });

  it('retains hold as UNRESOLVED when University inquiry is unavailable / offline', async () => {
    const paymentId = 'pay-uni-down';
    const mockReservation: GetReservationResponse = {
      reservation_id: 'res-uni-down',
      status: 'ACTIVE',
      amount_vnd: '4000000',
      created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
    };

    const accountClient: AccountClientPort = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.SUCCESS),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue({ status: 'FAILED' } as GetPaymentResponse),
    };
    const universityClient: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      inquire: vi.fn().mockRejectedValue(new Error('ECONNREFUSED: University offline')),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditOrphanHoldsHandler(
      accountClient,
      paymentClient,
      universityClient,
      discrepancyRepo,
    );

    const result = await handler.execute(new AuditOrphanHoldsCommand([paymentId], 20, true));

    expect(result.orphanCount).toBe(0);
    expect(result.releasedCount).toBe(0);
    expect(accountClient.releaseReservation).not.toHaveBeenCalled();
  });

  it('defaults to dry-run detection (autoRelease = false) and does not count release when ALREADY_CAPTURED', async () => {
    const paymentId = 'pay-orphan-dryrun';
    const mockReservation: GetReservationResponse = {
      reservation_id: 'res-orphan-dryrun',
      status: 'ACTIVE',
      amount_vnd: '3000000',
      created_at_iso: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
    };
    const accountClient: AccountClientPort = {
      getReservation: vi.fn().mockResolvedValue(mockReservation),
      releaseReservation: vi.fn().mockResolvedValue(ReleaseResult.ALREADY_CAPTURED),
    };
    const paymentClient: PaymentClientPort = {
      getPayment: vi.fn().mockResolvedValue({ status: 'FAILED' } as GetPaymentResponse),
    };
    const universityClient: UniversityTerminalExportPort = {
      read: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      inquire: vi.fn().mockResolvedValue({ outcome: 'REJECTED', code: 'STUDENT_INACTIVE' }),
      close: vi.fn().mockResolvedValue({ outcome: 'CLOSED' }),
    };
    const discrepancyRepo: DiscrepancyRepositoryPort = {
      save: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn().mockResolvedValue(null),
      findByPaymentIdAndType: vi.fn().mockResolvedValue(null),
      listUnresolved: vi.fn().mockResolvedValue([]),
      countUnresolved: vi.fn().mockResolvedValue(0),
    };

    const handler = new AuditOrphanHoldsHandler(
      accountClient,
      paymentClient,
      universityClient,
      discrepancyRepo,
    );

    const dryRunRes = await handler.execute(new AuditOrphanHoldsCommand([paymentId]));
    expect(dryRunRes.orphanCount).toBe(1);
    expect(dryRunRes.releasedCount).toBe(0);
    expect(accountClient.releaseReservation).not.toHaveBeenCalled();

    const failedReleaseRes = await handler.execute(
      new AuditOrphanHoldsCommand([paymentId], 20, true),
    );
    expect(failedReleaseRes.orphanCount).toBe(1);
    expect(failedReleaseRes.releasedCount).toBe(0);
  });
});
