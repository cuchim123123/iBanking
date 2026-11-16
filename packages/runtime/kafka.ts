import { KafkaJS } from '@confluentinc/kafka-javascript';

export { KafkaJS };

export type KafkaClient = KafkaJS.Kafka;
export type KafkaProducer = KafkaJS.Producer;
export type KafkaConsumer = KafkaJS.Consumer;
export type KafkaEachMessagePayload = KafkaJS.EachMessagePayload;
export type KafkaProducerConfig = KafkaJS.ProducerConstructorConfig;
export type KafkaConsumerConfig = KafkaJS.ConsumerConstructorConfig;

export const KafkaLogLevel = KafkaJS.logLevel;

/**
 * Refresh topic metadata every 5s instead of librdkafka's 300s default so
 * consumers discover newly created topics or leader changes quickly.
 */
export const DEFAULT_CONSUMER_METADATA_MAX_AGE_MS = 5_000;

export function createKafkaClient(options: {
  clientId: string;
  brokers: string[];
  logLevel?: KafkaJS.logLevel;
}): KafkaClient {
  return new KafkaJS.Kafka({
    kafkaJS: {
      clientId: options.clientId,
      brokers: options.brokers,
      logLevel: options.logLevel ?? KafkaLogLevel.ERROR,
    },
  });
}
