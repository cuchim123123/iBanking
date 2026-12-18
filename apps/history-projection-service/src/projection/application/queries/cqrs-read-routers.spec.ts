import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '../ports/payment-history.dao.port';
import { PaymentReadUnavailable } from '../ports/authoritative-payment-read.port';
import type { PaymentStatusView } from '../ports/payment-status.dao.port';
import {
  CqrsPaymentHistoryRouter,
  CqrsPaymentStatusRouter,
  CqrsPaymentTimelineRouter,
  ProjectionCoverage,
} from './cqrs-read-routers';

const createdAt = new Date('2026-12-18T01:01:02.030Z');
const transaction: HistoryEntry = {
  paymentId: 'payment-1',
  invoiceId: 'invoice-1',
  postedAt: '2026-12-18T02:02:02.000001Z',
  amountVnd: '100',
  status: 'SUCCEEDED',
};
const ownerStatus: PaymentStatusView = {
  paymentId: transaction.paymentId,
  invoiceId: transaction.invoiceId,
  amountVnd: transaction.amountVnd,
  createdAt,
  otpExpiresAt: createdAt,
  status: 'SUCCEEDED',
  deliveryStatus: 'UNKNOWN',
};

function setup() {
  const findWatermark = vi.fn(async () => ({ maxContiguousSeq: 9n, generation: 1 }));
  const findLastSeq = vi.fn(async () => 9n);
  const coverage = new ProjectionCoverage(
    { isAvailable: () => true, findWatermark },
    { findLastSeq },
  );
  return { coverage, findLastSeq, findWatermark };
}

describe('Projection-covered payment reads', () => {
  it('retains a covered history page with enrichment', async () => {
    const { coverage } = setup();
    const enriched = { ...transaction, studentName: 'Student Name' };
    const router = new CqrsPaymentHistoryRouter(
      { list: async () => [enriched], findEntries: async () => [enriched] },
      { listWithWatermark: async () => ({ rows: [transaction], lastSeq: 9n }) },
      coverage,
    );
    await expect(router.list('payer', null, 20)).resolves.toEqual([enriched]);
  });

  it('rejects projection pages missing a row even when their sequence matches', async () => {
    const { coverage } = setup();
    const router = new CqrsPaymentHistoryRouter(
      { list: async () => [], findEntries: async () => [] },
      { listWithWatermark: async () => ({ rows: [transaction], lastSeq: 9n }) },
      coverage,
    );
    await expect(router.list('payer', null, 20)).resolves.toEqual([transaction]);
  });

  it('keeps core text search on the Payment owner while profile search can report its own outage', async () => {
    const { coverage, findWatermark } = setup();
    findWatermark.mockResolvedValue({ maxContiguousSeq: 2n, generation: 1 });
    const listWithWatermark = vi.fn(async () => ({ rows: [transaction], lastSeq: 9n }));
    const list = vi.fn(async () => []);
    const router = new CqrsPaymentHistoryRouter(
      { list, findEntries: vi.fn(async () => []) },
      { listWithWatermark },
      coverage,
    );
    await expect(router.list('payer', null, 20, { q: 'invoice' })).resolves.toEqual([transaction]);
    expect(listWithWatermark).toHaveBeenCalledWith('payer', null, 20, { q: 'invoice' });
    await expect(
      router.list('payer', null, 20, { q: 'Faculty', searchScope: 'profile' }),
    ).rejects.toThrow('Provider profile search unavailable');
    expect(list).not.toHaveBeenCalled();
  });

  it('discards enrichment when the projection generation changes during a read', async () => {
    const { coverage, findWatermark } = setup();
    findWatermark
      .mockResolvedValueOnce({ maxContiguousSeq: 9n, generation: 1 })
      .mockResolvedValueOnce({ maxContiguousSeq: 9n, generation: 2 });
    const router = new CqrsPaymentHistoryRouter(
      {
        list: async () => [],
        findEntries: async () => [{ ...transaction, studentName: 'Before rebuild' }],
      },
      { listWithWatermark: async () => ({ rows: [transaction], lastSeq: 9n }) },
      coverage,
    );
    await expect(router.list('payer', null, 20)).resolves.toEqual([transaction]);
  });

  it('keeps committed status if Mongo holds a nonempty stale result or is unavailable', async () => {
    const { coverage } = setup();
    const find = vi
      .fn()
      .mockResolvedValueOnce({ ...ownerStatus, status: 'PROCESSING' })
      .mockRejectedValueOnce(new Error('Mongo unavailable'));
    const router = new CqrsPaymentStatusRouter(
      { find },
      { find: async () => ownerStatus },
      coverage,
    );
    await expect(router.find('payer', 'payment-1')).resolves.toEqual(ownerStatus);
    await expect(router.find('payer', 'payment-1')).resolves.toEqual(ownerStatus);
  });

  it('only supplements status with delivery from the matching owner OTP window', async () => {
    const { coverage } = setup();
    const pending = { ...ownerStatus, status: 'PENDING_OTP' as const };
    const find = vi
      .fn()
      .mockResolvedValueOnce({
        ...pending,
        otpExpiresAt: new Date(0),
        deliveryStatus: 'ACCEPTED_BY_SMTP',
      })
      .mockResolvedValueOnce({ ...pending, deliveryStatus: 'ACCEPTED_BY_SMTP' });
    const router = new CqrsPaymentStatusRouter({ find }, { find: async () => pending }, coverage);
    await expect(router.find('payer', 'payment-1')).resolves.toEqual(pending);
    await expect(router.find('payer', 'payment-1')).resolves.toEqual({
      ...pending,
      deliveryStatus: 'ACCEPTED_BY_SMTP',
    });
  });

  it('never treats owner unavailability as a missing payment', async () => {
    const { coverage } = setup();
    const failure = new PaymentReadUnavailable();
    const find = vi.fn(async () => ownerStatus);
    const router = new CqrsPaymentStatusRouter(
      { find },
      { find: vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(null) },
      coverage,
    );
    await expect(router.find('payer', 'payment-1')).rejects.toBe(failure);
    await expect(router.find('payer', 'payment-1')).resolves.toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('uses owner timeline when Mongo cannot prove coverage', async () => {
    const { coverage, findLastSeq } = setup();
    findLastSeq.mockResolvedValue(10n);
    const findTimeline = vi.fn(async () => null);
    const router = new CqrsPaymentTimelineRouter(
      { findTimeline },
      {
        findTimeline: async () => ({
          paymentId: 'payment-1',
          invoiceId: 'invoice-1',
          amountVnd: '100',
          status: 'SUCCEEDED',
          deliveryStatus: 'UNKNOWN',
          receiptStatus: 'UNKNOWN',
          steps: [],
        }),
      },
      coverage,
    );
    await expect(router.findTimeline('payer', 'payment-1')).resolves.toMatchObject({
      status: 'SUCCEEDED',
    });
    expect(findTimeline).not.toHaveBeenCalled();
  });
});
