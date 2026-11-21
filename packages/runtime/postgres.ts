import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { SERVICE_CONFIG, type ServiceConfig } from './config';

export function resolveMigrationDirectory(candidates: readonly string[], label: string): string {
  const match = candidates.find((candidate) => existsSync(candidate));
  if (!match) {
    throw new Error(
      `[${label}] Fatal startup error: SQL migration directory not found in candidates: ${candidates.join(', ')}`,
    );
  }
  return match;
}

export async function runPoolTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
  isolationLevel?: 'READ COMMITTED' | 'REPEATABLE READ',
): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  const onClientError = () => {
    broken = true;
  };
  client.on?.('error', onClientError);
  try {
    await client.query(
      isolationLevel === 'REPEATABLE READ' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN',
    );
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
      throw error;
    }
    throw error;
  } finally {
    client.removeListener?.('error', onClientError);
    client.release(broken);
  }
}

export async function runSqlMigrations(pool: Pool, directory: string): Promise<void> {
  const names = (await readdir(directory)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  if (names.length === 0) {
    throw new Error(`No SQL migration files found in directory: ${directory}`);
  }
  const client = await pool.connect();
  let broken = false;
  const onClientError = () => {
    broken = true;
  };
  client.on?.('error', onClientError);
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ibanking-schema-migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const applied = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const appliedNames = new Set(applied.rows.map(({ name }) => name));
    for (const name of names) {
      if (appliedNames.has(name)) continue;
      await client.query(await readFile(join(directory, name), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.removeListener?.('error', onClientError);
    client.release(broken);
  }
}

export const DEFAULT_DATABASE_POOL_MAX = 10;
export const DEFAULT_DATABASE_POOL_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_PRISMA_POOL_MAX = 5;

export interface PgPoolFactoryOptions {
  connectionString: string;
  timeoutMs: number;
  poolMax?: number;
  idleTimeoutMillis?: number;
  logger: Logger;
  label: string;
}

/**
 * Builds a bounded `pg.Pool` with aligned connection, query, and statement timeouts plus an idle `'error'` guard.
 */
export function createPgPool(options: PgPoolFactoryOptions): Pool {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.poolMax ?? DEFAULT_DATABASE_POOL_MAX,
    idleTimeoutMillis: options.idleTimeoutMillis ?? DEFAULT_DATABASE_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: options.timeoutMs,
    query_timeout: options.timeoutMs,
    statement_timeout: options.timeoutMs,
  });
  pool.on('error', (error) => {
    options.logger.warn(`${options.label} pool client error: ${error.message}`);
  });
  return pool;
}

/**
 * Appends explicit pool limit, connect/pool timeouts (seconds), and PostgreSQL `statement_timeout` (ms) to a Prisma URL.
 */
export function buildPrismaDatasourceUrl(
  rawUrl: string,
  options: { connectionLimit?: number; timeoutMs: number },
): string {
  const timeoutMs = Math.max(1, Math.trunc(options.timeoutMs));
  const timeoutSeconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
  const connectionLimit = String(
    Math.max(1, Math.trunc(options.connectionLimit ?? DEFAULT_PRISMA_POOL_MAX)),
  );
  const parsed = new URL(rawUrl);
  parsed.searchParams.set('connection_limit', connectionLimit);
  parsed.searchParams.set('connect_timeout', timeoutSeconds);
  parsed.searchParams.set('pool_timeout', timeoutSeconds);

  const existingOptions = parsed.searchParams.get('options') ?? '';
  const preservedOptions = existingOptions
    .replace(/(?:^|\s)-c\s*statement_timeout=\S+/g, '')
    .trim();
  const nextOptions = preservedOptions
    ? `${preservedOptions} -c statement_timeout=${timeoutMs}`
    : `-c statement_timeout=${timeoutMs}`;
  parsed.searchParams.set('options', nextOptions);
  return parsed.toString();
}

export interface PrismaClientOptionsShape {
  datasources: { db: { url: string } };
  transactionOptions: { maxWait: number; timeout: number };
  log: [{ emit: 'event'; level: 'warn' }, { emit: 'event'; level: 'error' }];
}

/**
 * Produces uniform PrismaClient options aligned with the service's pool bounds, interactive transaction timeouts, and event logs.
 */
export function buildPrismaClientOptions(
  config: Pick<ServiceConfig, 'DATABASE_URL' | 'DATABASE_TIMEOUT_MS'> &
    Partial<Pick<ServiceConfig, 'PRISMA_POOL_MAX'>>,
): PrismaClientOptionsShape {
  return {
    datasources: {
      db: {
        url: buildPrismaDatasourceUrl(config.DATABASE_URL, {
          connectionLimit: config.PRISMA_POOL_MAX,
          timeoutMs: config.DATABASE_TIMEOUT_MS,
        }),
      },
    },
    transactionOptions: {
      maxWait: config.DATABASE_TIMEOUT_MS,
      timeout: config.DATABASE_TIMEOUT_MS,
    },
    log: [
      { emit: 'event', level: 'warn' },
      { emit: 'event', level: 'error' },
    ],
  };
}

@Injectable()
export class Postgres implements OnApplicationShutdown {
  private readonly logger = new Logger(Postgres.name);
  private readonly pool: Pool;

  constructor(@Inject(SERVICE_CONFIG) config: ServiceConfig) {
    this.pool = createPgPool({
      connectionString: config.DATABASE_URL,
      timeoutMs: config.DATABASE_TIMEOUT_MS,
      poolMax: config.DATABASE_POOL_MAX,
      idleTimeoutMillis: config.DATABASE_POOL_IDLE_TIMEOUT_MS,
      logger: this.logger,
      label: Postgres.name,
    });
  }

  async read<Row extends object>(statement: string, values: unknown[]): Promise<Row[]> {
    return (await this.pool.query<Row>(statement, values)).rows;
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async transaction<T>(
    work: (client: PoolClient) => Promise<T>,
    isolationLevel?: 'READ COMMITTED' | 'REPEATABLE READ',
  ): Promise<T> {
    return runPoolTransaction(this.pool, work, isolationLevel);
  }

  async migrate(directory: string): Promise<void> {
    await runSqlMigrations(this.pool, directory);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
