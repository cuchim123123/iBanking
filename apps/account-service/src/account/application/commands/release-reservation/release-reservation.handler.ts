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

  async execute(
    command: ReleaseReservationCommand,
    tx?: TransactionHandle,
  ): Promise<ReleaseReservationResult> {
    const work = async (client: TransactionHandle) => {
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

      // 2. Idempotency Checks
      if (reservation.status === 'RELEASED') {
        return {
          result: ReleaseResult.ALREADY_RELEASED,
          releasedAtIso: reservation.resolvedAt?.toISOString() ?? new Date().toISOString(),
        };
      }

      if (reservation.status === 'CAPTURED') {
        return {
          result: ReleaseResult.ALREADY_CAPTURED,
          releasedAtIso: '',
        };
      }

      if (!account) {
        throw new Error(`Account ${reservation.accountId} not found for active reservation`);
      }

      // 3. Release funds in Account Aggregate (decreasing reserved balance)
      account.release(reservation.amountVnd);
      await this.accounts.update(account, client);

      // 4. Update Reservation Aggregate
      const now = new Date();
      reservation.release(command.reason, now);
      await this.reservations.update(reservation, client);

      // 5. Record immutable AccountOperation audit
      const operation = AccountOperation.create({
        id: uuidv7(),
        accountId: account.id,
        paymentId: command.paymentId,
        type: 'RELEASE',
        amountVnd: reservation.amountVnd,
        resultingPostedVnd: account.postedBalanceVnd,
        resultingReservedVnd: account.reservedVnd,
        recordedAt: now,
      });
      await this.operations.record(operation, client);

      // 6. Append Outbox Event
      await this.outbox.append(
        {
          aggregateType: 'Account',
          aggregateId: account.id,
          eventType: 'banking.account.funds-released.v1',
          topic: 'banking.account.events.v1',
          partitionKey: account.customerId,
          payload: {
            accountId: account.id,
            customerId: account.customerId,
            paymentId: command.paymentId,
            amountVnd: reservation.amountVnd.toString(),
            reason: command.reason,
            resultingAvailableVnd: account.availableBalanceVnd.toString(),
            releasedAt: now.toISOString(),
          },
        },
        client,
      );

      return {
        result: ReleaseResult.SUCCESS,
        releasedAtIso: now.toISOString(),
      };
    };

    if (tx) {
      return work(tx);
    }
    return this.uow.transaction(work);
  }
}
