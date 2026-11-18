export const CONSUMER_INBOX_PORT = Symbol('CONSUMER_INBOX_PORT');

export interface ConsumerInboxPort {
  isProcessed(consumerName: string, eventId: string): Promise<boolean>;
  markProcessed(consumerName: string, eventId: string, eventType: string): Promise<void>;
}
