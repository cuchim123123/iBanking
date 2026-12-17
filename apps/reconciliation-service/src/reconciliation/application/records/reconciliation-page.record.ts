export interface ReconciliationPageRecordProps {
  id: string;
  actor: string;
  inputCursor: string | null;
  nextCursor: string | null;
  matched: number;
  quarantined: number;
  recordedAt: Date;
}

/**
 * Technical audit checkpoint record tracking each scanned page of the
 * University terminal export stream (cursor high-watermark + page summary).
 * Moved out of the domain layer because it carries no business lifecycle invariants.
 */
export class ReconciliationPageRecord {
  private constructor(private readonly props: ReconciliationPageRecordProps) {}

  static create(input: {
    id: string;
    recordedAt: Date;
    actor: string;
    inputCursor: string | null;
    nextCursor: string | null;
    matched: number;
    quarantined: number;
  }): ReconciliationPageRecord {
    if (!input.actor || input.actor.trim() === '') {
      throw new Error('actor is required for ReconciliationPageRecord');
    }
    if (input.matched < 0 || input.quarantined < 0) {
      throw new Error('matched and quarantined counts cannot be negative');
    }
    return new ReconciliationPageRecord({
      id: input.id,
      actor: input.actor,
      inputCursor: input.inputCursor,
      nextCursor: input.nextCursor,
      matched: input.matched,
      quarantined: input.quarantined,
      recordedAt: new Date(input.recordedAt),
    });
  }

  static reconstitute(props: ReconciliationPageRecordProps): ReconciliationPageRecord {
    return new ReconciliationPageRecord({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get actor(): string {
    return this.props.actor;
  }

  get inputCursor(): string | null {
    return this.props.inputCursor;
  }

  get nextCursor(): string | null {
    return this.props.nextCursor;
  }

  get matched(): number {
    return this.props.matched;
  }

  get quarantined(): number {
    return this.props.quarantined;
  }

  get recordedAt(): Date {
    return new Date(this.props.recordedAt.getTime());
  }
}
