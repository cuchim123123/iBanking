import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  formatSseCursor,
  parseSseCursor,
  SSE_EVENT_NAMES,
  uuidv7,
  type SseServerEvent,
} from '@ibanking/contracts';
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
  catchupPaymentSeq: bigint;
  catchupBalanceSeq: bigint;
  maxPaymentSeq: bigint;
  maxBalanceSeq: bigint | null;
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
    let minPayment: bigint | null = null;
    let minBalance: bigint | null = null;
    for (const sub of set) {
      if (minPayment === null || sub.maxPaymentSeq < minPayment) {
        minPayment = sub.maxPaymentSeq;
      }
      if (sub.maxBalanceSeq !== null && (minBalance === null || sub.maxBalanceSeq < minBalance)) {
        minBalance = sub.maxBalanceSeq;
      }
    }
    return formatSseCursor(minPayment ?? 0n, minBalance);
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
      catchupPaymentSeq: 0n,
      catchupBalanceSeq: 0n,
      maxPaymentSeq: 0n,
      maxBalanceSeq: null,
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
        const parsed = parseSseCursor(lastCatchupSeq);
        if (parsed.paymentSeq > subscriber.catchupPaymentSeq) {
          subscriber.catchupPaymentSeq = parsed.paymentSeq;
        }
        if (parsed.paymentSeq > subscriber.maxPaymentSeq) {
          subscriber.maxPaymentSeq = parsed.paymentSeq;
        }
        if (parsed.balanceSeq !== null) {
          if (parsed.balanceSeq > subscriber.catchupBalanceSeq) {
            subscriber.catchupBalanceSeq = parsed.balanceSeq;
          }
          if (parsed.balanceSeq > subscriber.lastBalanceSeq) {
            subscriber.lastBalanceSeq = parsed.balanceSeq;
          }
          if (subscriber.maxBalanceSeq === null || parsed.balanceSeq > subscriber.maxBalanceSeq) {
            subscriber.maxBalanceSeq = parsed.balanceSeq;
          }
        }
        const pending = subscriber.buffer.splice(0, subscriber.buffer.length);
        subscriber.buffering = false;
        for (const bufferedEvent of pending) {
          if (bufferedEvent.event === SSE_EVENT_NAMES.BALANCE_UPDATED) {
            const seq = this.resolveEventSeq(bufferedEvent);
            if (seq === 0n || seq > subscriber.catchupBalanceSeq) {
              this.deliverIfFresh(subscriber, bufferedEvent);
            }
          } else if (bufferedEvent.event === SSE_EVENT_NAMES.PAYMENT_UPDATED) {
            const seq = this.resolveEventSeq(bufferedEvent);
            if (seq > subscriber.catchupPaymentSeq) {
              this.deliverIfFresh(subscriber, bufferedEvent);
            }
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

  private resolveEventSeq(event: SseServerEvent): bigint {
    if (
      event.event === SSE_EVENT_NAMES.BALANCE_UPDATED ||
      event.event === SSE_EVENT_NAMES.PAYMENT_UPDATED
    ) {
      const fromData = this.parseSeq(event.data.payerSeq);
      if (fromData > 0n) {
        return fromData;
      }
    }
    return this.parseSeq(event.id);
  }

  private deliverIfFresh(subscriber: ActiveSubscriber, event: SseServerEvent): boolean {
    const seq = this.resolveEventSeq(event);

    if (event.event === SSE_EVENT_NAMES.BALANCE_UPDATED) {
      if (seq > 0n && seq <= subscriber.lastBalanceSeq) {
        return false;
      }
      if (seq > subscriber.lastBalanceSeq) {
        subscriber.lastBalanceSeq = seq;
      }
      if (subscriber.maxBalanceSeq === null || seq > subscriber.maxBalanceSeq) {
        subscriber.maxBalanceSeq = seq;
      }
    } else if (event.event === SSE_EVENT_NAMES.PAYMENT_UPDATED) {
      const prev =
        subscriber.lastSeqByPayment.get(event.data.paymentId) ?? subscriber.catchupPaymentSeq;
      if (seq > 0n && seq <= prev) {
        return false;
      }
      if (seq > prev) {
        subscriber.lastSeqByPayment.set(event.data.paymentId, seq);
      }
      if (seq > subscriber.maxPaymentSeq) {
        subscriber.maxPaymentSeq = seq;
      }
    } else if (event.event === SSE_EVENT_NAMES.READY) {
      const parsed = parseSseCursor(event.data.lastEventId);
      if (parsed.paymentSeq > subscriber.maxPaymentSeq) {
        subscriber.maxPaymentSeq = parsed.paymentSeq;
      }
      if (
        parsed.balanceSeq !== null &&
        (subscriber.maxBalanceSeq === null || parsed.balanceSeq > subscriber.maxBalanceSeq)
      ) {
        subscriber.maxBalanceSeq = parsed.balanceSeq;
      }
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
