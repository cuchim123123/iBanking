import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

/** Only stops the container ID returned by this invocation of docker run. */
export function startFixture(
  image: string,
  containerPort: number,
  options: string[],
  command: string[] = [],
) {
  const name = 'ibanking-pass0-' + randomUUID();
  const id = docker(
    'run',
    '--detach',
    '--rm',
    '--pull=never',
    '--name',
    name,
    '--publish',
    '127.0.0.1::' + containerPort,
    ...options,
    image,
    ...command,
  );
  const stop = () => docker('stop', '--time', '3', id);
  try {
    const endpoint = docker('port', id, containerPort + '/tcp');
    const match = /^127\.0\.0\.1:(\d+)$/.exec(endpoint);
    if (!match) throw new Error('Expected a single loopback fixture port');
    return {
      port: Number(match[1]),
      stop,
      logs: () => docker('logs', '--tail', '20', id),
      exec: (...args: string[]) => docker('exec', id, ...args),
    };
  } catch (error) {
    stop();
    throw error;
  }
}

export async function waitFor<T>(
  read: () => Promise<T | undefined>,
  label: string,
  timeoutMs: number,
) {
  const deadline = performance.now() + timeoutMs;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(30);
  } while (performance.now() < deadline);
  throw new Error(label + ' timed out');
}
