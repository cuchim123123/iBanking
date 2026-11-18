import { Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
import type { AccountUnitOfWorkPort } from '../../application/ports/account.ports';

@Injectable()
export class PostgresAccountUnitOfWork implements AccountUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runPoolTransaction(this.pool, work);
  }
}
