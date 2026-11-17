import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceConfig } from './config';

const { createdPools } = vi.hoisted(() => ({
  createdPools: [] as Array<
    EventEmitter & { options: Record<string, unknown>; end: ReturnType<typeof vi.fn> }
  >,
}));

vi.mock('pg', () => {
  class FakePool extends EventEmitter {
    end = vi.fn(async () => undefined);
    constructor(readonly options: Record<string, unknown>) {
      super();
      createdPools.push(this);
    }
  }
  return { Pool: FakePool };
});

import {
  Postgres,
  buildPrismaClientOptions,
  buildPrismaDatasourceUrl,
  runPoolTransaction,
} from './postgres';
import { RuntimeModule } from './runtime.module';

function makeServiceConfig(): ServiceConfig {
  return {
    PARTNER_BANK_ID: 'IBANK-VN',
    BANK_PARTNER_TOKEN: '0'.repeat(32),
    PORT: 3001,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/banking',
    DATABASE_TIMEOUT_MS: 5000,
    DATABASE_POOL_MAX: 10,
    DATABASE_POOL_IDLE_TIMEOUT_MS: 30_000,
    PRISMA_POOL_MAX: 5,
    ADMIN_API_TOKEN: '0'.repeat(32),
  };
}

describe('Postgres & Prisma pool configuration', () => {
  afterEach(() => {
    createdPools.length = 0;
  });

  it('registers bounded pool options and an idle error listener on pg.Pool', async () => {
    const postgres = new Postgres({
      ...makeServiceConfig(),
      DATABASE_POOL_MAX: 14,
      DATABASE_POOL_IDLE_TIMEOUT_MS: 12_000,
    });
    expect(createdPools).toHaveLength(1);

    const pool = createdPools[0]!;
    expect(pool.options).toMatchObject({
      max: 14,
      idleTimeoutMillis: 12_000,
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
      statement_timeout: 5000,
    });
    expect(pool.listenerCount('error')).toBe(1);
    expect(() => pool.emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow();

    await postgres.onApplicationShutdown();
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it('builds Prisma datasource URLs with bounded pool limit, timeouts, and statement_timeout', () => {
    const url = buildPrismaDatasourceUrl(
      'postgresql://banking:secret@banking-db:5432/banking?schema=public&options=-c%20statement_timeout%3D999%20-c%20application_name%3Dapp',
      { connectionLimit: 6, timeoutMs: 4500 },
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get('schema')).toBe('public');
    expect(parsed.searchParams.get('connection_limit')).toBe('6');
    expect(parsed.searchParams.get('connect_timeout')).toBe('5');
    expect(parsed.searchParams.get('pool_timeout')).toBe('5');
    expect(parsed.searchParams.get('options')).toBe(
      '-c application_name=app -c statement_timeout=4500',
    );
  });

  it('builds uniform PrismaClient options aligned with DATABASE_TIMEOUT_MS and PRISMA_POOL_MAX', () => {
    const options = buildPrismaClientOptions({
      DATABASE_URL: 'postgresql://banking:secret@localhost:5432/banking',
      DATABASE_TIMEOUT_MS: 7500,
      PRISMA_POOL_MAX: 8,
    });

    expect(options.transactionOptions).toEqual({ maxWait: 7500, timeout: 7500 });
    expect(options.log).toEqual([
      { emit: 'event', level: 'warn' },
      { emit: 'event', level: 'error' },
    ]);
    const parsed = new URL(options.datasources.db.url);
    expect(parsed.searchParams.get('connection_limit')).toBe('8');
    expect(parsed.searchParams.get('connect_timeout')).toBe('8');
    expect(parsed.searchParams.get('pool_timeout')).toBe('8');
    expect(parsed.searchParams.get('options')).toBe('-c statement_timeout=7500');
  });

  it('allows RuntimeModule to omit Write-DB Postgres provider for Read-DB-only workers', () => {
    const readOnlyRuntime = RuntimeModule.register(makeServiceConfig(), {
      includeDatabase: false,
    });
    expect(readOnlyRuntime.providers).toHaveLength(1);
    expect(readOnlyRuntime.exports).not.toContain(Postgres);
  });

  it('guards checked-out PoolClients against unhandled error events and evicts broken connections on release', async () => {
    class FakeCheckedOutClient extends EventEmitter {
      query = vi.fn(async (sql: string) => {
        if (sql === 'SELECT 1') {
          this.emit('error', new Error('terminating connection due to administrator command'));
          throw new Error('terminating connection due to administrator command');
        }
        return { rows: [] };
      });
      release = vi.fn();
    }
    const client = new FakeCheckedOutClient();
    const fakePool = {
      connect: vi.fn(async () => client),
    } as unknown as Parameters<typeof runPoolTransaction>[0];

    await expect(
      runPoolTransaction(fakePool, async (c) => {
        await c.query('SELECT 1');
      }),
    ).rejects.toThrow('terminating connection due to administrator command');

    expect(client.listenerCount('error')).toBe(0);
    expect(client.release).toHaveBeenCalledWith(true);
  });
});
