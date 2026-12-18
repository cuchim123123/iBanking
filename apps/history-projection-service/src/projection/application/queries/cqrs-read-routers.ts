import {
  ProfileSearchUnavailable,
  type AuthoritativeHistoryReadPort,
  type AuthoritativeWatermarkReadPort,
} from '../ports/authoritative-payment-read.port';
import type {
  HistoryCursor,
  HistoryEntry,
  HistoryFilters,
  PaymentHistoryProjectionPort,
  PaymentHistoryReadPort,
} from '../ports/payment-history.dao.port';
import type { PaymentStatusReadPort } from '../ports/payment-status.dao.port';
import type { PaymentTimelineReadPort } from '../ports/payment-timeline.dao.port';
import type {
  ReadModelObservabilityPort,
  ReadModelQueryKind,
  ReadProjectionWatermarkPort,
} from '../ports/read-model-watermark.port';

interface ProjectionAttempt<T> {
  result: T | null;
  reason?: string;
}

export class ProjectionCoverage {
  constructor(
    private readonly watermarks: ReadProjectionWatermarkPort,
    private readonly authority: AuthoritativeWatermarkReadPort,
    private readonly observability?: ReadModelObservabilityPort,
  ) {}

  async read<T>(
    payerId: string,
    fetch: () => Promise<T | null>,
    expected?: bigint,
  ): Promise<ProjectionAttempt<T>> {
    if (!this.watermarks.isAvailable()) return { result: null, reason: 'projection_unavailable' };

    try {
      const authoritativeSeq = expected ?? (await this.authority.findLastSeq(payerId));
      const before = await this.watermarks.findWatermark(payerId);
      if (!before || before.maxContiguousSeq !== authoritativeSeq) {
        return { result: null, reason: 'projection_coverage' };
      }
      const result = await fetch();
      if (result === null) return { result: null, reason: 'projection_document_missing' };

      const after = await this.watermarks.findWatermark(payerId);
      if (after?.generation !== before.generation || after.maxContiguousSeq !== authoritativeSeq) {
        return { result: null, reason: 'projection_changed_during_read' };
      }
      return { result };
    } catch {
      return { result: null, reason: 'projection_read_failed' };
    }
  }

  record(query: ReadModelQueryKind, reason?: string): void {
    this.observability?.recordReadRoute(
      query,
      reason ? 'authoritative-grpc-fallback' : 'read-db',
      reason,
    );
  }
}

export class CqrsPaymentStatusRouter implements PaymentStatusReadPort {
  constructor(
    private readonly projection: PaymentStatusReadPort,
    private readonly authority: PaymentStatusReadPort,
    private readonly coverage: ProjectionCoverage,
  ) {}

  async find(payerId: string, paymentId: string) {
    const owner = await this.authority.find(payerId, paymentId);
    if (owner === null) return null;

    const { result, reason } = await this.coverage.read(payerId, async () => {
      const projected = await this.projection.find(payerId, paymentId);
      if (
        projected?.paymentId !== owner.paymentId ||
        projected.invoiceId !== owner.invoiceId ||
        projected.amountVnd !== owner.amountVnd ||
        projected.status !== owner.status ||
        projected.otpExpiresAt?.getTime() !== owner.otpExpiresAt?.getTime()
      )
        return null;
      return projected;
    });
    this.coverage.record('status', reason);
    return result ? { ...owner, deliveryStatus: result.deliveryStatus } : owner;
  }
}

export class CqrsPaymentTimelineRouter implements PaymentTimelineReadPort {
  constructor(
    private readonly projection: PaymentTimelineReadPort,
    private readonly authority: PaymentTimelineReadPort,
    private readonly coverage: ProjectionCoverage,
  ) {}

  async findTimeline(payerId: string, paymentId: string) {
    const { result, reason } = await this.coverage.read(payerId, () =>
      this.projection.findTimeline(payerId, paymentId),
    );
    this.coverage.record('timeline', reason);
    return result ?? this.authority.findTimeline(payerId, paymentId);
  }
}

function enrichOwnerPage(
  ownerRows: HistoryEntry[],
  projectionRows: HistoryEntry[],
): HistoryEntry[] | null {
  const byId = new Map(projectionRows.map((row) => [row.paymentId, row]));
  const rows: HistoryEntry[] = [];
  for (const owner of ownerRows) {
    const projected = byId.get(owner.paymentId);
    if (!(
      projected &&
      owner.invoiceId === projected.invoiceId &&
      owner.status === projected.status &&
      owner.amountVnd === projected.amountVnd &&
      (owner.mssv == null || owner.mssv === projected.mssv)
    ))
      return null;
    rows.push({
      ...projected,
      postedAt: owner.postedAt,
      studentName: owner.studentName ?? projected.studentName,
    });
  }
  return rows;
}

export class CqrsPaymentHistoryRouter implements PaymentHistoryReadPort {
  constructor(
    private readonly projection: PaymentHistoryProjectionPort,
    private readonly authority: AuthoritativeHistoryReadPort,
    private readonly coverage: ProjectionCoverage,
  ) {}

  async list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ) {
    if (filters?.searchScope === 'profile' && filters.q) {
      const { result } = await this.coverage.read(payerId, () =>
        this.projection.list(payerId, cursor, limit, filters),
      );
      if (result === null)
        throw new ProfileSearchUnavailable('Provider profile search unavailable');
      this.coverage.record('history');
      return result;
    }

    const ownerPage = await this.authority.listWithWatermark(payerId, cursor, limit, filters);
    if (ownerPage.rows.length === 0) return ownerPage.rows;
    const { result, reason } = await this.coverage.read(
      payerId,
      async () => {
        const page = await this.projection.findEntries(
          payerId,
          ownerPage.rows.map((row) => row.paymentId),
        );
        return enrichOwnerPage(ownerPage.rows, page);
      },
      ownerPage.lastSeq,
    );
    this.coverage.record('history', reason);
    return result ?? ownerPage.rows;
  }
}
