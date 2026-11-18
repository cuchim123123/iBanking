import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import type { KafkaProducer } from './kafka';

export interface OutboxRelayOptions {
  pool: Pool;
  producer: KafkaProducer;
  tableName: string;
  pollIntervalMs?: number;
  batchSize?: number;
}

export class TransactionalOutboxRelay {
  private readonly logger: Logger;
  private readonly pool: Pool;
  private readonly producer: KafkaProducer;
  private readonly tableName: string;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private migrationChecked = false;

  constructor(options: OutboxRelayOptions) {
    this.pool = options.pool;
    this.producer = options.producer;
    this.tableName = options.tableName;
    this.pollIntervalMs = options.pollIntervalMs ?? 100;
    this.batchSize = options.batchSize ?? 50;
    this.logger = new Logger(`OutboxRelay[${this.tableName}]`);
  }

  async ensureSchema(): Promise<void> {
    if (this.migrationChecked) return;
    try {
      await this.pool.query(`
        ALTER TABLE ${this.tableName} ADD COLUMN IF NOT EXISTS published_at timestamptz;
        CREATE INDEX IF NOT EXISTS idx_${this.tableName}_unpublished 
        ON ${this.tableName} (occurred_at ASC) 
        WHERE published_at IS NULL;
      `);
      this.migrationChecked = true;
    } catch (err) {
      this.logger.warn(
        `Could not ensure published_at column on ${this.tableName}: ${(err as Error).message}`,
      );
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.ensureSchema();
    this.scheduleNext(0);
    this.logger.log(
      `Started outbox relay for ${this.tableName} (pollInterval=${this.pollIntervalMs}ms)`,
    );
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.logger.log(`Stopped outbox relay for ${this.tableName}`);
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(async () => {
      let hasMore = false;
      try {
        hasMore = await this.relayBatch();
      } catch (err) {
        this.logger.warn(`Error during outbox relay batch: ${(err as Error).message}`);
      }
      this.scheduleNext(hasMore ? 0 : this.pollIntervalMs);
    }, delayMs);
  }

  async relayBatch(): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const selectRes = await client.query<{
        id: string;
        topic: string;
        partition_key: string;
        payload: unknown;
      }>(
        `SELECT id, topic, partition_key, payload
         FROM ${this.tableName}
         WHERE published_at IS NULL
         ORDER BY occurred_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );

      if (selectRes.rows.length === 0) {
        await client.query('COMMIT');
        return false;
      }

      // Group messages by topic for batch publishing
      const byTopic = new Map<string, Array<{ key: string; value: string }>>();
      for (const row of selectRes.rows) {
        const value = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
        const list = byTopic.get(row.topic) ?? [];
        list.push({ key: row.partition_key, value });
        byTopic.set(row.topic, list);
      }

      // Publish to Kafka
      for (const [topic, messages] of byTopic.entries()) {
        await this.producer.send({
          topic,
          messages,
        });
      }

      // Mark published
      const ids = selectRes.rows.map((r) => r.id);
      await client.query(
        `UPDATE ${this.tableName}
         SET published_at = clock_timestamp()
         WHERE id = ANY($1::uuid[])`,
        [ids],
      );

      await client.query('COMMIT');
      this.logger.debug(`Relayed ${ids.length} events from ${this.tableName} to Kafka`);
      return selectRes.rows.length >= this.batchSize;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}
