import {
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { uuidv7 } from '@ibanking/contracts';
import type { WorkerServiceConfig } from './config';
import { Postgres } from './postgres';
import { RetryLater } from './retry-after';

export type WorkItem = { id: string; payment_id: string; operation: string; attempts: number };
export type WorkResult = 'done' | 'waiting' | { retryAfterMs: number };
export type RedrivableWorkTable = 'outbox' | 'work';
export type WorkTable = RedrivableWorkTable | 'otp_outbox';

const CLAIM_OUTBOX_SQL = `WITH candidate AS (
  SELECT id FROM outbox WHERE status = 'PENDING' AND operation = ANY($1::text[])
    AND next_attempt_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until <= clock_timestamp())
  ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE outbox w SET claim_token = $2, lease_until = clock_timestamp() + $3 * interval '1 millisecond'
FROM candidate WHERE w.id = candidate.id RETURNING w.id, w.payment_id, w.operation, w.attempts`;

const CLAIM_WORK_SQL = `WITH candidate AS (
  SELECT id FROM work WHERE status = 'PENDING' AND operation = ANY($1::text[])
    AND next_attempt_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until <= clock_timestamp())
  ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE work w SET claim_token = $2, lease_until = clock_timestamp() + $3 * interval '1 millisecond'
FROM candidate WHERE w.id = candidate.id RETURNING w.id, w.payment_id, w.operation, w.attempts`;

const CLAIM_OTP_OUTBOX_SQL = `WITH candidate AS (
  SELECT id FROM otp_outbox WHERE status = 'PENDING' AND operation = ANY($1::text[])
    AND next_attempt_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until <= clock_timestamp())
  ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE otp_outbox w SET claim_token = $2, lease_until = clock_timestamp() + $3 * interval '1 millisecond'
FROM candidate WHERE w.id = candidate.id RETURNING w.id, w.payment_id, w.operation, w.attempts`;

const FINISH_OUTBOX_SQL = `UPDATE outbox SET status = $3, attempts = $4,
  next_attempt_at = clock_timestamp() + $5 * interval '1 millisecond',
  lease_until = NULL, claim_token = NULL
WHERE id = $1 AND claim_token = $2 RETURNING id`;

const FINISH_WORK_SQL = `UPDATE work SET status = $3, attempts = $4,
  next_attempt_at = clock_timestamp() + $5 * interval '1 millisecond',
  lease_until = NULL, claim_token = NULL
WHERE id = $1 AND claim_token = $2 RETURNING id`;

const FINISH_OTP_OUTBOX_SQL = `UPDATE otp_outbox SET status = $3, attempts = $4,
  next_attempt_at = clock_timestamp() + $5 * interval '1 millisecond',
  lease_until = NULL, claim_token = NULL,
  encrypted_otp = CASE WHEN $3 IN ('DONE', 'STALLED') THEN NULL ELSE encrypted_otp END
WHERE id = $1 AND claim_token = $2 RETURNING id`;

const TABLE_SQL: Record<WorkTable, { claim: string; finish: string }> = {
  outbox: { claim: CLAIM_OUTBOX_SQL, finish: FINISH_OUTBOX_SQL },
  work: { claim: CLAIM_WORK_SQL, finish: FINISH_WORK_SQL },
  otp_outbox: { claim: CLAIM_OTP_OUTBOX_SQL, finish: FINISH_OTP_OUTBOX_SQL },
};

export function computeNextAttemptDelayMs(
  result: WorkResult | 'error',
  attempts: number,
  hintMs: number,
  config: Pick<WorkerServiceConfig, 'WORK_INQUIRY_MS' | 'WORK_POLL_MS' | 'WORK_MAX_RETRY_AFTER_MS'>,
  jitterRandom = Math.random(),
): number {
  const backoff =
    result === 'waiting' || typeof result === 'object'
      ? config.WORK_INQUIRY_MS
      : config.WORK_POLL_MS * 2 ** Math.min(attempts, 8) +
        Math.floor(jitterRandom * config.WORK_POLL_MS);
  return Math.max(backoff, Math.min(hintMs, config.WORK_MAX_RETRY_AFTER_MS));
}

export class WorkRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(WorkRunner.name);
  private readonly queries: { claim: string; finish: string };
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private stopping = false;
  private wakeRequested = false;
  private pollLoopActive = false;

  constructor(
    private readonly db: Postgres,
    private readonly config: WorkerServiceConfig,
    private readonly table: WorkTable,
    private readonly operations: string[],
    private readonly handle: (item: WorkItem) => Promise<WorkResult>,
    private readonly pollIntervalMs?: number,
  ) {
    this.queries = TABLE_SQL[table];
  }

  onApplicationBootstrap(): void {
    this.schedule();
  }

  trigger(): void {
    if (this.stopping) return;
    this.wakeRequested = true;
    if (this.pollLoopActive) return;
    clearTimeout(this.timer);
    this.runCycle();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule(): void {
    if (this.stopping) return;
    const delay = this.wakeRequested ? 0 : (this.pollIntervalMs ?? this.config.WORK_POLL_MS);
    this.wakeRequested = false;
    this.timer = setTimeout(() => this.runCycle(), delay);
  }

  private runCycle(): void {
    if (this.stopping || this.pollLoopActive) return;
    this.pollLoopActive = true;
    this.wakeRequested = false;
    this.active = this.processNext()
      .then((didWork) => {
        if (didWork) {
          this.wakeRequested = true;
        }
      })
      .catch(() => {
        this.logger.warn('Work queue poll failed for ' + this.operations.join(', '));
      })
      .finally(() => {
        this.pollLoopActive = false;
        this.schedule();
      });
  }

  async processNext(): Promise<boolean> {
    const token = uuidv7();
    const [item] = await this.db.read<WorkItem>(this.queries.claim, [
      this.operations,
      token,
      this.config.WORK_LEASE_MS,
    ]);
    if (!item) return false;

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
    const status =
      result === 'done'
        ? 'DONE'
        : attempts >= this.config.WORK_ATTEMPT_LIMIT
          ? 'STALLED'
          : 'PENDING';
    const delay = computeNextAttemptDelayMs(result, attempts, hint, this.config);

    const updated = await this.db.read<{ id: string }>(this.queries.finish, [
      item.id,
      token,
      status,
      attempts,
      delay,
    ]);
    if (status === 'STALLED' && updated.length) {
      this.logger.error({
        event: 'work_retry_exhausted',
        queue: this.table,
        operation: item.operation,
        paymentId: item.payment_id,
        workId: item.id,
        attempts,
      });
    }
    return true;
  }
}
