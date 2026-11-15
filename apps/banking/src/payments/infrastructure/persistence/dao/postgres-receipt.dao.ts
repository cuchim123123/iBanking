import { Injectable } from '@nestjs/common';
import { Postgres } from '@ibanking/runtime/postgres';
import type { ReceiptReadPort } from '../../../application/ports/dao/receipt-read.dao.port';

@Injectable()
export class PostgresReceiptDao implements ReceiptReadPort {
  constructor(private readonly db: Postgres) {}

  async findReceiptTarget(paymentId: string): Promise<{ email: string; amount: string } | null> {
    const [row] = await this.db.read<{ email: string; amount: string }>(
      `SELECT recipient_email AS email, amount_vnd::text AS amount
       FROM payments WHERE id = $1 AND status = 'SUCCEEDED'`,
      [paymentId],
    );
    return row ?? null;
  }
}
