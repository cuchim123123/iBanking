import type { Pool, PoolClient } from 'pg';
import { ReconciliationPageRecord } from '../../application/records/reconciliation-page.record';
import type {
  QuarantineItem,
  ReconciliationAuditRepositoryPort,
  ReconciliationStatusSummary,
  RedriveItem,
} from '../../application/ports/repositories/reconciliation-audit.repository.port';

export class PostgresReconciliationAuditRepository implements ReconciliationAuditRepositoryPort {
  constructor(private readonly client: Pool | PoolClient) {}

  async record(page: ReconciliationPageRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO reconciliation_pages (
        id, actor, input_cursor, next_cursor, matched, quarantined, recorded_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        page.id,
        page.actor,
        page.inputCursor,
        page.nextCursor,
        page.matched,
        page.quarantined,
        page.recordedAt,
      ],
    );
  }

  async getLastPage(): Promise<ReconciliationPageRecord | null> {
    const res = await this.client.query<{
      id: string;
      actor: string;
      input_cursor: string | null;
      next_cursor: string | null;
      matched: number;
      quarantined: number;
      recorded_at: Date;
    }>(
      `SELECT id, actor, input_cursor, next_cursor, matched, quarantined, recorded_at
       FROM reconciliation_pages
       ORDER BY recorded_at DESC
       LIMIT 1`,
    );

    if (res.rows.length === 0) {
      return null;
    }

    const row = res.rows[0]!;
    return ReconciliationPageRecord.reconstitute({
      id: row.id,
      actor: row.actor,
      inputCursor: row.input_cursor,
      nextCursor: row.next_cursor,
      matched: row.matched,
      quarantined: row.quarantined,
      recordedAt: row.recorded_at,
    });
  }

  async getCursor(streamName: string): Promise<string | null> {
    const res = await this.client.query<{ high_watermark: string | null }>(
      `SELECT high_watermark
       FROM reconciliation_cursors
       WHERE stream_name = $1`,
      [streamName],
    );
    return res.rows[0]?.high_watermark ?? null;
  }

  async saveCursor(streamName: string, highWatermark: string | null): Promise<void> {
    if (highWatermark === null) {
      return;
    }
    await this.client.query(
      `INSERT INTO reconciliation_cursors (stream_name, high_watermark, updated_at)
       VALUES ($1, $2, clock_timestamp())
       ON CONFLICT (stream_name) DO UPDATE
       SET high_watermark = EXCLUDED.high_watermark,
           updated_at = clock_timestamp()`,
      [streamName, highWatermark],
    );
  }

  async recordQuarantine(quarantine: QuarantineItem): Promise<void> {
    await this.client.query(
      `INSERT INTO settlement_quarantine (
        id, payment_id, source, reason, digest, payload, recorded_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (digest) WHERE digest IS NOT NULL DO NOTHING`,
      [
        quarantine.id,
        quarantine.paymentId,
        quarantine.source,
        quarantine.reason,
        quarantine.digest ?? null,
        JSON.stringify(quarantine.payload),
        quarantine.recordedAt,
      ],
    );
  }

  async recordQuarantineBatch(quarantines: readonly QuarantineItem[]): Promise<void> {
    if (quarantines.length === 0) return;
    await this.client.query(
      `INSERT INTO settlement_quarantine (
         id, payment_id, source, reason, digest, payload, recorded_at
       )
       SELECT u.id, u.payment_id, u.source, u.reason, u.digest, u.payload, u.recorded_at
       FROM unnest(
         $1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::jsonb[], $7::timestamptz[]
       ) AS u(id, payment_id, source, reason, digest, payload, recorded_at)
       ON CONFLICT (digest) WHERE digest IS NOT NULL DO NOTHING`,
      [
        quarantines.map((q) => q.id),
        quarantines.map((q) => q.paymentId),
        quarantines.map((q) => q.source),
        quarantines.map((q) => q.reason),
        quarantines.map((q) => q.digest ?? null),
        quarantines.map((q) => JSON.stringify(q.payload)),
        quarantines.map((q) => q.recordedAt),
      ],
    );
  }

  async recordRedrive(redrive: RedriveItem): Promise<void> {
    await this.client.query(
      `INSERT INTO work_redrives (
        id, work_id, service_name, actor, reason, previous_attempts, recorded_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        redrive.id,
        redrive.workId,
        redrive.serviceName,
        redrive.actor,
        redrive.reason,
        redrive.previousAttempts,
        redrive.recordedAt,
      ],
    );
  }

  async admitPaymentRedrive(
    redrive: Omit<RedriveItem, 'serviceName' | 'previousAttempts'>,
  ): Promise<boolean> {
    const inserted = await this.client.query(
      `INSERT INTO work_redrives (id,work_id,service_name,actor,reason,previous_attempts,recorded_at)
       VALUES ($1,$2,'payment-outcome',$3,$4,0,$5) ON CONFLICT (id) DO NOTHING`,
      [redrive.id, redrive.workId, redrive.actor, redrive.reason, redrive.recordedAt],
    );
    if (inserted.rowCount === 1) return true;
    const existing = await this.client.query(
      `SELECT 1 FROM work_redrives
       WHERE id=$1 AND work_id=$2 AND service_name='payment-outcome' AND actor=$3 AND reason=$4`,
      [redrive.id, redrive.workId, redrive.actor, redrive.reason],
    );
    return existing.rowCount === 1;
  }

  async getStatus(): Promise<ReconciliationStatusSummary> {
    const res = await this.client.query<{
      id: string | null;
      actor: string | null;
      input_cursor: string | null;
      next_cursor: string | null;
      matched: number | null;
      quarantined: number | null;
      recorded_at: Date | null;
      quarantine_count: string;
    }>(
      `SELECT p.id, p.actor, p.input_cursor, p.next_cursor, p.matched, p.quarantined, p.recorded_at,
              (SELECT count(*)::text FROM settlement_quarantine) AS quarantine_count
       FROM (SELECT 1) AS anchor
       LEFT JOIN LATERAL (
         SELECT id, actor, input_cursor, next_cursor, matched, quarantined, recorded_at
         FROM reconciliation_pages
         ORDER BY recorded_at DESC
         LIMIT 1
       ) p ON true`,
    );
    const row = res.rows[0];
    const lastPage =
      row && row.id && row.actor && row.recorded_at
        ? ReconciliationPageRecord.reconstitute({
            id: row.id,
            actor: row.actor,
            inputCursor: row.input_cursor,
            nextCursor: row.next_cursor,
            matched: row.matched ?? 0,
            quarantined: row.quarantined ?? 0,
            recordedAt: row.recorded_at,
          })
        : null;
    return {
      lastPage,
      quarantineCount: parseInt(row?.quarantine_count ?? '0', 10),
    };
  }
}
