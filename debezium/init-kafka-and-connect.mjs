import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { z } from 'zod';

const { Kafka, logLevel } = KafkaJS;

const topicsEnvSchema = z.object({
  KAFKA_BROKERS: z.string().trim().min(1),
  KAFKA_CLIENT_ID: z.string().trim().min(1).default('ibanking-debezium-init'),
  KAFKA_REPLICATION_FACTOR: z.coerce.number().int().min(1).default(1),
  KAFKA_TOPIC_PARTITIONS: z.coerce.number().int().min(1).default(6),
  KAFKA_DLQ_PARTITIONS: z.coerce.number().int().min(1).default(3),
});

const fullEnvSchema = topicsEnvSchema.extend({
  DEBEZIUM_CONNECT_URL: z.string().trim().min(1).default('http://debezium-connect:8083'),
  BANKING_DB_HOST: z.string().trim().min(1).default('banking-db'),
  BANKING_DB_PORT: z.string().trim().min(1).default('5432'),
  BANKING_DB_NAME: z.string().trim().min(1),
  BANKING_DB_USER: z.string().trim().min(1),
  BANKING_DB_PASSWORD: z.string().trim().min(1),
  TUITION_DB_HOST: z.string().trim().min(1).default('tuition-db'),
  TUITION_DB_PORT: z.string().trim().min(1).default('5432'),
  TUITION_DB_NAME: z.string().trim().min(1),
  TUITION_DB_USER: z.string().trim().min(1),
  TUITION_DB_PASSWORD: z.string().trim().min(1),
  STUDENT_DB_HOST: z.string().trim().min(1).default('student-db'),
  STUDENT_DB_PORT: z.string().trim().min(1).default('5432'),
  STUDENT_DB_NAME: z.string().trim().min(1),
  STUDENT_DB_USER: z.string().trim().min(1),
  STUDENT_DB_PASSWORD: z.string().trim().min(1),
});

function sleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

async function ensureTopics(env, heartbeatTopics) {
  const brokers = env.KAFKA_BROKERS.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const kafka = new Kafka({
    kafkaJS: {
      clientId: env.KAFKA_CLIENT_ID,
      brokers,
      logLevel: logLevel.WARN,
    },
  });
  const admin = kafka.admin();
  await admin.connect();

  try {
    const existing = new Set(await admin.listTopics());
    const desired = [
      ...heartbeatTopics.map((topic) => ({
        topic,
        partitions: 1,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      })),
      {
        topic: 'banking.payment.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.customer.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.settlement.signals.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'tuition.obligation.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'student.profile.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'compact',
      },
      {
        topic: 'banking.email.requests.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.retry.15s.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.retry.60s.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '86400000',
      },
      {
        topic: 'banking.email.dlq.v1',
        partitions: env.KAFKA_DLQ_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '2592000000',
      },
      {
        topic: 'banking.email.events.v1',
        partitions: env.KAFKA_TOPIC_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '604800000',
      },
      {
        topic: 'banking.projector.dlq.v1',
        partitions: env.KAFKA_DLQ_PARTITIONS,
        cleanupPolicy: 'delete',
        retentionMs: '2592000000',
      },
    ];

    const missing = desired
      .filter((item) => !existing.has(item.topic))
      .map((item) => ({
        topic: item.topic,
        numPartitions: item.partitions,
        replicationFactor: env.KAFKA_REPLICATION_FACTOR,
        configEntries: [
          { name: 'cleanup.policy', value: item.cleanupPolicy },
          ...(item.retentionMs ? [{ name: 'retention.ms', value: item.retentionMs }] : []),
        ],
      }));

    if (missing.length > 0) {
      await admin.createTopics({
        topics: missing,
      });
      console.log(
        `Created ${missing.length} Kafka topics: ${missing.map((t) => t.topic).join(', ')}`,
      );
    } else {
      console.log('All Kafka topics already exist.');
    }
  } finally {
    await admin.disconnect();
  }
}

async function waitForConnect(connectUrl) {
  const deadline = Date.now() + 90_000;
  let lastError = 'not ready';

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${connectUrl}/connectors`);
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(1000);
  }

  throw new Error(`Debezium Connect at ${connectUrl} did not become ready in time (${lastError})`);
}

async function putConnectorConfig(connectUrl, name, config) {
  const deadline = Date.now() + 45_000;
  let lastStatus = 0;
  let lastBody = '';

  while (Date.now() < deadline) {
    const response = await fetch(`${connectUrl}/connectors/${encodeURIComponent(name)}/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(config),
    });
    if (response.ok) {
      console.log(`Registered/updated Debezium connector "${name}" (HTTP ${response.status}).`);
      return;
    }
    lastStatus = response.status;
    lastBody = await response.text();
    if (response.status !== 409 && response.status < 500) {
      throw new Error(`Connector registration failed with HTTP ${lastStatus}: ${lastBody}`);
    }
    await sleep(1000);
  }

  throw new Error(
    `Timed out registering Debezium connector "${name}" (${lastStatus}: ${lastBody})`,
  );
}

