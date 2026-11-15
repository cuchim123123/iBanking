export class InitiatePaymentCommand {
  constructor(
    readonly data: {
      readonly payerId: string;
      readonly key: string;
      readonly invoiceId: string;
      readonly studentId: string;
      readonly termsVersion: string;
    },
  ) {}
}
