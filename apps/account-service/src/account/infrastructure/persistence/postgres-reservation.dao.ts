import type { Pool } from 'pg';
import type {
  ReservationReadPort,
  ReservationReadView,
} from '../../application/ports/account.ports';

export class PostgresReservationDao implements ReservationReadPort {
  constructor(private readonly pool: Pool) {}

  async findByPaymentId(paymentId: string): Promise<ReservationReadView | null> {
    const {
      rows: [row],
    } = await this.pool.query<{
      id: string;
      account_id: string;
      amount_vnd: string;
      status: ReservationReadView['status'];
      reason: string | null;
      created_at: Date;
      resolved_at: Date | null;
    }>(
      `SELECT id, account_id, amount_vnd::text, status, reason, created_at, resolved_at
       FROM fund_reservations WHERE id = $1`,
      [paymentId],
    );
    if (!row) return null;
    return {
      reservationId: row.id,
      accountId: row.account_id,
      status: row.status,
      amountVnd: BigInt(row.amount_vnd),
      createdAtIso: row.created_at.toISOString(),
      resolvedAtIso: row.resolved_at?.toISOString() ?? null,
      releaseReason: row.reason,
    };
  }
}
