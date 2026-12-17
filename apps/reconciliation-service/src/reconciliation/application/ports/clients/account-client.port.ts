export const ACCOUNT_CLIENT_PORT = Symbol('ACCOUNT_CLIENT_PORT');

export interface ReservationObservation {
  readonly reservationId?: string;
  readonly accountId?: string;
  readonly status: 'ACTIVE' | 'CAPTURED' | 'RELEASED';
  readonly amountVnd: string;
  readonly createdAt: string;
}

export interface AccountClientPort {
  getReservation(paymentId: string): Promise<ReservationObservation | null>;
}
