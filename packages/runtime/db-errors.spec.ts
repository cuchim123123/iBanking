import { describe, expect, it, vi } from 'vitest';
import {
  getDatabaseErrorCode,
  isDatabaseTimeoutError,
  isDeadlockError,
  isTransientDatabaseError,
  isUniqueConstraintError,
  runWithDeadlockRetry,
} from './db-errors';

describe('db-errors classification across pg and Prisma', () => {
  it('classifies PostgreSQL and Prisma unique constraint violations identically', () => {
    const pgUnique = Object.assign(new Error('duplicate key'), { code: '23505' });
    const prismaUnique = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    const prismaRawUnique = Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: { code: '23505', message: 'duplicate key value violates unique constraint' },
    });

    expect(isUniqueConstraintError(pgUnique)).toBe(true);
    expect(isUniqueConstraintError(prismaUnique)).toBe(true);
    expect(isUniqueConstraintError(prismaRawUnique)).toBe(true);
    expect(getDatabaseErrorCode(prismaRawUnique)).toBe('23505');
    expect(isUniqueConstraintError(new Error('other'))).toBe(false);
  });

  it('classifies statement, query, pool, and Prisma transaction timeouts', () => {
    const pgStmtTimeout = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    });
    const pgQueryTimeout = new Error('Query read timeout');
    const prismaRawTimeout = Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: { code: '57014' },
    });
    const prismaTxTimeout = Object.assign(new Error('Transaction already closed'), {
      code: 'P2028',
    });
    const prismaPoolTimeout = Object.assign(new Error('Timed out fetching a new connection'), {
      code: 'P2024',
    });

    for (const error of [
      pgStmtTimeout,
      pgQueryTimeout,
      prismaRawTimeout,
      prismaTxTimeout,
      prismaPoolTimeout,
    ]) {
      expect(isDatabaseTimeoutError(error)).toBe(true);
      expect(isTransientDatabaseError(error)).toBe(true);
    }
  });

  it('classifies deadlocks, AggregateError connectivity failures, and Prisma initialization errors', () => {
    const pgDeadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const prismaConflict = Object.assign(new Error('Transaction failed due to write conflict'), {
      code: 'P2034',
    });
    const aggregateConnRefused = new AggregateError(
      [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
      'All connections failed',
    );
    const prismaInit = Object.assign(new Error("Can't reach database server"), {
      name: 'PrismaClientInitializationError',
      errorCode: 'P1001',
    });
    const businessError = new Error('Unknown business failure');

    expect(isDeadlockError(pgDeadlock)).toBe(true);
    expect(isDeadlockError(prismaConflict)).toBe(true);
    expect(isTransientDatabaseError(pgDeadlock)).toBe(true);
    expect(isTransientDatabaseError(prismaConflict)).toBe(true);
    expect(isTransientDatabaseError(aggregateConnRefused)).toBe(true);
    expect(isTransientDatabaseError(prismaInit)).toBe(true);
    expect(isTransientDatabaseError(businessError)).toBe(false);
  });

  it('classifies MongoDB server selection, network, write-conflict, and replica-set failover errors as transient', () => {
    const mongoSelectionTimeout = Object.assign(
      new Error('Server selection timed out after 2000 ms'),
      { name: 'MongoServerSelectionError' },
    );
    const mongoWriteConflict = Object.assign(new Error('WriteConflict'), {
      name: 'MongoServerError',
      code: 112,
      errorLabels: ['TransientTransactionError'],
    });
    const mongoPrimarySteppedDown = Object.assign(new Error('PrimarySteppedDown'), {
      name: 'MongoServerError',
      code: 189,
    });
    const mongoNetworkErr = Object.assign(new Error('socket reset'), {
      name: 'MongoNetworkError',
    });

    expect(isTransientDatabaseError(mongoSelectionTimeout)).toBe(true);
    expect(isTransientDatabaseError(mongoWriteConflict)).toBe(true);
    expect(isTransientDatabaseError(mongoPrimarySteppedDown)).toBe(true);
    expect(isTransientDatabaseError(mongoNetworkErr)).toBe(true);
  });

  it('retries only deadlock/serialization errors up to maxAttempts and propagates non-deadlock errors immediately', async () => {
    let attempts = 0;
    const result = await runWithDeadlockRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        }
        return 'ok';
      },
      { maxAttempts: 3, baseDelayMs: 1 },
    );
    expect(result).toBe('ok');
    expect(attempts).toBe(3);

    const nonDeadlockFn = vi.fn(async () => {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    });
    await expect(
      runWithDeadlockRetry(nonDeadlockFn, { maxAttempts: 3, baseDelayMs: 1 }),
    ).rejects.toThrow('duplicate key');
    expect(nonDeadlockFn).toHaveBeenCalledTimes(1);
  });
});
