export interface ReleaseReservationCommand {
  paymentId: string;
  accountId?: string;
  amountVnd?: string;
  reason: string;
}

export interface ReleaseReservationResult {
  result: 'SUCCESS' | 'ALREADY_RELEASED' | 'ALREADY_CAPTURED' | 'RESERVATION_NOT_FOUND';
  releasedAtIso: string;
}
