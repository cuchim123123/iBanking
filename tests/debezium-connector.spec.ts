import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface ConnectorSpec {
  name: string;
  config: Record<string, string>;
}

describe('Debezium banking-outbox-connector configuration', () => {
  const raw = readFileSync(
    resolve(process.cwd(), 'debezium/banking-outbox-connector.json'),
    'utf8',
  );
  const spec = JSON.parse(raw) as ConnectorSpec;
  const cfg = spec.config;

  it('captures public.debezium_heartbeat alongside public.outbox_events for filtered pgoutput publications', () => {
    expect(cfg['plugin.name']).toBe('pgoutput');
    expect(cfg['publication.autocreate.mode']).toBe('filtered');

    const includedTables = cfg['table.include.list'].split(',').map((entry) => entry.trim());
    expect(includedTables).toContain('public.outbox_events');
    expect(includedTables).toContain('public.debezium_heartbeat');

    expect(Number(cfg['heartbeat.interval.ms'])).toBeGreaterThan(0);
    expect(cfg['heartbeat.action.query']).toContain('public.debezium_heartbeat');
    expect(cfg['errors.retry.timeout']).toBe('-1');
    expect(Number(cfg['errors.retry.delay.max.ms'])).toBeGreaterThan(0);
    expect(Number(cfg['retriable.restart.connector.wait.ms'])).toBeGreaterThan(0);
  });

  it('scopes EventRouter exclusively to outbox_events and filters raw heartbeat records', () => {
    const topicPrefix = cfg['topic.prefix'];
    const outboxTopic = `${topicPrefix}.public.outbox_events`;
    const heartbeatTopic = `${topicPrefix}.public.debezium_heartbeat`;

    const transforms = cfg.transforms.split(',').map((entry) => entry.trim());
    expect(transforms).toEqual(['outbox', 'dropHeartbeat']);

    expect(cfg['transforms.outbox.type']).toBe('io.debezium.transforms.outbox.EventRouter');
    expect(cfg['transforms.outbox.predicate']).toBe('isOutbox');
    const outboxRegex = new RegExp(cfg['predicates.isOutbox.pattern']);
    expect(outboxRegex.test(outboxTopic)).toBe(true);
    expect(outboxRegex.test(heartbeatTopic)).toBe(false);

    expect(cfg['transforms.dropHeartbeat.type']).toBe('org.apache.kafka.connect.transforms.Filter');
    expect(cfg['transforms.dropHeartbeat.predicate']).toBe('isHeartbeat');
    const heartbeatRegex = new RegExp(cfg['predicates.isHeartbeat.pattern']);
    expect(heartbeatRegex.test(heartbeatTopic)).toBe(true);
    expect(heartbeatRegex.test(outboxTopic)).toBe(false);
  });
});
