import { Money } from './value-objects/money.vo';
import { parseNonNegativeInt64 } from './customer.entity';

export type AccountOperationType = 'RESERVE' | 'CAPTURE' | 'RELEASE' | 'CREDIT' | 'DEBIT';

/**
 * Immutable financial audit record capturing every balance/reservation mutation
 * on an Account aggregate (`RESERVE` | `CAPTURE` | `RELEASE` | `CREDIT` | `DEBIT`).
 * Not an independent aggregate root; emitted by `Account` domain methods.
 */
export class AccountOperation {
  private constructor(
    private readonly _id: string,
    private readonly _accountId: string,
    private readonly _paymentId: string,
    private readonly _type: AccountOperationType,
    private readonly _amountVnd: bigint,
    private readonly _resultingPostedVnd: bigint,
    private readonly _resultingReservedVnd: bigint,
    private readonly _recordedAt: Date,
  ) {}

  static create(input: {
    id: string;
    accountId: string;
    paymentId: string;
    type: AccountOperationType;
    amountVnd: bigint | string | number;
    resultingPostedVnd: bigint | string | number;
    resultingReservedVnd: bigint | string | number;
    recordedAt?: Date;
  }): AccountOperation {
    const amount = Money.positive(input.amountVnd, 'amountVnd').toBigInt();
    return new AccountOperation(
      input.id.toLowerCase(),
      input.accountId.toLowerCase(),
      input.paymentId.toLowerCase(),
      input.type,
      amount,
      parseNonNegativeInt64(input.resultingPostedVnd, 'resultingPostedVnd'),
      parseNonNegativeInt64(input.resultingReservedVnd, 'resultingReservedVnd'),
      input.recordedAt ?? new Date(),
    );
  }

  static reconstitute(input: {
    id: string;
    accountId: string;
    paymentId: string;
    type: AccountOperationType;
    amountVnd: bigint | string | number;
    resultingPostedVnd: bigint | string | number;
    resultingReservedVnd: bigint | string | number;
    recordedAt: Date;
  }): AccountOperation {
    const amount = Money.positive(input.amountVnd, 'amountVnd').toBigInt();
    return new AccountOperation(
      input.id.toLowerCase(),
      input.accountId.toLowerCase(),
      input.paymentId.toLowerCase(),
      input.type,
      amount,
      parseNonNegativeInt64(input.resultingPostedVnd, 'resultingPostedVnd'),
      parseNonNegativeInt64(input.resultingReservedVnd, 'resultingReservedVnd'),
      input.recordedAt,
    );
  }

  get id(): string {
    return this._id;
  }

  get accountId(): string {
    return this._accountId;
  }

  get paymentId(): string {
    return this._paymentId;
  }

  get type(): AccountOperationType {
    return this._type;
  }

  get amountVnd(): bigint {
    return this._amountVnd;
  }

  get resultingPostedVnd(): bigint {
    return this._resultingPostedVnd;
  }

  get resultingReservedVnd(): bigint {
    return this._resultingReservedVnd;
  }

  get recordedAt(): Date {
    return this._recordedAt;
  }
}
