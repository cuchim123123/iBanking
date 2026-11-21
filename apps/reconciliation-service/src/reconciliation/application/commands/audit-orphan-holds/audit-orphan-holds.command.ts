export class AuditOrphanHoldsCommand {
  constructor(
    readonly paymentIds: string[],
    readonly thresholdMinutes: number = 20,
    readonly autoRelease: boolean = false,
  ) {}
}
