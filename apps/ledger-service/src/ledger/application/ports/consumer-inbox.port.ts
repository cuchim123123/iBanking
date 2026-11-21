export interface ConsumerInboxPort {
  recordIfNew(consumerName: string, eventId: string, eventType: string): Promise<boolean>;
}

export const CONSUMER_INBOX_PORT = Symbol('CONSUMER_INBOX_PORT');
