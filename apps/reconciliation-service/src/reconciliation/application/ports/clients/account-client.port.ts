import type { GetReservationResponse, ReleaseResult } from '@ibanking/contracts/grpc';

export const ACCOUNT_CLIENT_PORT = Symbol('ACCOUNT_CLIENT_PORT');

export interface AccountClientPort {
  getReservation(paymentId: string): Promise<GetReservationResponse | null>;
  releaseReservation(paymentId: string, reason: string): Promise<ReleaseResult>;
}
