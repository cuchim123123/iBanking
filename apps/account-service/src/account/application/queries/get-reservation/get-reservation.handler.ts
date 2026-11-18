import type { FundReservationRepositoryPort } from '../../ports/account.ports';

export interface GetReservationResult {
  reservationId: string;
  status: 'ACTIVE' | 'CAPTURED' | 'RELEASED' | '';
  amountVnd: bigint;
  createdAtIso: string;
}

export class GetReservationHandler {
  constructor(private readonly reservations: FundReservationRepositoryPort) {}

  async execute(paymentId: string): Promise<GetReservationResult | null> {
    const reservation = await this.reservations.findById(paymentId);
    if (!reservation) return null;

    return {
      reservationId: reservation.id,
      status: reservation.status,
      amountVnd: reservation.amountVnd,
      createdAtIso: reservation.createdAt.toISOString(),
    };
  }
}
