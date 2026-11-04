import { randomUUID } from 'node:crypto';
import type { Postgres } from './postgres';

const lanes = {
  outbox: ['REVALIDATE', 'RESOLVE', 'RECEIPT'],
  work: ['DECIDE', 'CALLBACK'],
};

export class WorkOperations {
  constructor(private readonly db: Postgres, private readonly table: keyof typeof lanes) {}

  stalled() {
    return this.db.read(
      `SELECT id AS "workId", payment_id AS "paymentId", operation, attempts, next_attempt_at AS "nextAttemptAt"
       FROM ${this.table} WHERE status = 'STALLED' AND operation = ANY($1::text[])
       ORDER BY next_attempt_at, id LIMIT 100`,
      [lanes[this.table]],
    );
  }

  redrive(workId: string, actor: string, reason: string) {
    return this.db.transaction(async client => {
      const { rows: [work] } = await client.query<{ attempts: number }>(
        `SELECT attempts FROM ${this.table} WHERE id = $1 AND status = 'STALLED'
         AND operation = ANY($2::text[]) FOR UPDATE`, [workId, lanes[this.table]],
      );
      if (!work) return false;
      await client.query(
        'INSERT INTO work_redrives (id, work_id, actor, reason, previous_attempts) VALUES ($1, $2, $3, $4, $5)',
        [randomUUID(), workId, actor, reason, work.attempts],
      );
      await client.query(
        `UPDATE ${this.table} SET status = 'PENDING', attempts = 0, next_attempt_at = clock_timestamp(),
         lease_until = NULL, claim_token = NULL WHERE id = $1`, [workId],
      );
      return true;
    });
  }
}
