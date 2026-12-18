import { DomainInvariantViolation } from '../errors/domain-error';
import { StudentId } from '../value-objects/student-id.vo';
import { TuitionFee } from '../value-objects/tuition-fee.vo';

export type ObligationStatus = 'OPEN' | 'PAID';

export interface TuitionObligationProps {
  readonly id: string;
  readonly studentId: string | StudentId;
  readonly amount: TuitionFee | string;
  readonly version: string;
  readonly status: ObligationStatus;
}

function bumpObligationVersion(current: string): string {
  if (/^[0-9]+$/.test(current)) {
    return (BigInt(current) + 1n).toString();
  }
  const prefixed = /^v([0-9]+)$/i.exec(current);
  if (prefixed) {
    return `v${(BigInt(prefixed[1]) + 1n).toString()}`;
  }
  return `${current}-rev`;
}

/**
 * Rich Domain Aggregate Root for a University Tuition Obligation.
 * Enforces INV-002: At most one successful settlement per canonical tuition debt.
 */
export class TuitionObligation {
  private readonly _id: string;
  private readonly _studentId: StudentId;
  private _amount: TuitionFee;
  private _version: string;
  private _status: ObligationStatus;

  private constructor(
    id: string,
    studentId: StudentId,
    amount: TuitionFee,
    version: string,
    status: ObligationStatus,
  ) {
    if (!id || id.trim().length === 0) {
      throw new DomainInvariantViolation('Obligation ID must not be empty');
    }
    if (!version || version.trim().length === 0) {
      throw new DomainInvariantViolation('Obligation version must not be empty');
    }
    this._id = id;
    this._studentId = studentId;
    this._amount = amount;
    this._version = version;
    this._status = status;
  }

  public static reconstitute(props: TuitionObligationProps): TuitionObligation {
    const studentId =
      props.studentId instanceof StudentId ? props.studentId : StudentId.from(props.studentId);

    const amount =
      props.amount instanceof TuitionFee ? props.amount : TuitionFee.from(props.amount);

    return new TuitionObligation(props.id, studentId, amount, props.version, props.status);
  }

  public static create(props: {
    id: string;
    studentId: string | StudentId;
    amount: TuitionFee | string;
    version: string;
    status?: ObligationStatus;
  }): TuitionObligation {
    return TuitionObligation.reconstitute({
      id: props.id,
      studentId: props.studentId,
      amount: props.amount,
      version: props.version,
      status: props.status ?? 'OPEN',
    });
  }

  get id(): string {
    return this._id;
  }

  get studentId(): StudentId {
    return this._studentId;
  }

  get amount(): TuitionFee {
    return this._amount;
  }

  get amountVnd(): string {
    return this._amount.toString();
  }

  get version(): string {
    return this._version;
  }

  get status(): ObligationStatus {
    return this._status;
  }

  public isPayable(): boolean {
    return this._status === 'OPEN';
  }

  public isPayableAtVersion(version: string): boolean {
    return this.isPayable() && this._version === version;
  }

  public matches(expectedVersion: string, expectedAmount: TuitionFee | string): boolean {
    const amount =
      expectedAmount instanceof TuitionFee ? expectedAmount : TuitionFee.from(expectedAmount);

    return this._version === expectedVersion && this._amount.equals(amount);
  }

  /**
   * Transitions obligation status from OPEN to PAID.
   * Enforces INV-002: At most one successful settlement per canonical tuition debt.
   */
  public markPaid(): void {
    if (this._status === 'PAID') {
      throw new DomainInvariantViolation(
        `Obligation ${this._id} has already been settled (INV-002 violation).`,
      );
    }
    this._status = 'PAID';
  }

  /**
   * Revises the open tuition fee and bumps version so any in-flight stale authorization rejects cleanly.
   * Rejects edits once settled (INV-002).
   */
  public reviseFee(nextAmount: TuitionFee | string): boolean {
    if (this._status === 'PAID') {
      throw new DomainInvariantViolation(
        `Obligation ${this._id} is already PAID and cannot be modified (INV-002 protection).`,
      );
    }
    const fee = nextAmount instanceof TuitionFee ? nextAmount : TuitionFee.from(nextAmount);
    if (this._amount.equals(fee)) {
      return false;
    }
    this._amount = fee;
    this._version = bumpObligationVersion(this._version);
    return true;
  }
}
