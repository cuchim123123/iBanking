import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { SSE_EVENT_NAMES, uuidv7, type SseServerEvent } from '@ibanking/contracts';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import type {
  SseEventSink,
  SseRegistration,
  SseStreamPublisherPort,
} from '../application/ports/sse-stream.port';

interface ActiveSubscriber {
  readonly connectionId: string;
  readonly payerId: string;
  readonly sink: SseEventSink;
  buffering: boolean;
  readonly buffer: SseServerEvent[];
  catchupSeq: bigint;
  maxSeq: bigint;
  lastBalanceSeq: bigint;
  readonly lastSeqByPayment: Map<string, bigint>;
  closed: boolean;
}

@Injectable()
export class SseBrokerService implements SseStreamPublisherPort, OnApplicationShutdown {
  private readonly subscribersByPayer = new Map<string, Set<ActiveSubscriber>>();
  private totalConnections = 0;

  constructor(@Inject(SERVICE_CONFIG) private readonly config: HistoryProjectionConfig) {}

  hasSubscribers(payerId: string): boolean {
    const set = this.subscribersByPayer.get(payerId);
    return set !== undefined && set.size > 0;
  }

  activePayerIds(): string[] {
    return [...this.subscribersByPayer.keys()];
  }

  minDeliveredSeqForPayer(payerId: string): string {
    const set = this.subscribersByPayer.get(payerId);
    if (!set || set.size === 0) return '0';
    let min: bigint | null = null;
    for (const sub of set) {
      if (min === null || sub.maxSeq < min) {
        min = sub.maxSeq;
      }
    }
    return (min ?? 0n).toString();
  }

  canAccept(payerId: string): boolean {
    if (this.totalConnections >= this.config.SSE_MAX_TOTAL_CONNECTIONS) {
      return false;
    }
    const perPayer = this.subscribersByPayer.get(payerId)?.size ?? 0;
    return perPayer < this.config.SSE_MAX_CONNECTIONS_PER_PAYER;
  }

  getConnectionCounts(): { total: number; payers: number } {
    return {
      total: this.totalConnections,
      payers: this.subscribersByPayer.size,
    };
  }

  registerBuffering(payerId: string, sink: SseEventSink): SseRegistration | null {
    if (!this.canAccept(payerId)) {
      return null;
    }

    const subscriber: ActiveSubscriber = {
      connectionId: uuidv7(),
      payerId,
      sink,
      buffering: true,
      buffer: [],
      catchupSeq: 0n,
      maxSeq: 0n,
      lastBalanceSeq: 0n,
      lastSeqByPayment: new Map(),
      closed: false,
    };

    let set = this.subscribersByPayer.get(payerId);
    if (!set) {
      set = new Set();
      this.subscribersByPayer.set(payerId, set);
    }
    set.add(subscriber);
    this.totalConnections += 1;

    return {
      connectionId: subscriber.connectionId,
      finishCatchup: (lastCatchupSeq: string) => {
        if (subscriber.closed) return;
        const watermarkSeq = this.parseSeq(lastCatchupSeq);
        if (watermarkSeq > subscriber.catchupSeq) {
          subscriber.catchupSeq = watermarkSeq;
        }
        if (watermarkSeq > subscriber.lastBalanceSeq) {
          subscriber.lastBalanceSeq = watermarkSeq;
        }
        if (watermarkSeq > subscriber.maxSeq) {
          subscriber.maxSeq = watermarkSeq;
        }
        const pending = subscriber.buffer.splice(0, subscriber.buffer.length);
        subscriber.buffering = false;
        for (const bufferedEvent of pending) {
          if (this.parseSeq(bufferedEvent.id) > watermarkSeq) {
            this.deliverIfFresh(subscriber, bufferedEvent);
          }
        }
      },
      close: () => {
        this.removeSubscriber(subscriber);
      },
    };
  }

  publishToPayer(payerId: string, event: SseServerEvent): number {
    const set = this.subscribersByPayer.get(payerId);
    if (!set || set.size === 0) {
      return 0;
    }

    let delivered = 0;
    for (const subscriber of [...set]) {
      if (subscriber.closed) continue;
      if (subscriber.buffering) {
        if (subscriber.buffer.length < 250) {
          subscriber.buffer.push(event);
        }
        continue;
      }
      if (this.deliverIfFresh(subscriber, event)) {
        delivered += 1;
      }
    }
    return delivered;
  }

  onApplicationShutdown(): void {
    for (const set of this.subscribersByPayer.values()) {
      for (const subscriber of [...set]) {
        this.removeSubscriber(subscriber);
      }
    }
    this.subscribersByPayer.clear();
    this.totalConnections = 0;
  }

  private deliverIfFresh(subscriber: ActiveSubscriber, event: SseServerEvent): boolean {
    const seq = this.parseSeq(event.id);

    if (event.event === SSE_EVENT_NAMES.BALANCE_UPDATED) {
      if (seq > 0n && seq <= subscriber.lastBalanceSeq) {
        return false;
      }
      if (seq > subscriber.lastBalanceSeq) {
        subscriber.lastBalanceSeq = seq;
      }
    } else if (event.event === SSE_EVENT_NAMES.PAYMENT_UPDATED) {
      const prev = subscriber.lastSeqByPayment.get(event.data.paymentId) ?? subscriber.catchupSeq;
      if (seq > 0n && seq <= prev) {
        return false;
      }
      if (seq > prev) {
        subscriber.lastSeqByPayment.set(event.data.paymentId, seq);
      }
    }

    if (seq > subscriber.maxSeq) {
      subscriber.maxSeq = seq;
    }

    try {
      subscriber.sink.writeEvent(event);
      return true;
    } catch {
      this.removeSubscriber(subscriber);
      return false;
    }
  }

  private removeSubscriber(subscriber: ActiveSubscriber): void {
    if (subscriber.closed) return;
    subscriber.closed = true;
    const set = this.subscribersByPayer.get(subscriber.payerId);
    if (set) {
      set.delete(subscriber);
      if (set.size === 0) {
        this.subscribersByPayer.delete(subscriber.payerId);
      }
    }
    this.totalConnections = Math.max(0, this.totalConnections - 1);
    try {
      subscriber.sink.close();
    } catch {
      // Ignore already-closed sink cleanup failures.
    }
  }

  private parseSeq(raw: string): bigint {
    try {
      return BigInt(raw);
    } catch {
      return 0n;
    }
  }
}
