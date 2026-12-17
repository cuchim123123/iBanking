export interface ReserveFundsCommand {
  accountId: string;
  paymentId: string;
  amountVnd: bigint | string | number;
  ttlSeconds?: number;
}

export interface ReserveFundsResult {
  result:
    | 'SUCCESS'
    | 'INSUFFICIENT_FUNDS'
    | 'ACCOUNT_NOT_FOUND'
    | 'ALREADY_RESERVED'
    | 'ALREADY_CAPTURED'
    | 'ALREADY_RELEASED'
    | 'CONFLICT'
    | 'INVALID_AMOUNT';
  reservationId: string;
  resultingAvailableVnd: bigint;
}
