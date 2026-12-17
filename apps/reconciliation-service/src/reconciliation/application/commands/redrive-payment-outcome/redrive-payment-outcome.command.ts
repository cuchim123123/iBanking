export class RedrivePaymentOutcomeCommand {
  constructor(
    readonly requestId: string,
    readonly paymentId: string,
    readonly actor: string,
    readonly reason: string,
  ) {}
}
