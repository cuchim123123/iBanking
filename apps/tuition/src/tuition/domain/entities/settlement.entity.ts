import { DomainInvariantViolation } from '../errors/domain-error';

export interface SettlementProps {
  readonly id: string;
  readonly obligationId: string;
  readonly bankId: string;
  readonly paymentId: string;
  readonly acceptedAt: Date;
}

/**
 * Immutable settlement proof record issued ONLY when a ConfirmationOperation reaches ACCEPTED
 * against an eligible OPEN TuitionObligation (enforcing INV-002).
 */
export class Settlement {
  private readonly _id: string;
  private readonly _obligationId: string;
  private readonly _bankId: string;
  private readonly _paymentId: string;
  private readonly _acceptedAt: Date;

  private constructor(props: SettlementProps) {
    if (!props.id || props.id.trim().length === 0) {
      throw new DomainInvariantViolation('Settlement ID must not be empty');
    }
    if (!props.obligationId || props.obligationId.trim().length === 0) {
      throw new DomainInvariantViolation('Settlement obligationId must not be empty');
    }
    if (!props.bankId || props.bankId.trim().length === 0) {
      throw new DomainInvariantViolation('Settlement bankId must not be empty');
    }
    if (!props.paymentId || props.paymentId.trim().length === 0) {
      throw new DomainInvariantViolation('Settlement paymentId must not be empty');
    }
    if (Number.isNaN(props.acceptedAt.getTime())) {
      throw new DomainInvariantViolation('Settlement acceptedAt must be a valid timestamp');
    }
    this._id = props.id;
    this._obligationId = props.obligationId;
    this._bankId = props.bankId;
    this._paymentId = props.paymentId;
    this._acceptedAt = new Date(props.acceptedAt.getTime());
  }

  public static issue(props: SettlementProps): Settlement {
    return new Settlement(props);
  }

  public static reconstitute(props: SettlementProps): Settlement {
    return new Settlement(props);
  }

  get id(): string {
    return this._id;
  }

  get obligationId(): string {
    return this._obligationId;
  }

  get bankId(): string {
    return this._bankId;
  }

  get paymentId(): string {
    return this._paymentId;
  }

  get acceptedAt(): Date {
    return new Date(this._acceptedAt.getTime());
  }
}
