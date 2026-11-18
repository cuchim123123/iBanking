import type { PoolClient } from 'pg';
import type { AccountOperation } from '../../domain';
import type { AccountOperationRepositoryPort } from '../../application/ports/account.ports';

export class PostgresAccountOperationRepository implements AccountOperationRepositoryPort {
  async record(operation: AccountOperation, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO account_operations (id, account_id, payment_id, type, amount_vnd, resulting_posted_vnd, resulting_reserved_vnd, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (account_id, payment_id, type) DO NOTHING`,
      [
        operation.id,
        operation.accountId,
        operation.paymentId,
        operation.type,
        operation.amountVnd.toString(),
        operation.resultingPostedVnd.toString(),
        operation.resultingReservedVnd.toString(),
        operation.recordedAt,
      ],
    );
  }
}
