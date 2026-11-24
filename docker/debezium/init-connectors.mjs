import { z } from 'zod';
import { BANKING_CDC_DATABASES, buildConnectorConfig } from './connectors.mjs';

const envSchema = z.object({
  DEBEZIUM_CONNECT_URL: z.string().url().default('http://debezium-connect:8083'),
  DEBEZIUM_DB_HOST: z.string().min(1).default('banking-db'),
  DEBEZIUM_DB_PORT: z.coerce.number().int().positive().default(5432),
  DEBEZIUM_DB_USER: z.string().min(1).default('ibanking_admin'),
  DEBEZIUM_DB_PASSWORD: z.string().min(1).default('ibanking_admin_password'),
  DEBEZIUM_POLL_INTERVAL_MS: z.coerce.number().int().min(5).max(5000).default(10),
  DEBEZIUM_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  DEBEZIUM_WAIT_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(120000),
});

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForConnect(connectUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${connectUrl}/connectors`);
      if (res.ok) return;
    } catch {
      // Connect not ready yet
    }
    await sleep(1000);
  }
  throw new Error(`Debezium Connect at ${connectUrl} did not become ready within ${timeoutMs}ms`);
}

async function registerAndVerifyConnector(connectUrl, name, config, timeoutMs) {
  const putRes = await fetch(`${connectUrl}/connectors/${encodeURIComponent(name)}/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  });
  if (!putRes.ok) {
    const body = await putRes.text();
    throw new Error(`Failed to register connector ${name}: HTTP ${putRes.status} ${body}`);
  }

  const deadline = Date.now() + timeoutMs;
  let lastStatus = 'unknown';
  while (Date.now() < deadline) {
    const statusRes = await fetch(`${connectUrl}/connectors/${encodeURIComponent(name)}/status`);
    if (statusRes.ok) {
      const status = await statusRes.json();
      const connectorState = status.connector?.state ?? 'UNKNOWN';
      const tasks = Array.isArray(status.tasks) ? status.tasks : [];
      const allTasksRunning = tasks.length > 0 && tasks.every((task) => task.state === 'RUNNING');
      lastStatus = JSON.stringify({ connectorState, tasks: tasks.map((t) => t.state) });
      if (connectorState === 'RUNNING' && allTasksRunning) {
        console.log(`[debezium-init] Connector '${name}' is RUNNING (${tasks.length} task).`);
        return;
      }
      if (tasks.some((t) => t.state === 'FAILED')) {
        // Attempt one explicit task restart for transient startup races
        await fetch(
          `${connectUrl}/connectors/${encodeURIComponent(name)}/restart?includeTasks=true&onlyFailed=true`,
          { method: 'POST' },
        ).catch(() => undefined);
      }
    }
    await sleep(1000);
  }

  throw new Error(
    `Connector '${name}' did not reach RUNNING within ${timeoutMs}ms (last status: ${lastStatus})`,
  );
}

async function main() {
  const env = envSchema.parse(process.env);
  console.log(`[debezium-init] Waiting for Debezium Connect at ${env.DEBEZIUM_CONNECT_URL}...`);
  await waitForConnect(env.DEBEZIUM_CONNECT_URL, env.DEBEZIUM_WAIT_TIMEOUT_MS);

  for (const spec of BANKING_CDC_DATABASES) {
    const config = buildConnectorConfig(spec, {
      hostname: env.DEBEZIUM_DB_HOST,
      port: env.DEBEZIUM_DB_PORT,
      user: env.DEBEZIUM_DB_USER,
      password: env.DEBEZIUM_DB_PASSWORD,
      pollIntervalMs: env.DEBEZIUM_POLL_INTERVAL_MS,
      heartbeatIntervalMs: env.DEBEZIUM_HEARTBEAT_INTERVAL_MS,
    });
    await registerAndVerifyConnector(
      env.DEBEZIUM_CONNECT_URL,
      spec.name,
      config,
      env.DEBEZIUM_WAIT_TIMEOUT_MS,
    );
  }

  console.log(
    `[debezium-init] All ${BANKING_CDC_DATABASES.length} Banking Debezium WAL CDC connectors are RUNNING.`,
  );
}

main().catch((err) => {
  console.error('[debezium-init] Fatal error:', err);
  process.exit(1);
});
