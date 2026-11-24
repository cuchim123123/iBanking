import { CaptureResult, uuidv7 } from '@ibanking/contracts';
import { Money } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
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
    private readonly accounts: AccountReservationPort,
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

    const scope = await this.accounts.findByReservationIdForUpdate(command.paymentId, client);
    if (!scope) {
      return {
        result: CaptureResult.RESERVATION_NOT_FOUND,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    const { account, reservation } = scope;
    const now = new Date();
    const outcome = account.captureForPayment({
      reservation,
      requestedAmount,
      operationId: uuidv7(),
      now,
    });

    if (outcome.kind === 'AMOUNT_MISMATCH') {
      return { result: CaptureResult.AMOUNT_MISMATCH, capturedAmountVnd: 0n, capturedAtIso: '' };
    }
    if (outcome.kind === 'ALREADY_CAPTURED') {
      return {
        result: CaptureResult.ALREADY_CAPTURED,
        capturedAmountVnd: outcome.capturedAmountVnd,
        capturedAtIso: outcome.capturedAtIso,
      };
    }
    if (outcome.kind === 'RESERVATION_RELEASED') {
      return {
        result: CaptureResult.RESERVATION_RELEASED,
        capturedAmountVnd: 0n,
        capturedAtIso: '',
      };
    }

    await this.accounts.update(account, client);
    await this.accounts.updateReservation(reservation, client);
    await this.operations.record(outcome.operation, client);
    await this.outbox.append(
      AccountOutboxEventFactory.fundsCaptured(
        account,
        command.paymentId,
        outcome.capturedAmountVnd,
        now,
      ),
      client,
    );

    return {
      result: CaptureResult.SUCCESS,
      capturedAmountVnd: outcome.capturedAmountVnd,
      capturedAtIso: outcome.capturedAtIso,
    };
  }
}
