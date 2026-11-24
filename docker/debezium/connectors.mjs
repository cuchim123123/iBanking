/**
 * Declarative Debezium PostgreSQL WAL CDC connector definitions for all 5 producing Banking
 * logical databases on `banking-db`.
 *
 * Explicitly excludes `reconciliation_db` (no outbox) and external University databases
 * (`tuition-db`, `student-db`, strictly REST/Webhook boundary).
 */

export const BANKING_CDC_DATABASES = [
  {
    name: 'payment-outbox-connector',
    dbname: 'payment_db',
    outboxTable: 'payment_outbox_events',
    topicPrefix: 'ibanking-payment',
    slotName: 'debezium_payment_outbox_slot',
    publicationName: 'debezium_payment_outbox_pub',
    additionalPlacement:
      'event_type:header:eventType,aggregate_type:header:aggregateType,aggregate_id:header:aggregateId,aggregate_version:header:aggregateVersion,payer_id:header:payerId',
  },
  {
    name: 'account-outbox-connector',
    dbname: 'account_db',
    outboxTable: 'account_outbox_events',
    topicPrefix: 'ibanking-account',
    slotName: 'debezium_account_outbox_slot',
    publicationName: 'debezium_account_outbox_pub',
    additionalPlacement:
      'event_type:header:eventType,aggregate_type:header:aggregateType,aggregate_id:header:aggregateId',
  },
  {
    name: 'ledger-outbox-connector',
    dbname: 'ledger_db',
    outboxTable: 'ledger_outbox_events',
    topicPrefix: 'ibanking-ledger',
    slotName: 'debezium_ledger_outbox_slot',
    publicationName: 'debezium_ledger_outbox_pub',
    additionalPlacement:
      'event_type:header:eventType,aggregate_type:header:aggregateType,aggregate_id:header:aggregateId',
  },
  {
    name: 'verification-outbox-connector',
    dbname: 'verification_db',
    outboxTable: 'otp_outbox_events',
    topicPrefix: 'ibanking-verification',
    slotName: 'debezium_verification_outbox_slot',
    publicationName: 'debezium_verification_outbox_pub',
    additionalPlacement: 'event_type:header:eventType',
  },
  {
    name: 'notification-outbox-connector',
    dbname: 'notification_db',
    outboxTable: 'notification_outbox_events',
    topicPrefix: 'ibanking-notification',
    slotName: 'debezium_notification_outbox_slot',
    publicationName: 'debezium_notification_outbox_pub',
    additionalPlacement: 'event_type:header:eventType',
  },
];

export function buildConnectorConfig(
  spec,
  dbOptions = {
    hostname: 'banking-db',
    port: '5432',
    user: 'ibanking_admin',
    password: 'ibanking_admin_password',
    pollIntervalMs: '10',
    heartbeatIntervalMs: '10000',
  },
) {
  const escapedPrefix = spec.topicPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    'connector.class': 'io.debezium.connector.postgresql.PostgresConnector',
    'tasks.max': '1',
    'plugin.name': 'pgoutput',
    'database.hostname': dbOptions.hostname,
    'database.port': String(dbOptions.port),
    'database.user': dbOptions.user,
    'database.password': dbOptions.password,
    'database.dbname': spec.dbname,
    'topic.prefix': spec.topicPrefix,
    'slot.name': spec.slotName,
    'publication.name': spec.publicationName,
    'publication.autocreate.mode': 'filtered',
    'table.include.list': `public.${spec.outboxTable},public.debezium_heartbeat`,
    'snapshot.mode': 'initial',
    'poll.interval.ms': String(dbOptions.pollIntervalMs ?? '10'),
    'tombstones.on.delete': 'false',
    'heartbeat.interval.ms': String(dbOptions.heartbeatIntervalMs ?? '10000'),
    'heartbeat.action.query':
      'INSERT INTO public.debezium_heartbeat (id, last_heartbeat) VALUES (1, NOW()) ON CONFLICT (id) DO UPDATE SET last_heartbeat = NOW();',
    'status.update.interval.ms': '2000',
    'retriable.restart.connector.wait.ms': '2000',
    'errors.retry.timeout': '-1',
    'errors.retry.delay.max.ms': '5000',
    'key.converter': 'org.apache.kafka.connect.storage.StringConverter',
    'value.converter': 'org.apache.kafka.connect.json.JsonConverter',
    'value.converter.schemas.enable': 'false',
    predicates: 'isOutbox,isHeartbeat',
    'predicates.isOutbox.type': 'org.apache.kafka.connect.transforms.predicates.TopicNameMatches',
    'predicates.isOutbox.pattern': `^${escapedPrefix}\\.public\\.${spec.outboxTable}$`,
    'predicates.isHeartbeat.type':
      'org.apache.kafka.connect.transforms.predicates.TopicNameMatches',
    'predicates.isHeartbeat.pattern': `^${escapedPrefix}\\.public\\.debezium_heartbeat$`,
    transforms: 'outbox,dropHeartbeat',
    'transforms.outbox.type': 'io.debezium.transforms.outbox.EventRouter',
    'transforms.outbox.predicate': 'isOutbox',
    'transforms.outbox.route.by.field': 'topic',
    'transforms.outbox.route.topic.replacement': '${routedByValue}',
    'transforms.outbox.table.field.event.id': 'id',
    'transforms.outbox.table.field.event.key': 'partition_key',
    'transforms.outbox.table.field.event.type': 'event_type',
    'transforms.outbox.table.field.event.payload': 'payload',
    'transforms.outbox.table.expand.json.payload': 'true',
    'transforms.outbox.table.fields.additional.placement': spec.additionalPlacement,
    'transforms.dropHeartbeat.type': 'org.apache.kafka.connect.transforms.Filter',
    'transforms.dropHeartbeat.predicate': 'isHeartbeat',
  };
}
