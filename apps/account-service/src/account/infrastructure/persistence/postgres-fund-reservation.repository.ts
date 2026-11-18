import type { Pool, PoolClient } from 'pg';
import { FundReservation, type ReservationStatus } from '../../domain';
import type { FundReservationRepositoryPort } from '../../application/ports/account.ports';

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

export class PostgresFundReservationRepository implements FundReservationRepositoryPort {
  constructor(private readonly pool: Pool) {}

  private mapRow(row: FundReservationRow): FundReservation {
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

  async findById(id: string, client?: PoolClient): Promise<FundReservation | null> {
    const db = client ?? this.pool;
    const res = await db.query<FundReservationRow>(
      `SELECT id, account_id, amount_vnd::text, status, reason, created_at, expires_at, resolved_at
       FROM fund_reservations WHERE id = $1`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<FundReservation | null> {
    const res = await client.query<FundReservationRow>(
      `SELECT id, account_id, amount_vnd::text, status, reason, created_at, expires_at, resolved_at
       FROM fund_reservations WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (res.rows.length === 0) return null;
    return this.mapRow(res.rows[0]);
  }

  async save(reservation: FundReservation, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO fund_reservations (id, account_id, amount_vnd, status, reason, created_at, expires_at, resolved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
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
  }

  async update(reservation: FundReservation, client: PoolClient): Promise<void> {
    await client.query(
      `UPDATE fund_reservations
       SET status = $2, reason = $3, resolved_at = $4
       WHERE id = $1`,
      [reservation.id, reservation.status, reservation.reason, reservation.resolvedAt],
    );
  }
}
