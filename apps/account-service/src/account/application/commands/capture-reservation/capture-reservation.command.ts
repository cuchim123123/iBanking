export interface CaptureReservationCommand {
  paymentId: string;
  accountId?: string;
  amountVnd: bigint | string | number;
  operationReference?: string;
}

export interface CaptureReservationResult {
  result:
    | 'SUCCESS'
    | 'ALREADY_CAPTURED'
    | 'RESERVATION_NOT_FOUND'
    | 'RESERVATION_RELEASED'
    | 'AMOUNT_MISMATCH'
    | 'INVALID_AMOUNT';
  capturedAmountVnd: bigint;
  capturedAtIso: string;
}
