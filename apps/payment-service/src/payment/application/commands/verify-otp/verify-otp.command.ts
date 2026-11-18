import type { Failure } from '../initiate-payment/initiate-payment.command';

export class VerifyOtpCommand {
  constructor(
    public readonly data: {
      payerId: string;
      key: string;
      paymentId: string;
      otp: string;
    },
  ) {}
}

export interface ProcessingResult {
  paymentId: string;
  status: string;
}

export type AuthorizationResult = ProcessingResult | Failure;
