export class VerifyOtpCommand {
  constructor(
    readonly data: {
      readonly payerId: string;
      readonly key: string;
      readonly paymentId: string;
      readonly otp: string;
    },
  ) {}
}