async function waitForConnectorRunning(connectUrl, name) {
  const deadline = Date.now() + 60_000;
  let lastState = 'UNKNOWN';

  while (Date.now() < deadline) {
    const response = await fetch(`${connectUrl}/connectors/${encodeURIComponent(name)}/status`);
    if (response.ok) {
      const status = await response.json();
      const connectorState = status?.connector?.state ?? 'UNKNOWN';
      const tasks = Array.isArray(status?.tasks) ? status.tasks : [];
      const failedTask = tasks.find((task) => task.state === 'FAILED');
      if (failedTask) {
        throw new Error(
          `Debezium task ${failedTask.id} FAILED: ${failedTask.trace ?? 'no stacktrace'}`,
        );
      }
      if (connectorState === 'FAILED') {
        throw new Error(`Debezium connector "${name}" FAILED`);
      }
      if (
        connectorState === 'RUNNING' &&
        tasks.length > 0 &&
        tasks.every((task) => task.state === 'RUNNING')
      ) {
        console.log(`Debezium connector "${name}" and ${tasks.length} task(s) are RUNNING.`);
        return;
      }
      lastState = `${connectorState} (tasks: ${tasks.map((t) => t.state).join(',') || 'none'})`;
    }
    await sleep(1000);
  }

  throw new Error(`Debezium connector "${name}" did not reach RUNNING (last state: ${lastState})`);
}

async function loadConnectorSpec(scriptDir, fileName, dbEnv) {
  const templateRaw = await readFile(resolve(scriptDir, fileName), 'utf8');
  const template = JSON.parse(templateRaw);
  const connectorName = String(template.name);
  const topicPrefix = String(template.config['topic.prefix']);
  const heartbeatTopic = `__debezium-heartbeat.${topicPrefix}`;
  const config = {
    ...template.config,
    'database.hostname': dbEnv.host,
    'database.port': dbEnv.port,
    'database.dbname': dbEnv.name,
    'database.user': dbEnv.user,
    'database.password': dbEnv.password,
  };
  return { connectorName, heartbeatTopic, config };
}

async function loadHeartbeatTopic(scriptDir, fileName) {
  const templateRaw = await readFile(resolve(scriptDir, fileName), 'utf8');
  const template = JSON.parse(templateRaw);
  const topicPrefix = String(template.config['topic.prefix']);
  return `__debezium-heartbeat.${topicPrefix}`;
}

async function main() {
  const topicsOnly = process.argv.includes('--topics-only');
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const connectorFiles = [
    'banking-outbox-connector.json',
    'tuition-outbox-connector.json',
    'student-outbox-connector.json',
  ];

  if (topicsOnly) {
    const env = topicsEnvSchema.parse(process.env);
    const heartbeatTopics = await Promise.all(
      connectorFiles.map((fileName) => loadHeartbeatTopic(scriptDir, fileName)),
    );
    await ensureTopics(env, heartbeatTopics);
    return;
  }

  const env = fullEnvSchema.parse(process.env);
  const specs = await Promise.all([
    loadConnectorSpec(scriptDir, 'banking-outbox-connector.json', {
      host: env.BANKING_DB_HOST,
      port: env.BANKING_DB_PORT,
      name: env.BANKING_DB_NAME,
      user: env.BANKING_DB_USER,
      password: env.BANKING_DB_PASSWORD,
    }),
    loadConnectorSpec(scriptDir, 'tuition-outbox-connector.json', {
      host: env.TUITION_DB_HOST,
      port: env.TUITION_DB_PORT,
      name: env.TUITION_DB_NAME,
      user: env.TUITION_DB_USER,
      password: env.TUITION_DB_PASSWORD,
    }),
    loadConnectorSpec(scriptDir, 'student-outbox-connector.json', {
      host: env.STUDENT_DB_HOST,
      port: env.STUDENT_DB_PORT,
      name: env.STUDENT_DB_NAME,
      user: env.STUDENT_DB_USER,
      password: env.STUDENT_DB_PASSWORD,
    }),
  ]);

  await ensureTopics(
    env,
    specs.map((spec) => spec.heartbeatTopic),
  );

  await waitForConnect(env.DEBEZIUM_CONNECT_URL);
  for (const spec of specs) {
    await putConnectorConfig(env.DEBEZIUM_CONNECT_URL, spec.connectorName, spec.config);
    await waitForConnectorRunning(env.DEBEZIUM_CONNECT_URL, spec.connectorName);
  }
}

await main();
