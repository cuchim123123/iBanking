export class ProcessVerificationEventCommand {
  constructor(
    readonly eventId: string,
    readonly eventType: string,
    readonly paymentId: string,
    readonly payerId: string,
    readonly outcome: 'VERIFIED' | 'LOCKED' | 'LEGACY_EXPIRY',
  ) {}
}
