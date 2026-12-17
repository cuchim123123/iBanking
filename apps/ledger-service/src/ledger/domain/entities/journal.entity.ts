export class JournalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalConflictError';
    Object.setPrototypeOf(this, JournalConflictError.prototype);
  }
}

export interface JournalEntryProps {
  readonly accountId: string;
  readonly signedAmountVnd: bigint;
  readonly occurredAt: Date;
}

export class JournalEntry {
  private readonly props: JournalEntryProps;

  constructor(props: JournalEntryProps) {
    this.props = { ...props, occurredAt: new Date(props.occurredAt) };
    if (props.signedAmountVnd === 0n) {
      throw new Error('Journal entry signedAmountVnd cannot be zero');
    }
    if (!props.accountId || props.accountId.trim().length === 0) {
      throw new Error('Journal entry accountId is required');
    }
  }

  get accountId(): string {
    return this.props.accountId;
  }

  get signedAmountVnd(): bigint {
    return this.props.signedAmountVnd;
  }

  get occurredAt(): Date {
    return new Date(this.props.occurredAt);
  }
}

export interface JournalProps {
  readonly id: string;
  readonly paymentId: string;
  readonly operation: 'CAPTURE' | 'ADJUSTMENT';
  readonly postedAt: Date;
  readonly entries: ReadonlyArray<JournalEntry>;
}

export class Journal {
  private readonly props: JournalProps;

  private constructor(props: JournalProps) {
    this.props = { ...props, postedAt: new Date(props.postedAt), entries: [...props.entries] };
  }

  static createCapture(input: {
    id: string;
    paymentId: string;
    payerAccountId: string;
    clearingAccountId: string;
    amountVnd: bigint;
    now?: Date;
  }): Journal {
    if (input.amountVnd <= 0n) {
      throw new Error('Capture amount must be strictly positive');
    }
    if (!input.paymentId || input.paymentId.trim().length === 0) {
      throw new Error('PaymentId is required for Journal');
    }
    if (input.payerAccountId === input.clearingAccountId) {
      throw new Error('Payer account and clearing account cannot be the same');
    }

    const postedAt = input.now ?? new Date();

    const debitEntry = new JournalEntry({
      accountId: input.payerAccountId,
      signedAmountVnd: -input.amountVnd,
      occurredAt: postedAt,
    });

    const creditEntry = new JournalEntry({
      accountId: input.clearingAccountId,
      signedAmountVnd: input.amountVnd,
      occurredAt: postedAt,
    });

    const journal = new Journal({
      id: input.id,
      paymentId: input.paymentId,
      operation: 'CAPTURE',
      postedAt,
      entries: [debitEntry, creditEntry],
    });

    if (!journal.isBalanced()) {
      throw new Error('INV-003 Violation: Journal must be perfectly balanced');
    }

    return journal;
  }

  static reconstitute(props: JournalProps): Journal {
    const journal = new Journal(props);
    if (!journal.isBalanced()) {
      throw new Error('INV-003 Violation: Reconstituted journal is not balanced');
    }
    return journal;
  }

  get id(): string {
    return this.props.id;
  }

  get paymentId(): string {
    return this.props.paymentId;
  }

  get operation(): 'CAPTURE' | 'ADJUSTMENT' {
    return this.props.operation;
  }

  get postedAt(): Date {
    return new Date(this.props.postedAt);
  }

  get entries(): ReadonlyArray<JournalEntry> {
    return [...this.props.entries];
  }

  isBalanced(): boolean {
    if (this.props.entries.length < 2) {
      return false;
    }
    const sum = this.props.entries.reduce((acc, entry) => acc + entry.signedAmountVnd, 0n);
    return sum === 0n;
  }

  assertMatchesCapture(expected: {
    paymentId: string;
    payerAccountId: string;
    clearingAccountId?: string;
    amountVnd: bigint;
  }): void {
    if (
      this.props.paymentId !== expected.paymentId ||
      this.props.entries.length !== 2 ||
      expected.amountVnd <= 0n
    ) {
      throw new JournalConflictError(
        'Journal payment identity or capture leg count does not match',
      );
    }
    if (this.props.operation !== 'CAPTURE') {
      throw new JournalConflictError(
        `Journal conflict for payment ${expected.paymentId}: existing operation is ${this.props.operation}, expected CAPTURE`,
      );
    }

    const debitEntry = this.props.entries.find((e) => e.accountId === expected.payerAccountId);
    if (!debitEntry || debitEntry.signedAmountVnd !== -expected.amountVnd) {
      throw new JournalConflictError(
        `Journal conflict for payment ${expected.paymentId}: existing debit leg does not match payerAccountId=${expected.payerAccountId} amount=${expected.amountVnd.toString()}`,
      );
    }

    if (expected.clearingAccountId) {
      const creditEntry = this.props.entries.find(
        (e) => e.accountId === expected.clearingAccountId,
      );
      if (!creditEntry || creditEntry.signedAmountVnd !== expected.amountVnd) {
        throw new JournalConflictError(
          `Journal conflict for payment ${expected.paymentId}: existing credit leg does not match clearingAccountId=${expected.clearingAccountId} amount=${expected.amountVnd.toString()}`,
        );
      }
    }
  }
}
