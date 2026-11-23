import { Logger } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { KafkaProducer } from './kafka';

const ALLOWED_OUTBOX_TABLES = new Set([
  'payment_outbox_events',
  'account_outbox_events',
  'ledger_outbox_events',
  'otp_outbox_events',
  'notification_outbox_events',
]);

export interface OutboxRelayOptions {
  pool: Pool;
  producer: KafkaProducer;
  tableName: string;
  pollIntervalMs?: number;
  batchSize?: number;
  maxRelayAttempts?: number;
}

interface OutboxRow {
  id: string;
  topic: string;
  partition_key: string;
  payload: unknown;
  relay_attempts?: number;
}

export class TransactionalOutboxRelay {
  private readonly logger: Logger;
  private readonly pool: Pool;
  private readonly producer: KafkaProducer;
  private readonly tableName: string;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly maxRelayAttempts: number;
  private readonly lockKey: string;

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private leaderClient: PoolClient | null = null;
  private isLeader = false;
  private inFlightPromise: Promise<boolean> | null = null;

  constructor(options: OutboxRelayOptions) {
    if (!ALLOWED_OUTBOX_TABLES.has(options.tableName)) {
      throw new Error(`Disallowed outbox table name: ${options.tableName}`);
    }
    this.pool = options.pool;
    this.producer = options.producer;
    this.tableName = options.tableName;
    this.pollIntervalMs = options.pollIntervalMs ?? 100;
    this.batchSize = options.batchSize ?? 50;
    this.maxRelayAttempts = options.maxRelayAttempts ?? 10;
    this.lockKey = `outbox-relay:${this.tableName}`;
    this.logger = new Logger(`OutboxRelay[${this.tableName}]`);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(0);
    this.logger.log(
      `Started outbox relay for ${this.tableName} (pollInterval=${this.pollIntervalMs}ms)`,
    );
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlightPromise) {
      await this.inFlightPromise.catch(() => {});
      this.inFlightPromise = null;
    }
    await this.releaseLeaderClient();
    this.logger.log(`Stopped outbox relay for ${this.tableName}`);
  }

  private async ensureLeaderClient(): Promise<PoolClient | null> {
    if (!this.leaderClient) {
      const client = await this.pool.connect();
      client.on?.('error', (err: Error) => {
        this.logger.warn(`Outbox leader connection error on ${this.tableName}: ${err.message}`);
        this.isLeader = false;
        this.leaderClient = null;
        try {
          client.release(true);
        } catch {
          // ignore
        }
      });
      this.leaderClient = client;
      this.isLeader = false;
    }

    if (!this.isLeader) {
      try {
        const lockRes = await this.leaderClient.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
          [this.lockKey],
        );
        const locked = lockRes.rows[0]?.locked ?? true;
        if (!locked) {
          return null;
        }
        this.isLeader = true;
      } catch (err) {
        await this.releaseLeaderClient(true);
        throw err;
      }
    }

    return this.leaderClient;
  }

  private async releaseLeaderClient(broken = false): Promise<void> {
    const client = this.leaderClient;
    const wasLeader = this.isLeader;
    this.leaderClient = null;
    this.isLeader = false;
    if (!client) return;

    if (wasLeader && !broken) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [this.lockKey]);
      } catch {
        broken = true;
      }
    }
    try {
      client.release(broken);
    } catch {
      // ignore
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(async () => {
      let hasMore = false;
      try {
        this.inFlightPromise = this.relayBatch();
        hasMore = await this.inFlightPromise;
      } catch (err) {
        this.logger.warn(`Error during outbox relay batch: ${(err as Error).message}`);
      } finally {
        this.inFlightPromise = null;
      }
      this.scheduleNext(hasMore ? 0 : this.pollIntervalMs);
    }, delayMs);
    this.timer.unref?.();
  }

  async relayBatch(): Promise<boolean> {
    const client = await this.ensureLeaderClient();
    if (!client) {
      return false;
    }

    try {
      const selectRes = await client.query<OutboxRow>(
        `SELECT e.id, e.topic, e.partition_key, e.payload, e.relay_attempts
         FROM ${this.tableName} e
         WHERE e.published_at IS NULL
           AND e.quarantined_at IS NULL
           AND (e.next_attempt_at IS NULL OR e.next_attempt_at <= clock_timestamp())
           AND NOT EXISTS (
             SELECT 1
             FROM ${this.tableName} earlier
             WHERE earlier.published_at IS NULL
               AND earlier.quarantined_at IS NULL
               AND earlier.topic = e.topic
               AND earlier.partition_key = e.partition_key
               AND earlier.next_attempt_at > clock_timestamp()
               AND (
                 earlier.occurred_at < e.occurred_at
                 OR (earlier.occurred_at = e.occurred_at AND earlier.id < e.id)
               )
           )
         ORDER BY e.occurred_at ASC, e.id ASC
         LIMIT $1`,
        [this.batchSize],
      );

      if (selectRes.rows.length === 0) {
        return false;
      }

      // Group messages by topic while enforcing contiguous per-(topic, partition_key) publish order
      const byTopic = new Map<
        string,
        Array<{ id: string; key: string; value: string; attempts: number }>
      >();
      for (const row of selectRes.rows) {
        const value = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
        const list = byTopic.get(row.topic) ?? [];
        list.push({
          id: row.id,
          key: row.partition_key,
          value,
          attempts: row.relay_attempts ?? 0,
        });
        byTopic.set(row.topic, list);
      }

      const publishedIds: string[] = [];
      const failedTopics: Array<{ ids: string[]; error: string }> = [];

      for (const [topic, entries] of byTopic.entries()) {
        try {
          await this.producer.send({
            topic,
            messages: entries.map((e) => ({ key: e.key, value: e.value })),
          });
          for (const entry of entries) {
            publishedIds.push(entry.id);
          }
        } catch (err) {
          const errorMessage = (err as Error).message ?? 'Kafka publish failure';
          this.logger.warn(
            `Failed to publish ${entries.length} outbox events to topic ${topic}: ${errorMessage}`,
          );
          failedTopics.push({
            ids: entries.map((e) => e.id),
            error: errorMessage.slice(0, 512),
          });
        }
      }

      if (publishedIds.length > 0) {
        await client.query(
          `UPDATE ${this.tableName}
           SET published_at = clock_timestamp(),
               last_error = NULL
           WHERE id = ANY($1::uuid[])`,
          [publishedIds],
        );
      }

      for (const failed of failedTopics) {
        await client.query(
          `UPDATE ${this.tableName}
           SET relay_attempts = COALESCE(relay_attempts, 0) + 1,
               last_error = $2,
               next_attempt_at = clock_timestamp() + (LEAST(60, POWER(2, LEAST(6, COALESCE(relay_attempts, 0) + 1))) || ' seconds')::interval,
               quarantined_at = CASE
                 WHEN COALESCE(relay_attempts, 0) + 1 >= $3 THEN clock_timestamp()
                 ELSE quarantined_at
               END
           WHERE id = ANY($1::uuid[])`,
          [failed.ids, failed.error, this.maxRelayAttempts],
        );
      }

      if (failedTopics.length > 0 && publishedIds.length === 0) {
        return false;
      }

      this.logger.debug(`Relayed ${publishedIds.length} events from ${this.tableName} to Kafka`);
      return selectRes.rows.length >= this.batchSize;
    } catch (err) {
      await this.releaseLeaderClient(true);
      throw err;
    }
  }
}
