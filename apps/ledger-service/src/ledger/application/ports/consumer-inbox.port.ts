export interface ConsumerInboxEntry {
  eventType: string;
  payloadHash: string | null;
  identityHash?: string | null;
  replyEnvelope: unknown | null;
}

export interface ConsumerInboxPort {
  recordIfNew(
    consumerName: string,
    eventId: string,
    eventType: string,
    payloadHash?: string,
    identityHash?: string,
  ): Promise<boolean>;
  findEntry(consumerName: string, eventId: string): Promise<ConsumerInboxEntry | null>;
  saveReplyEnvelope(consumerName: string, eventId: string, replyEnvelope: unknown): Promise<void>;
}

export const CONSUMER_INBOX_PORT = Symbol('CONSUMER_INBOX_PORT');
