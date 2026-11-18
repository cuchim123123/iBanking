import type { BankingDomainEvent, SseServerEvent } from '@ibanking/contracts';

export const SSE_PUBLISHER_PORT = Symbol('SSE_PUBLISHER_PORT');
export const SSE_CATCHUP_READ_PORT = Symbol('SSE_CATCHUP_READ_PORT');

export interface SseEventSink {
  writeEvent(event: SseServerEvent): void;
  close(): void;
}

export interface SseRegistration {
  connectionId: string;
  finishCatchup(lastCatchupSeq: string): void;
  close(): void;
}

export interface SseStreamPublisherPort {
  hasSubscribers(payerId: string): boolean;
  activePayerIds(): string[];
  minDeliveredSeqForPayer(payerId: string): string;
  canAccept(payerId: string): boolean;
  registerBuffering(payerId: string, sink: SseEventSink): SseRegistration | null;
  publishToPayer(payerId: string, event: SseServerEvent): number;
}

export interface SseCatchupResult {
  lastSeq: string;
  events: SseServerEvent[];
}

export interface SseCatchupReadPort {
  loadCatchup(payerId: string, afterSeq: string | null, limit: number): Promise<SseCatchupResult>;
  loadAuthoritativeSnapshotForEvent(
    payerId: string,
    event: BankingDomainEvent | Record<string, unknown>,
  ): Promise<SseServerEvent[]>;
}
