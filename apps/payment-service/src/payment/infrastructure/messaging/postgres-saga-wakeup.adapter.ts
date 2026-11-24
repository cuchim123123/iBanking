import { Logger } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type {
  SagaLane,
  SagaWakeUpListenerPort,
  SagaWakeUpPort,
} from '../../application/ports/payment.ports';

export const PAYMENT_SAGA_NOTIFY_CHANNEL = 'payment_saga_runnable';

function parseNotifyPayload(raw: string | undefined): {
  lane: SagaLane | 'all';
  sagaId?: string;
} {
  if (!raw) return { lane: 'all' };
  const idx = raw.indexOf(':');
  if (idx === -1) {
    if (raw === 'general' || raw === 'university') {
      return { lane: raw };
    }
    return { lane: 'all', sagaId: raw };
  }
  const laneRaw = raw.slice(0, idx);
  const sagaId = raw.slice(idx + 1) || undefined;
  const lane: SagaLane | 'all' =
    laneRaw === 'general' || laneRaw === 'university' ? laneRaw : 'all';
  return { lane, sagaId };
}

/**
 * Cross-replica PostgreSQL LISTEN/NOTIFY + zero-latency local wake-up adapter for PaymentSagaRunner.
 * - Local notifications fire immediately in-process (0ms) and fan out asynchronously via `pg_notify`
 *   so peer `payment-service` replicas wake immediately after transaction commits.
 * - Auto-reconnects on PostgreSQL restarts; runner recovery polling remains the durability safety net.
 */
export class PostgresSagaWakeUpAdapter implements SagaWakeUpPort, SagaWakeUpListenerPort {
  private readonly logger = new Logger(PostgresSagaWakeUpAdapter.name);
  private listenerClient: PoolClient | null = null;
  private callback: ((lane: SagaLane | 'all', sagaId?: string) => void) | null = null;
  private running = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs = 250;

  constructor(private readonly pool: Pool) {}

  notifyRunnable(lane: SagaLane = 'general', sagaId?: string): void {
    // 1. Immediate in-process wake-up (0ms)
    this.callback?.(lane, sagaId);

    // 2. Cross-replica fan-out via PostgreSQL NOTIFY (best-effort; recovery poll guarantees liveness)
    const payload = sagaId ? `${lane}:${sagaId}` : lane;
    void this.pool
      .query(`SELECT pg_notify($1, $2)`, [PAYMENT_SAGA_NOTIFY_CHANNEL, payload])
      .catch((err: unknown) => {
        this.logger.debug(
          `pg_notify skipped (${PAYMENT_SAGA_NOTIFY_CHANNEL}): ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }

  async start(onNotification: (lane: SagaLane | 'all', sagaId?: string) => void): Promise<void> {
    this.callback = onNotification;
    if (this.running) return;
    this.running = true;
    await this.connectAndListen();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.callback = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const client = this.listenerClient;
    this.listenerClient = null;
    if (client) {
      try {
        await client.query(`UNLISTEN ${PAYMENT_SAGA_NOTIFY_CHANNEL}`);
      } catch {
        // ignore disconnect errors during shutdown
      }
      client.removeAllListeners();
      client.release(true);
    }
  }

  private async connectAndListen(): Promise<void> {
    if (!this.running) return;
    try {
      const client = await this.pool.connect();
      if (!this.running) {
        client.release();
        return;
      }
      this.listenerClient = client;
      this.reconnectDelayMs = 250;

      client.on('notification', (msg) => {
        if (msg.channel !== PAYMENT_SAGA_NOTIFY_CHANNEL) return;
        const parsed = parseNotifyPayload(msg.payload);
        this.callback?.(parsed.lane, parsed.sagaId);
      });

      const handleDisconnect = (reason: string) => {
        if (this.listenerClient === client) {
          this.listenerClient = null;
        }
        client.removeAllListeners();
        try {
          client.release(true);
        } catch {
          // already released
        }
        if (this.running) {
          this.logger.warn(
            `PG LISTEN client disconnected (${reason}); reconnecting in ${this.reconnectDelayMs}ms`,
          );
          this.scheduleReconnect();
        }
      };

      client.on('error', (err) => handleDisconnect(err.message));
      client.on('end', () => handleDisconnect('connection ended'));

      await client.query(`LISTEN ${PAYMENT_SAGA_NOTIFY_CHANNEL}`);
      this.logger.log(`Listening on PostgreSQL channel '${PAYMENT_SAGA_NOTIFY_CHANNEL}'`);
      // Trigger a safety sweep immediately after (re)connecting in case notifications were missed while offline
      this.callback?.('all');
    } catch (err) {
      this.logger.warn(
        `Failed to establish PG LISTEN on ${PAYMENT_SAGA_NOTIFY_CHANNEL}: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(5_000, this.reconnectDelayMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectAndListen();
    }, delay);
    this.reconnectTimer.unref();
  }
}
