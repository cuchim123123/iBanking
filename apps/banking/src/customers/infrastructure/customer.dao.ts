import { Injectable } from '@nestjs/common';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { CustomerProfile, CustomerReadPort, WalletBalance } from '../application/ports/customer.ports';

@Injectable()
export class CustomerDao implements CustomerReadPort {
  constructor(private readonly db: Postgres) {}

  async findCredentials(username: string) {
    const [row] = await this.db.read<{ id: string; passwordHash: string }>(
      'SELECT id, password_hash AS "passwordHash" FROM customers WHERE username = $1', [username],
    );
    return row ?? null;
  }

  async findProfile(customerId: string): Promise<CustomerProfile | null> {
    const [row] = await this.db.read<CustomerProfile>(
      'SELECT full_name AS "fullName", phone, email FROM customers WHERE id = $1', [customerId],
    );
    return row ?? null;
  }

  async findBalance(customerId: string): Promise<WalletBalance | null> {
    const [row] = await this.db.read<WalletBalance>(
      `SELECT posted_balance_vnd::text AS "postedBalanceVnd",
        (posted_balance_vnd - reserved_vnd)::text AS "availableBalanceVnd"
        FROM accounts WHERE customer_id = $1 AND role = 'PAYER'`, [customerId],
    );
    return row ?? null;
  }
}
