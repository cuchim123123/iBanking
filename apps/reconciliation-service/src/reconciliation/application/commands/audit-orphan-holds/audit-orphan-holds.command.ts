export class AuditOrphanHoldsCommand {
  constructor(
    readonly paymentIds: readonly string[],
    readonly thresholdMinutes: number = 20,
  ) {}
}
