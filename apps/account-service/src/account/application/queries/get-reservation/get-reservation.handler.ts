import type { ReservationReadPort } from '../../ports/account.ports';

export interface GetReservationResult {
  reservationId: string;
  status: 'ACTIVE' | 'CAPTURED' | 'RELEASED' | '';
  amountVnd: bigint;
  createdAtIso: string;
}

export class GetReservationHandler {
  constructor(private readonly reservations: ReservationReadPort) {}

  async execute(paymentId: string): Promise<GetReservationResult | null> {
    const reservation = await this.reservations.findByPaymentId(paymentId);
    if (!reservation) return null;

    return {
      reservationId: reservation.reservationId,
      status: reservation.status,
      amountVnd: reservation.amountVnd,
      createdAtIso: reservation.createdAtIso,
    };
  }
}
