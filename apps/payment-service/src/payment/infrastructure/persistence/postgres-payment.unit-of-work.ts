import { Injectable } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { runPoolTransaction } from '@ibanking/runtime';
import type { PaymentUnitOfWorkPort } from '../../application/ports/payment.ports';

@Injectable()
export class PostgresPaymentUnitOfWork implements PaymentUnitOfWorkPort {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runPoolTransaction(this.pool, work);
  }
}
