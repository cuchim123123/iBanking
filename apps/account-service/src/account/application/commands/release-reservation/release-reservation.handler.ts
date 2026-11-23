import { ReleaseResult, uuidv7 } from '@ibanking/contracts';
import { AccountOperation } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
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
    private readonly accounts: AccountRepositoryPort,
    private readonly reservations: FundReservationRepositoryPort,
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
    // 1. Canonical Lock Order: read reservation target account, lock Account FIRST, then lock FundReservation
    const initialReservation = await this.reservations.findById(command.paymentId, client);
    if (!initialReservation) {
      return {
        result: ReleaseResult.RESERVATION_NOT_FOUND,
        releasedAtIso: '',
      };
    }

    const account = await this.accounts.findByIdForUpdate(initialReservation.accountId, client);
    const reservation = await this.reservations.findByIdForUpdate(command.paymentId, client);
    if (!reservation) {
      return {
        result: ReleaseResult.RESERVATION_NOT_FOUND,
        releasedAtIso: '',
      };
    }

    // 2. Tell FundReservation aggregate to decide release transition
    const now = new Date();
    const decision = reservation.tryRelease(command.reason, now);
    if (decision.kind === 'ALREADY_RELEASED') {
      return { result: ReleaseResult.ALREADY_RELEASED, releasedAtIso: decision.releasedAtIso };
    }
    if (decision.kind === 'ALREADY_CAPTURED') {
      return { result: ReleaseResult.ALREADY_CAPTURED, releasedAtIso: '' };
    }

    if (!account) {
      throw new Error(`Account ${reservation.accountId} not found for active reservation`);
    }

    // 3. Release funds in Account Aggregate and persist state
    account.release(decision.amountVnd);
    await this.accounts.update(account, client);
    await this.reservations.update(reservation, client);

    // 4. Record immutable AccountOperation audit & append Outbox Event
    const operation = AccountOperation.create({
      id: uuidv7(),
      accountId: account.id,
      paymentId: command.paymentId,
      type: 'RELEASE',
      amountVnd: decision.amountVnd,
      resultingPostedVnd: account.postedBalanceVnd,
      resultingReservedVnd: account.reservedVnd,
      recordedAt: now,
    });
    await this.operations.record(operation, client);
    await this.outbox.append(
      AccountOutboxEventFactory.fundsReleased(
        account,
        command.paymentId,
        decision.amountVnd,
        command.reason,
        now,
      ),
      client,
    );

    return {
      result: ReleaseResult.SUCCESS,
      releasedAtIso: decision.releasedAtIso,
    };
  }
}
