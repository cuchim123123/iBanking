export interface LedgerOutboxPort {
  append(event: {
    aggregateType: string;
    aggregateId: string;
    eventType: string;
    topic: string;
    partitionKey: string;
    payload: unknown;
  }): Promise<void>;
}

export const LEDGER_OUTBOX_PORT = Symbol('LEDGER_OUTBOX_PORT');
