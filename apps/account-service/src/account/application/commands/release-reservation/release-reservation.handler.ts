import { ReleaseResult, uuidv7 } from '@ibanking/contracts';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
  TransactionHandle,
} from '../../ports/account.ports';
import { AccountOutboxEventFactory } from '../shared/account-outbox-event.factory';

export interface ReleaseReservationCommand {
  paymentId: string;
  reason: string;
}

export interface ReleaseReservationResult {
  result: ReleaseResult;
  releasedAtIso: string;
}

export class ReleaseReservationHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly accounts: AccountReservationPort,
    private readonly operations: AccountOperationRepositoryPort,
    private readonly outbox: AccountOutboxPort,
  ) {}

  async execute(command: ReleaseReservationCommand): Promise<ReleaseReservationResult> {
    return this.uow.transaction((client) => this.executeWithinTransaction(command, client));
  }

  async executeWithinTransaction(
    command: ReleaseReservationCommand,
    client: TransactionHandle,
  ): Promise<ReleaseReservationResult> {
    const scope = await this.accounts.findByReservationIdForUpdate(command.paymentId, client);
    if (!scope) {
      return {
        result: ReleaseResult.RESERVATION_NOT_FOUND,
        releasedAtIso: '',
      };
    }

    const { account, reservation } = scope;
    const now = new Date();
    const outcome = account.releaseForPayment({
      reservation,
      reason: command.reason,
      operationId: uuidv7(),
      now,
    });

    if (outcome.kind === 'ALREADY_RELEASED') {
      return { result: ReleaseResult.ALREADY_RELEASED, releasedAtIso: outcome.releasedAtIso };
    }
    if (outcome.kind === 'ALREADY_CAPTURED') {
      return { result: ReleaseResult.ALREADY_CAPTURED, releasedAtIso: '' };
    }

    await this.accounts.update(account, client);
    await this.accounts.updateReservation(reservation, client);
    await this.operations.record(outcome.operation, client);
    await this.outbox.append(
      AccountOutboxEventFactory.fundsReleased(
        account,
        command.paymentId,
        outcome.amountVnd,
        command.reason,
        now,
      ),
      client,
    );

    return {
      result: ReleaseResult.SUCCESS,
      releasedAtIso: outcome.releasedAtIso,
    };
  }
}
