import { uuidv7 } from '@ibanking/contracts';

export interface ReconciliationPageProps {
  id: string;
  actor: string;
  inputCursor: string | null;
  nextCursor: string | null;
  matched: number;
  quarantined: number;
  recordedAt: Date;
}

export class ReconciliationPage {
  private constructor(private readonly props: ReconciliationPageProps) {}

  static create(input: {
    actor: string;
    inputCursor: string | null;
    nextCursor: string | null;
    matched: number;
    quarantined: number;
  }): ReconciliationPage {
    if (!input.actor || input.actor.trim() === '') {
      throw new Error('actor is required for ReconciliationPage');
    }
    if (input.matched < 0 || input.quarantined < 0) {
      throw new Error('matched and quarantined counts cannot be negative');
    }
    return new ReconciliationPage({
      id: uuidv7(),
      actor: input.actor,
      inputCursor: input.inputCursor,
      nextCursor: input.nextCursor,
      matched: input.matched,
      quarantined: input.quarantined,
      recordedAt: new Date(),
    });
  }

  static reconstitute(props: ReconciliationPageProps): ReconciliationPage {
    return new ReconciliationPage({ ...props });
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
