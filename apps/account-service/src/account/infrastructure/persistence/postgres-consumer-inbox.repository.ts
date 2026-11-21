import { Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type {
  ConsumerInboxEntry,
  ConsumerInboxPort,
  TransactionHandle,
} from '../../application/ports/account.ports';

@Injectable()
export class PostgresConsumerInboxRepository implements ConsumerInboxPort {
  constructor(private readonly pool: Pool) {}

  async recordIfNew(
    consumerName: string,
    eventId: string,
    eventType: string,
    tx?: TransactionHandle,
    payloadHash?: string,
  ): Promise<boolean> {
    const client = (tx as PoolClient) ?? this.pool;
    const hashBuffer = payloadHash ? Buffer.from(payloadHash, 'hex') : null;
    const res = await client.query<{ event_id: string }>(
      `INSERT INTO consumer_inbox (consumer_name, event_id, event_type, payload_hash, processed_at)
       VALUES ($1, $2, $3, $4, clock_timestamp())
       ON CONFLICT (consumer_name, event_id) DO NOTHING
       RETURNING event_id`,
      [consumerName, eventId, eventType, hashBuffer],
    );
    return res.rows.length > 0;
  }

  async findEntry(
    consumerName: string,
    eventId: string,
    tx?: TransactionHandle,
  ): Promise<ConsumerInboxEntry | null> {
    const client = (tx as PoolClient) ?? this.pool;
    const res = await client.query<{
      payload_hash: Buffer | string | null;
      reply_envelope: unknown | null;
    }>(
      `SELECT payload_hash, reply_envelope
       FROM consumer_inbox
       WHERE consumer_name = $1 AND event_id = $2`,
      [consumerName, eventId],
    );
    const row = res.rows[0];
    if (!row) return null;
    const normalizedHash = Buffer.isBuffer(row.payload_hash)
      ? row.payload_hash.toString('hex')
      : row.payload_hash;
    return {
      payloadHash: normalizedHash,
      replyEnvelope: row.reply_envelope,
    };
  }

  async saveReplyEnvelope(
    consumerName: string,
    eventId: string,
    replyEnvelope: unknown,
    tx?: TransactionHandle,
  ): Promise<void> {
    const client = (tx as PoolClient) ?? this.pool;
    await client.query(
      `UPDATE consumer_inbox
       SET reply_envelope = $3::jsonb
       WHERE consumer_name = $1 AND event_id = $2`,
      [consumerName, eventId, JSON.stringify(replyEnvelope)],
    );
  }
}
