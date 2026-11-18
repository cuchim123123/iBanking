import { SSE_EVENT_NAMES, type BankingDomainEvent, type SseServerEvent } from '@ibanking/contracts';
import type {
  SseCatchupReadPort,
  SseEventSink,
  SseRegistration,
  SseStreamPublisherPort,
} from '../ports/sse-stream.port';

export type OpenStreamResult =
  | { ok: true; registration: SseRegistration }
  | { ok: false; reason: 'disabled' | 'connection_limit' };

/**
 * Coordinates authenticated payer SSE sessions and fans out post-commit
 * Kafka events to active local subscribers using MongoDB snapshots.
 */
export class SseNotificationCoordinator {
  private kafkaReady = false;

  constructor(
    private readonly publisher: SseStreamPublisherPort,
    private readonly catchupReader: SseCatchupReadPort,
    private readonly options: {
      enabled: boolean;
      catchupLimit: number;
      initialKafkaReady?: boolean;
    },
  ) {
    this.kafkaReady = options.initialKafkaReady ?? false;
  }

  isKafkaStreamReady(): boolean {
    return this.kafkaReady;
  }

  async openStream(
    payerId: string,
    afterSeq: string | null,
    sink: SseEventSink,
  ): Promise<OpenStreamResult> {
    if (!this.options.enabled) {
      return { ok: false, reason: 'disabled' };
    }

    const registration = this.publisher.registerBuffering(payerId, sink);
    if (!registration) {
      return { ok: false, reason: 'connection_limit' };
    }

    try {
      const catchup = await this.catchupReader.loadCatchup(
        payerId,
        afterSeq,
        this.options.catchupLimit,
      );

      const readyEvent: SseServerEvent = {
        id: catchup.lastSeq,
        event: SSE_EVENT_NAMES.READY,
        data: {
          payerId,
          lastEventId: catchup.lastSeq,
          mode: this.kafkaReady ? 'kafka' : 'fallback',
          connectedAt: new Date().toISOString(),
        },
      };

      sink.writeEvent(readyEvent);
      for (const missed of catchup.events) {
        sink.writeEvent(missed);
      }

      registration.finishCatchup(catchup.lastSeq);
      return { ok: true, registration };
    } catch (error) {
      registration.close();
      throw error;
    }
  }

  async onCommittedDomainEvent(
    event: (BankingDomainEvent | Record<string, unknown>) & { payerId: string },
  ): Promise<number> {
    if (!this.options.enabled) {
      return 0;
    }
    if (!this.publisher.hasSubscribers(event.payerId)) {
      return 0;
    }

    const authoritativeEvents = await this.catchupReader.loadAuthoritativeSnapshotForEvent(
      event.payerId,
      event as BankingDomainEvent,
    );
    let delivered = 0;
    for (const sseEvent of authoritativeEvents) {
      delivered += this.publisher.publishToPayer(event.payerId, sseEvent);
    }
    return delivered;
  }

  async onKafkaHealthChanged(ready: boolean): Promise<void> {
    this.kafkaReady = ready;
    if (!this.options.enabled) {
      return;
    }
    const mode = ready ? 'kafka' : 'fallback';
    const connectedAt = new Date().toISOString();

    for (const payerId of this.publisher.activePayerIds()) {
      const minSeq = this.publisher.minDeliveredSeqForPayer(payerId);
      if (ready) {
        try {
          const catchup = await this.catchupReader.loadCatchup(
            payerId,
            minSeq,
            this.options.catchupLimit,
          );
          for (const missed of catchup.events) {
            this.publisher.publishToPayer(payerId, missed);
          }
          this.publisher.publishToPayer(payerId, {
            id: catchup.lastSeq,
            event: SSE_EVENT_NAMES.READY,
            data: {
              payerId,
              lastEventId: catchup.lastSeq,
              mode,
              connectedAt,
            },
          });
          continue;
        } catch {
          // Fall back to signaling mode change without disrupting connection.
        }
      }

      this.publisher.publishToPayer(payerId, {
        id: minSeq,
        event: SSE_EVENT_NAMES.READY,
        data: {
          payerId,
          lastEventId: minSeq,
          mode,
          connectedAt,
        },
      });
    }
  }
}
