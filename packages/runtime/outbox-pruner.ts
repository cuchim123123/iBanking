import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

const ALLOWED_OUTBOX_TABLES = new Set([
  'payment_outbox_events',
  'account_outbox_events',
  'ledger_outbox_events',
  'otp_outbox_events',
  'notification_outbox_events',
]);

export interface OutboxRetentionPrunerOptions {
  pool: Pool;
  tableName: string;
  retentionHours?: number;
  pruneIntervalMs?: number;
  batchSize?: number;
  retainEventTypes?: readonly string[];
}

/**
 * Periodically prunes aged insert-only outbox rows. Callers can retain event types
 * whose replay guarantees require proof beyond an age cutoff.
 * Uses advisory-lock leadership and bounded batches so pruning never creates table lock spikes
 * or continuous idle polling load. Debezium EventRouter ignores DELETEs (`tombstones.on.delete=false`).
 */
export class OutboxRetentionPruner {
  private readonly logger: Logger;
  private readonly tableName: string;
  private readonly lockKey: string;
  private readonly retentionHours: number;
  private readonly pruneIntervalMs: number;
  private readonly batchSize: number;
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<number> | null = null;

  constructor(private readonly options: OutboxRetentionPrunerOptions) {
    if (!ALLOWED_OUTBOX_TABLES.has(options.tableName)) {
      throw new Error(`Disallowed outbox table name for retention pruner: ${options.tableName}`);
    }
    this.tableName = options.tableName;
    this.lockKey = `outbox-pruner:${this.tableName}`;
    this.retentionHours = Math.max(1, Math.floor(options.retentionHours ?? 24));
    this.pruneIntervalMs = Math.max(1_000, Math.floor(options.pruneIntervalMs ?? 600_000));
    this.batchSize = Math.max(1, Math.min(5_000, Math.floor(options.batchSize ?? 500)));
    this.logger = new Logger(`OutboxPruner[${this.tableName}]`);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      if (!this.running || this.inFlight) return;
      this.inFlight = this.pruneOnce()
        .catch((err: unknown) => {
          this.logger.warn(
            `Outbox retention prune failed for ${this.tableName}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return 0;
        })
        .finally(() => {
          this.inFlight = null;
        });
    }, this.pruneIntervalMs);
    this.timer.unref();
    this.logger.log(
      `Started outbox retention pruner for ${this.tableName} (retention=${this.retentionHours}h, interval=${this.pruneIntervalMs}ms, batch=${this.batchSize})`,
    );
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  async pruneOnce(): Promise<number> {
    const client = await this.options.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired`,
        [this.lockKey],
      );
      if (!lockRes.rows[0]?.acquired) {
        await client.query('ROLLBACK');
        return 0;
      }

      const retained = this.options.retainEventTypes ?? [];
      const delRes = await client.query(
        `DELETE FROM ${this.tableName}
         WHERE id IN (
           SELECT id
           FROM ${this.tableName}
           WHERE occurred_at < clock_timestamp() - make_interval(hours => $1)
           ${retained.length ? 'AND NOT (event_type = ANY($3::text[]))' : ''}
           ORDER BY occurred_at ASC
           LIMIT $2
         )`,
        retained.length
          ? [this.retentionHours, this.batchSize, retained]
          : [this.retentionHours, this.batchSize],
      );
      await client.query('COMMIT');
      const deleted = delRes.rowCount ?? 0;
      if (deleted > 0) {
        this.logger.debug(`Pruned ${deleted} aged outbox rows from ${this.tableName}`);
      }
      return deleted;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
