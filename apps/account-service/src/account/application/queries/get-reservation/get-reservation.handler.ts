import type { ReservationReadPort, ReservationReadView } from '../../ports/account.ports';

export class GetReservationHandler {
  constructor(private readonly reservations: ReservationReadPort) {}

  execute(paymentId: string): Promise<ReservationReadView | null> {
    return this.reservations.findByPaymentId(paymentId);
  }
}
