import { Injectable } from '@nestjs/common';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
import type { AccountUnitOfWorkPort } from '../../application/ports/account.ports';

@Injectable()
export class PostgresAccountUnitOfWork implements AccountUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runPoolTransaction(this.pool, work);
  }

  async read<T extends QueryResultRow>(query: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query<T>(query, params);
    return res.rows;
  }
}
