import { CaptureResult, uuidv7 } from '@ibanking/contracts';
import { AccountOperation, Money } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
  TransactionHandle,
} from '../../ports/account.ports';
import { AccountOutboxEventFactory } from '../shared/account-outbox-event.factory';

export interface CaptureReservationCommand {
  paymentId: string;
  amountVnd: bigint | string | number;
  operationReference?: string;
}

export interface CaptureReservationResult {
  result: CaptureResult;
  capturedAmountVnd: bigint;
  capturedAtIso: string;
}

export class CaptureReservationHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly accounts: AccountRepositoryPort,
    private readonly reservations: FundReservationRepositoryPort,
    private readonly operations: AccountOperationRepositoryPort,
    private readonly outbox: AccountOutboxPort,
  ) {}

  async execute(command: CaptureReservationCommand): Promise<CaptureReservationResult> {
    return this.uow.transaction((client) => this.executeWithinTransaction(command, client));
  }

  async executeWithinTransaction(
    command: CaptureReservationCommand,
    client: TransactionHandle,
  ): Promise<CaptureReservationResult> {
    const requestedAmount = Money.from(command.amountVnd, 'amountVnd');
    if (requestedAmount.isZero()) {
      return {
        result: CaptureResult.INVALID_AMOUNT,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    // 1. Canonical Lock Order: read reservation target account, lock Account FIRST, then lock FundReservation
    const initialReservation = await this.reservations.findById(command.paymentId, client);
    if (!initialReservation) {
      return {
        result: CaptureResult.RESERVATION_NOT_FOUND,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    const account = await this.accounts.findByIdForUpdate(initialReservation.accountId, client);
    const reservation = await this.reservations.findByIdForUpdate(command.paymentId, client);
    if (!reservation) {
      return {
        result: CaptureResult.RESERVATION_NOT_FOUND,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    // 2. Tell FundReservation aggregate to decide capture transition
    const now = new Date();
    const decision = reservation.tryCapture(requestedAmount, now);
    if (decision.kind === 'AMOUNT_MISMATCH') {
      return { result: CaptureResult.AMOUNT_MISMATCH, capturedAmountVnd: 0n, capturedAtIso: '' };
    }
    if (decision.kind === 'ALREADY_CAPTURED') {
      return {
        result: CaptureResult.ALREADY_CAPTURED,
        capturedAmountVnd: decision.capturedAmountVnd,
        capturedAtIso: decision.capturedAtIso,
      };
    }
    if (decision.kind === 'RESERVATION_RELEASED') {
      return {
        result: CaptureResult.RESERVATION_RELEASED,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    if (!account) {
      throw new Error(`Account ${reservation.accountId} not found for active reservation`);
    }

    // 3. Capture funds from Account Aggregate and persist state
    account.capture(decision.capturedAmountVnd);
    await this.accounts.update(account, client);
    await this.reservations.update(reservation, client);

    // 4. Record immutable AccountOperation audit & append Outbox Event
    const operation = AccountOperation.create({
      id: uuidv7(),
      accountId: account.id,
      paymentId: command.paymentId,
      type: 'CAPTURE',
      amountVnd: decision.capturedAmountVnd,
      resultingPostedVnd: account.postedBalanceVnd,
      resultingReservedVnd: account.reservedVnd,
      recordedAt: now,
    });
    await this.operations.record(operation, client);
    await this.outbox.append(
      AccountOutboxEventFactory.fundsCaptured(
        account,
        command.paymentId,
        decision.capturedAmountVnd,
        now,
      ),
      client,
    );

    return {
      result: CaptureResult.SUCCESS,
      capturedAmountVnd: decision.capturedAmountVnd,
      capturedAtIso: decision.capturedAtIso,
    };
  }
}
