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

  async getStatus(): Promise<ReconciliationStatusSummary> {
    const lastPage = await this.getLastPage();
    const countRes = await this.client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM settlement_quarantine`,
    );
    const quarantineCount = parseInt(countRes.rows[0]?.count ?? '0', 10);
    return {
      lastPage,
      quarantineCount,
    };
  }
}
