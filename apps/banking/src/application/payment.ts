import type { TuitionReadPort } from './tuition';

export type PaymentError =
  | 'INVALID_TERMS_VERSION' | 'INVOICE_NOT_FOUND' | 'WALLET_NOT_FOUND'
  | 'INVOICE_ALREADY_PAID' | 'IDEMPOTENCY_KEY_CONFLICT' | 'INSUFFICIENT_FUNDS'
  | 'RATE_LIMITED' | 'DEPENDENCY_UNAVAILABLE' | 'PAYMENT_NOT_FOUND'
  | 'PAYMENT_ALREADY_FINALIZED' | 'OTP_INVALID' | 'OTP_EXPIRED' | 'OTP_ATTEMPTS_EXCEEDED';
export type Failure = { error: PaymentError };
export type Pending = {
  paymentId: string;
  status: 'PENDING_OTP';
  amountVnd: string;
  otpExpiresAt: string;
  deliveryStatus: 'REQUESTED';
};
export type Authorization = { paymentId: string; status: 'PROCESSING' };
export type DeliveryStatus = 'REQUESTED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN';
export type Initiation = {
  payerId: string; key: string; invoiceId: string; studentId: string; termsVersion: string;
};
export type Verification = { payerId: string; key: string; paymentId: string; otp: string };

export interface PaymentCommands {
  findInitiation(input: Initiation): Promise<Pending | Failure | null>;
  issue(input: Initiation, obligation: { amountVnd: string; version: string }): Promise<
    Failure | { pending: Pending; mail?: { recipient: string; otp: string } }
  >;
  recordDelivery(paymentId: string, status: DeliveryStatus): Promise<void>;
  authorize(input: Verification): Promise<Authorization | Failure>;
}

export interface OtpMailPort {
  send(recipient: string, otp: string): Promise<DeliveryStatus>;
}

export class InitiatePaymentHandler {
  constructor(
    private readonly commands: PaymentCommands,
    private readonly tuition: TuitionReadPort,
    private readonly mail: OtpMailPort,
    private readonly termsVersion: string,
  ) {}

  async execute(input: Initiation): Promise<Pending | Failure> {
    const replay = await this.commands.findInitiation(input);
    if (replay) return replay;
    if (input.termsVersion !== this.termsVersion) return { error: 'INVALID_TERMS_VERSION' };
    const result = await this.tuition.lookup(input.studentId);
    if (result.kind === 'unavailable') return { error: 'DEPENDENCY_UNAVAILABLE' };
    if (result.kind === 'missing' || result.obligation.obligationId !== input.invoiceId) {
      return { error: 'INVOICE_NOT_FOUND' };
    }
    if (result.obligation.status === 'PAID') return { error: 'INVOICE_ALREADY_PAID' };

    const issued = await this.commands.issue(input, result.obligation);
    if ('error' in issued) return issued;
    if (issued.mail) {
      const delivery = await this.mail.send(issued.mail.recipient, issued.mail.otp);
      await this.commands.recordDelivery(issued.pending.paymentId, delivery);
    }
    return issued.pending;
  }
}

export class VerifyOtpHandler {
  constructor(private readonly commands: PaymentCommands) {}

  execute(input: Verification) {
    return this.commands.authorize(input);
  }
}
