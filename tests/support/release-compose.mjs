import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const gateway = 'http://127.0.0.1:8080';
export const universityWeb = 'http://127.0.0.1:3103';
export const mailpit = 'http://127.0.0.1:8025';
export const adminToken =
  process.env.ADMIN_API_TOKEN ?? 'dev_admin_api_token_for_local_compose_only';

export async function compose(...args) {
  const { stdout } = await run('docker', ['compose', '-f', 'compose.microservices.yaml', ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  return stdout.trim();
}

export async function verifyFixture() {
  assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^ibanking-pass7-[a-z0-9-]+$/);
  // A test must never write through a gateway running outside its selected project.
  const [banking, university, mailbox] = await Promise.all([
    compose('port', 'gateway', '80'),
    compose('port', 'university-web', '3103'),
    compose('port', 'mailpit', '8025'),
  ]);
  assert.equal(banking, new URL(gateway).host);
  assert.equal(university, new URL(universityWeb).host);
  assert.equal(mailbox, new URL(mailpit).host);
}

export function psql(service, role, database, sql) {
  return compose(
    'exec',
    '-T',
    service,
    'psql',
    '-XAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    role,
    '-d',
    database,
    '-c',
    sql,
  );
}

export function bankingDb(role, database, sql) {
  return psql('banking-db', role, database, sql);
}

export function universityDb(owner, sql) {
  return psql(owner + '-db', owner + '_user', owner + '_db', sql);
}

export async function jsonRequest(
  base,
  route,
  { body, method = 'GET', token, key, expected = 200 } = {},
) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.json().catch(() => ({}));
  assert.equal(
    response.status,
    expected,
    `${method} ${route}: ${result.code ?? 'unexpected status'}`,
  );
  return result;
}

export async function waitFor(read, label, timeoutMs = 30_000, intervalMs = 200) {
  const deadline = performance.now() + timeoutMs;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(intervalMs);
  } while (performance.now() < deadline);
  throw new Error(label + ' did not converge');
}
