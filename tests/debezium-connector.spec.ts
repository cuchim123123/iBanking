import { describe, expect, it } from 'vitest';
import { BANKING_CDC_DATABASES, buildConnectorConfig } from '../docker/debezium/connectors.mjs';

describe('Banking Debezium WAL CDC Connectors Configuration', () => {
  it('covers all 5 producing Banking logical databases and explicitly excludes University and Reconciliation DBs', () => {
    const dbNames = BANKING_CDC_DATABASES.map((c) => c.dbname);
    expect(dbNames).toEqual([
      'payment_db',
      'account_db',
      'ledger_db',
      'verification_db',
      'notification_db',
    ]);
    expect(dbNames).not.toContain('tuition_db');
    expect(dbNames).not.toContain('student_db');
    expect(dbNames).not.toContain('reconciliation_db');
  });

  it('uses unique replication slots, publications, and topic prefixes per logical DB with heartbeat LSN advancement and safe DELETE handling', () => {
    const slots = new Set<string>();
    const pubs = new Set<string>();
    const prefixes = new Set<string>();

    for (const spec of BANKING_CDC_DATABASES) {
      const cfg = buildConnectorConfig(spec, {
        hostname: 'banking-db',
        port: '5432',
        user: 'cdc_user',
        password: 'unit-test-placeholder',
      });

      expect(slots.has(spec.slotName)).toBe(false);
      expect(pubs.has(spec.publicationName)).toBe(false);
      expect(prefixes.has(spec.topicPrefix)).toBe(false);
      slots.add(spec.slotName);
      pubs.add(spec.publicationName);
      prefixes.add(spec.topicPrefix);

      expect(cfg['plugin.name']).toBe('pgoutput');
      expect(cfg['publication.autocreate.mode']).toBe('filtered');
      expect(cfg['table.include.list']).toBe(
        `public.${spec.outboxTable},public.debezium_heartbeat`,
      );
      expect(cfg['tombstones.on.delete']).toBe('false');
      expect(cfg['heartbeat.action.query']).toContain('public.debezium_heartbeat');
      expect(cfg['transforms']).toBe('outbox,dropHeartbeat');
      expect(cfg['transforms.outbox.type']).toBe('io.debezium.transforms.outbox.EventRouter');
      expect(cfg['transforms.outbox.predicate']).toBe('isOutbox');
      expect(cfg['transforms.outbox.route.by.field']).toBe('topic');
      expect(cfg['transforms.outbox.table.field.event.key']).toBe('partition_key');
      expect(cfg['transforms.outbox.table.expand.json.payload']).toBe('true');
      expect(cfg['transforms.dropHeartbeat.type']).toBe(
        'org.apache.kafka.connect.transforms.Filter',
      );
      expect(cfg['transforms.dropHeartbeat.predicate']).toBe('isHeartbeat');
      expect(cfg['value.converter']).toBe('org.apache.kafka.connect.json.JsonConverter');
      expect(cfg['value.converter.schemas.enable']).toBe('false');
      expect(cfg['key.converter']).toBe('org.apache.kafka.connect.storage.StringConverter');

      const outboxRegex = new RegExp(cfg['predicates.isOutbox.pattern']);
      const heartbeatRegex = new RegExp(cfg['predicates.isHeartbeat.pattern']);
      expect(outboxRegex.test(`${spec.topicPrefix}.public.${spec.outboxTable}`)).toBe(true);
      expect(outboxRegex.test(`${spec.topicPrefix}.public.debezium_heartbeat`)).toBe(false);
      expect(heartbeatRegex.test(`${spec.topicPrefix}.public.debezium_heartbeat`)).toBe(true);
      expect(heartbeatRegex.test(`${spec.topicPrefix}.public.${spec.outboxTable}`)).toBe(false);
    }
  });
});
