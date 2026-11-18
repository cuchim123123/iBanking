export class AuditAccountingLagCommand {
  constructor(
    readonly paymentIds: string[],
    readonly lagThresholdSeconds: number = 60,
  ) {}
}
