export class ReissueOtpCommand {
  constructor(
    public readonly data: {
      payerId: string;
      key: string;
      paymentId: string;
    },
  ) {}
}
