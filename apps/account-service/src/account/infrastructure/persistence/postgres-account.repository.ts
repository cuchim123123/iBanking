import type { Pool, PoolClient } from 'pg';
import { Account, FundReservation, type AccountRole, type ReservationStatus } from '../../domain';
import type {
  AccountReservationLockResult,
  AccountReservationPort,
  AccountReservationScope,
  ReservationReadPort,
  ReservationReadView,
} from '../../application/ports/account.ports';

interface AccountRow {
  id: string;
  customer_id: string;
  account_number: string;
  role: AccountRole;
  currency: string;
  posted_balance_vnd: string;
  reserved_vnd: string;
  created_at: Date;
  updated_at: Date;
}

interface FundReservationRow {
  id: string;
  account_id: string;
  amount_vnd: string;
  status: ReservationStatus;
  reason: string | null;
  created_at: Date;
  expires_at: Date;
  resolved_at: Date | null;
}

export class PostgresAccountRepository implements AccountReservationPort, ReservationReadPort {
  constructor(private readonly pool: Pool) {}

  private mapAccountRow(row: AccountRow): Account {
    return Account.reconstitute({
      id: row.id,
      customerId: row.customer_id,
      accountNumber: row.account_number,
      role: row.role,
      currency: row.currency,
      postedBalanceVnd: row.posted_balance_vnd,
      reservedVnd: row.reserved_vnd,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  private mapReservationRow(row: FundReservationRow): FundReservation {
    return FundReservation.reconstitute({
      id: row.id,
      accountId: row.account_id,
      amountVnd: row.amount_vnd,
      status: row.status,
      reason: row.reason,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      resolvedAt: row.resolved_at,
    });
  }

  private async findReservationForUpdate(
    reservationId: string,
    client: PoolClient,
  ): Promise<FundReservation | null> {
    const res = await client.query<FundReservationRow>(
      `SELECT id, account_id, amount_vnd::text, status, reason, created_at, expires_at, resolved_at
       FROM fund_reservations WHERE id = $1 FOR UPDATE`,
      [reservationId],
    );
    if (res.rows.length === 0) return null;
    return this.mapReservationRow(res.rows[0]!);
  }

  async findByPaymentId(
    paymentId: string,
    client?: PoolClient,
  ): Promise<ReservationReadView | null> {
    const db = client ?? this.pool;
    const res = await db.query<FundReservationRow>(
      `SELECT id, account_id, amount_vnd::text, status, reason, created_at, expires_at, resolved_at
       FROM fund_reservations WHERE id = $1`,
      [paymentId],
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0]!;
    return {
      reservationId: row.id,
      accountId: row.account_id,
      status: row.status,
      amountVnd: BigInt(row.amount_vnd),
      createdAtIso: row.created_at.toISOString(),
    };
  }

  async findByCustomerId(customerId: string, client?: PoolClient): Promise<Account | null> {
    const db = client ?? this.pool;
    const res = await db.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE customer_id = $1`,
      [customerId],
    );
    if (res.rows.length === 0) return null;
    return this.mapAccountRow(res.rows[0]!);
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<Account | null> {
    const res = await client.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapAccountRow(res.rows[0]!);
  }

  async findByCustomerIdForUpdate(customerId: string, client: PoolClient): Promise<Account | null> {
    const res = await client.query<AccountRow>(
      `SELECT id, customer_id, account_number, role, currency,
              posted_balance_vnd::text, reserved_vnd::text, created_at, updated_at
       FROM accounts WHERE customer_id = $1 FOR UPDATE`,
      [customerId],
    );
    if (res.rows.length === 0) return null;
    return this.mapAccountRow(res.rows[0]!);
  }

  /**
   * Preserves canonical lock order inside persistence: locks `accounts` row FIRST,
   * then locks the target `fund_reservations` row SECOND.
   */
  async findByIdWithReservationForUpdate(
    accountId: string,
    reservationId: string,
    client: PoolClient,
  ): Promise<AccountReservationLockResult> {
    const account = await this.findByIdForUpdate(accountId, client);
    const reservation = await this.findReservationForUpdate(reservationId, client);
    return { account, reservation };
  }

  /**
   * Enforces canonical lock order (`accounts FOR UPDATE OF a` first, followed by
   * `fund_reservations FOR UPDATE` second) in 2 queries instead of 3.
   */
  async findByReservationIdForUpdate(
    reservationId: string,
    client: PoolClient,
  ): Promise<AccountReservationScope | null> {
    const accountRes = await client.query<AccountRow>(
      `SELECT a.id, a.customer_id, a.account_number, a.role, a.currency,
              a.posted_balance_vnd::text, a.reserved_vnd::text, a.created_at, a.updated_at
       FROM accounts a
       JOIN fund_reservations r ON r.account_id = a.id
       WHERE r.id = $1
       FOR UPDATE OF a`,
      [reservationId],
    );
    if (accountRes.rows.length === 0) return null;

    const account = this.mapAccountRow(accountRes.rows[0]!);
    const reservation = await this.findReservationForUpdate(reservationId, client);
    if (!reservation) return null;
    return { account, reservation };
  }

  async save(account: Account, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO accounts (id, customer_id, account_number, role, currency, posted_balance_vnd, reserved_vnd, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        account.id,
        account.customerId,
        account.accountNumber,
        account.role,
        account.currency,
        account.postedBalanceVnd.toString(),
        account.reservedVnd.toString(),
        account.createdAt,
        account.updatedAt,
      ],
    );
  }

  async update(account: Account, client: PoolClient): Promise<void> {
    const res = await client.query(
      `UPDATE accounts
       SET posted_balance_vnd = $2, reserved_vnd = $3, updated_at = $4, version = version + 1
       WHERE id = $1`,
      [
        account.id,
        account.postedBalanceVnd.toString(),
        account.reservedVnd.toString(),
        account.updatedAt,
      ],
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new Error(`Account ${account.id} not found during update`);
    }
  }

  async saveReservation(reservation: FundReservation, client: PoolClient): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      `INSERT INTO fund_reservations (id, account_id, amount_vnd, status, reason, created_at, expires_at, resolved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        reservation.id,
        reservation.accountId,
        reservation.amountVnd.toString(),
        reservation.status,
        reservation.reason,
        reservation.createdAt,
        reservation.expiresAt,
        reservation.resolvedAt,
      ],
    );
    return res.rows.length > 0;
  }

  async updateReservation(reservation: FundReservation, client: PoolClient): Promise<void> {
    const res = await client.query(
      `UPDATE fund_reservations
       SET status = $2, reason = $3, resolved_at = $4
       WHERE id = $1 AND status = 'ACTIVE'`,
      [reservation.id, reservation.status, reservation.reason, reservation.resolvedAt],
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new Error(
        `FundReservation ${reservation.id} is missing or no longer ACTIVE during update`,
      );
    }
  }

  async updatePostedBalance(
    id: string,
    postedBalanceVnd: bigint,
    updatedAt: Date,
    client: PoolClient,
  ): Promise<boolean> {
    const res = await client.query(
      `UPDATE accounts
       SET posted_balance_vnd = $2,
           updated_at = $3,
           version = version + 1
       WHERE id = $1
         AND $2::bigint >= reserved_vnd`,
      [id, postedBalanceVnd.toString(), updatedAt],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
