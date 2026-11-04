import type { PaymentCommands, Verification } from '../ports/payment.ports';

export class VerifyOtpHandler {
  constructor(private readonly commands: PaymentCommands) {}

  execute(input: Verification) {
    return this.commands.authorize(input);
  }
}
