import type { PoolClient } from 'pg';
import type { UniversityInboxPort, TransactionHandle } from '../../application/ports/payment.ports';
import type { UniversityEvidence } from '../../domain/university-evidence';

export class PostgresUniversityInboxRepository implements UniversityInboxPort {
  async record(
    eventId: string,
    paymentId: string,
    evidence: UniversityEvidence,
    tx: TransactionHandle,
  ) {
    const client = tx as PoolClient;
    const values = [eventId, paymentId, JSON.stringify(evidence)];
    const inserted = await client.query(
      `INSERT INTO university_inbox (event_id, payment_id, evidence)
       VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO NOTHING`,
      values,
    );
    if (inserted.rowCount === 1) return 'NEW';
    const {
      rows: [receipt],
    } = await client.query<{ matches: boolean }>(
      'SELECT payment_id = $2 AND evidence = $3::jsonb AS matches FROM university_inbox WHERE event_id = $1',
      values,
    );
    return receipt?.matches ? 'REPLAY' : 'CONFLICT';
  }
}
