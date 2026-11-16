import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

export function compose(...args) {
  return execFileSync('docker', ['compose', '--env-file', '.env', ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

const urls = new Map();
export function endpoint(service, path) {
  if (!urls.has(service)) {
    const config = JSON.parse(compose('config', '--format', 'json'));
    const [{ target }] = config.services[service].ports;
    urls.set(service, 'http://' + compose('port', service, String(target)));
  }
  return new URL(path, urls.get(service));
}

const psql =
  'PGCONNECT_TIMEOUT=5 exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"';
export function sql(service, query) {
  return compose('exec', '-T', service, 'sh', '-c', psql + ' -c "$1"', 'psql', query);
}

export async function eventually(
  check,
  description = 'Expected committed state did not arrive',
  timeout = 15_000,
) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.fail(description);
}

// Use a psql command marker so the test starts only after the transaction holds its lock.
export async function withSqlBarrier(service, statements, run, { commit = false } = {}) {
  const child = spawn(
    'docker',
    ['compose', '--env-file', '.env', 'exec', '-T', service, 'sh', '-c', psql],
    { stdio: ['pipe', 'pipe', 'inherit'], timeout: 60_000 },
  );
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  let finish = 'ROLLBACK';
  try {
    const marker = async () => {
      for await (const line of lines) {
        if (line === 'barrier-ready') return;
      }
      assert.fail('PostgreSQL barrier closed before acquiring its lock');
    };
    const ready = marker();
    child.stdin.write(
      "BEGIN; SET LOCAL lock_timeout = '5s'; " + statements + '\n\\echo barrier-ready\n',
    );
    await ready;
    // Breaking a readline iterator closes the reader, so retain a data listener for psql's remaining output.
    child.stdout.resume();
    await run();
    if (commit) finish = 'COMMIT';
  } finally {
    if (!child.stdin.destroyed) child.stdin.end(finish + ';\n');
    const [code] = await exited;
    assert.equal(code, 0, 'PostgreSQL barrier process');
    lines.close();
  }
}

export function restart(service) {
  compose('up', '-d', '--wait', '--wait-timeout', '25', service);
}

export function operations(service, ...args) {
  const app =
    service === 'banking' ? 'banking' : service === 'student' ? 'student-management' : 'tuition';
  return JSON.parse(
    compose('exec', '-T', service, 'node', 'dist/apps/' + app + '/src/ops.js', ...args),
  );
}
