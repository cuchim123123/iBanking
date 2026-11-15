import { randomUUID } from 'node:crypto';
import type { Postgres } from './postgres';
import type { RedrivableWorkTable } from './work-runner';

const lanes: Record<RedrivableWorkTable, string[]> = {
  outbox: ['REVALIDATE', 'RESOLVE', 'RECEIPT'],
  work: ['DECIDE', 'CALLBACK'],
};

const SQL: Record<
  RedrivableWorkTable,
  { stalled: string; lockStalled: string; reschedule: string }
> = {
  outbox: {
    stalled: `SELECT id AS "workId", payment_id AS "paymentId", operation, attempts, next_attempt_at AS "nextAttemptAt"
      FROM outbox WHERE status = 'STALLED' AND operation = ANY($1::text[])
      ORDER BY next_attempt_at, id LIMIT 100`,
    lockStalled: `SELECT attempts FROM outbox WHERE id = $1 AND status = 'STALLED'
      AND operation = ANY($2::text[]) FOR UPDATE`,
    reschedule: `UPDATE outbox SET status = 'PENDING', attempts = 0, next_attempt_at = clock_timestamp(),
      lease_until = NULL, claim_token = NULL WHERE id = $1`,
  },
  work: {
    stalled: `SELECT id AS "workId", payment_id AS "paymentId", operation, attempts, next_attempt_at AS "nextAttemptAt"
      FROM work WHERE status = 'STALLED' AND operation = ANY($1::text[])
      ORDER BY next_attempt_at, id LIMIT 100`,
    lockStalled: `SELECT attempts FROM work WHERE id = $1 AND status = 'STALLED'
      AND operation = ANY($2::text[]) FOR UPDATE`,
    reschedule: `UPDATE work SET status = 'PENDING', attempts = 0, next_attempt_at = clock_timestamp(),
      lease_until = NULL, claim_token = NULL WHERE id = $1`,
  },
};

export class WorkOperations {
  private readonly table: RedrivableWorkTable;

  constructor(
    private readonly db: Postgres,
    table: RedrivableWorkTable,
  ) {
    this.table = table;
  }

  stalled() {
    return this.db.read(SQL[this.table].stalled, [lanes[this.table]]);
  }

  redrive(workId: string, actor: string, reason: string) {
    const queries = SQL[this.table];
    const allowedOperations = lanes[this.table];

    return this.db.transaction(async (client) => {
      const {
        rows: [work],
      } = await client.query<{ attempts: number }>(queries.lockStalled, [
        workId,
        allowedOperations,
      ]);
      if (!work) return false;
      await client.query(
        'INSERT INTO work_redrives (id, work_id, actor, reason, previous_attempts) VALUES ($1, $2, $3, $4, $5)',
        [randomUUID(), workId, actor, reason, work.attempts],
      );
      await client.query(queries.reschedule, [workId]);
      return true;
    });
  }
}
