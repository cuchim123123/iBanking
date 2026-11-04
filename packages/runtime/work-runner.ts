import { randomUUID } from 'node:crypto';
import { Logger, type OnApplicationBootstrap, type BeforeApplicationShutdown } from '@nestjs/common';
import type { ServiceConfig } from './config';
import { Postgres } from './postgres';
import { RetryLater } from './retry-after';

export type WorkItem = { id: string; payment_id: string; operation: string; attempts: number };
export type WorkResult = 'done' | 'waiting' | { retryAfterMs: number };

export class WorkRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(WorkRunner.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly db: Postgres,
    private readonly config: ServiceConfig,
    private readonly table: 'outbox' | 'work',
    private readonly operations: string[],
    private readonly handle: (item: WorkItem) => Promise<WorkResult>,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule(): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.active = this.tick().catch(() => {
        this.logger.warn('Work queue poll failed for ' + this.operations.join(', '));
      }).finally(() => this.schedule());
    }, this.config.WORK_POLL_MS);
  }

  private async tick(): Promise<void> {
    const token = randomUUID();
    const [item] = await this.db.read<WorkItem>(
      `WITH candidate AS (
        SELECT id FROM ${this.table} WHERE status = 'PENDING' AND operation = ANY($1::text[])
          AND next_attempt_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until <= clock_timestamp())
        ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE ${this.table} w SET claim_token = $2, lease_until = clock_timestamp() + $3 * interval '1 millisecond'
      FROM candidate WHERE w.id = candidate.id RETURNING w.id, w.payment_id, w.operation, w.attempts`,
      [this.operations, token, this.config.WORK_LEASE_MS],
    );
    if (!item) return;
    let result: WorkResult | 'error';
    let hint = 0;
    try {
      result = await this.handle(item);
      if (typeof result === 'object') hint = result.retryAfterMs;
    } catch (error) {
      result = 'error';
      if (error instanceof RetryLater) hint = error.delayMs;
      this.logger.warn('Work failed for ' + item.operation + ' payment ' + item.payment_id);
    }
    const attempts = result === 'error' ? item.attempts + 1 : 0;
    const status = result === 'done' ? 'DONE' : attempts >= this.config.WORK_ATTEMPT_LIMIT ? 'STALLED' : 'PENDING';
    const backoff = result === 'waiting' || typeof result === 'object' ? this.config.WORK_INQUIRY_MS
      : this.config.WORK_POLL_MS * 2 ** Math.min(attempts, 8) + Math.floor(Math.random() * this.config.WORK_POLL_MS);
    const delay = Math.max(backoff, Math.min(hint, this.config.WORK_MAX_RETRY_AFTER_MS));
    const updated = await this.db.read<{ id: string }>(
      `UPDATE ${this.table} SET status = $3, attempts = $4, next_attempt_at = clock_timestamp() + $5 * interval '1 millisecond',
         lease_until = NULL, claim_token = NULL WHERE id = $1 AND claim_token = $2 RETURNING id`,
      [item.id, token, status, attempts, delay],
    );
    if (status === 'STALLED' && updated.length) {
      this.logger.error({
        event: 'work_retry_exhausted', queue: this.table, operation: item.operation,
        paymentId: item.payment_id, workId: item.id, attempts,
      });
    }
  }
}
