import {
  CaptureResult,
  formatUtcMicrosecondIso,
  ReleaseResult,
  ReservationResult,
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
import { computeInboxPayloadHash, InboxPayloadConflictError } from '@ibanking/runtime';
import type {
  AccountOutboxPort,
  AccountUnitOfWorkPort,
  ConsumerInboxPort,
  TransactionHandle,
} from '../../ports/account.ports';
import type { ReserveFundsHandler } from '../reserve-funds/reserve-funds.handler';
import type { CaptureReservationHandler } from '../capture-reservation/capture-reservation.handler';
import type { ReleaseReservationHandler } from '../release-reservation/release-reservation.handler';

const ACCOUNT_CONSUMER_NAME = 'account-command-consumer';

const RESERVATION_CODE_LABELS: Partial<Record<ReservationResult, string>> = {
  [ReservationResult.SUCCESS]: 'SUCCESS',
  [ReservationResult.ALREADY_RESERVED]: 'ALREADY_RESERVED',
  [ReservationResult.INSUFFICIENT_FUNDS]: 'INSUFFICIENT_FUNDS',
  [ReservationResult.ACCOUNT_NOT_FOUND]: 'ACCOUNT_NOT_FOUND',
  [ReservationResult.ALREADY_CAPTURED]: 'ALREADY_CAPTURED',
  [ReservationResult.ALREADY_RELEASED]: 'ALREADY_RELEASED',
  [ReservationResult.CONFLICT]: 'CONFLICT',
  [ReservationResult.INVALID_AMOUNT]: 'INVALID_AMOUNT',
};

const CAPTURE_CODE_LABELS: Partial<Record<CaptureResult, string>> = {
  [CaptureResult.SUCCESS]: 'SUCCESS',
  [CaptureResult.ALREADY_CAPTURED]: 'ALREADY_CAPTURED',
  [CaptureResult.RESERVATION_NOT_FOUND]: 'RESERVATION_NOT_FOUND',
  [CaptureResult.RESERVATION_RELEASED]: 'RESERVATION_RELEASED',
  [CaptureResult.AMOUNT_MISMATCH]: 'AMOUNT_MISMATCH',
  [CaptureResult.INVALID_AMOUNT]: 'INVALID_AMOUNT',
};

const RELEASE_CODE_LABELS: Partial<Record<ReleaseResult, string>> = {
  [ReleaseResult.SUCCESS]: 'SUCCESS',
  [ReleaseResult.ALREADY_RELEASED]: 'ALREADY_RELEASED',
  [ReleaseResult.RESERVATION_NOT_FOUND]: 'RESERVATION_NOT_FOUND',
  [ReleaseResult.ALREADY_CAPTURED]: 'ALREADY_CAPTURED',
};

type AccountCommandExecutor = (
  envelope: SagaCommandEnvelope,
  tx: TransactionHandle,
) => Promise<SagaReplyEnvelope>;

/**
 * Application coordinator for inbound Account Saga commands.
 * Owns transactional inbox deduplication, payload hash conflict detection,
 * cached-reply outbox replay, command-handler registry dispatch, and outbox reply persistence.
 */
export class ProcessAccountSagaCommandHandler {
  private readonly commandRegistry: ReadonlyMap<string, AccountCommandExecutor>;

  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly outbox: AccountOutboxPort,
    private readonly inbox: ConsumerInboxPort,
    private readonly reserveHandler: ReserveFundsHandler,
    private readonly captureHandler: CaptureReservationHandler,
    private readonly releaseHandler: ReleaseReservationHandler,
  ) {
    this.commandRegistry = new Map<string, AccountCommandExecutor>([
      ['account.command.reserve-funds.v1', (env, tx) => this.executeReserve(env, tx)],
      ['account.command.capture-funds.v1', (env, tx) => this.executeCapture(env, tx)],
      ['account.command.release-funds.v1', (env, tx) => this.executeRelease(env, tx)],
    ]);
  }

  async execute(envelope: SagaCommandEnvelope): Promise<SagaReplyEnvelope> {
    const payloadHash = computeInboxPayloadHash(envelope.payload);

    return this.uow.transaction(async (tx) => {
      const cachedReply = await this.checkInboxOrReplay(envelope, payloadHash, tx);
      if (cachedReply) {
        return cachedReply;
      }

      const executor = this.commandRegistry.get(envelope.commandType);
      if (!executor) {
        throw new Error(`Unsupported account command type: ${envelope.commandType}`);
      }

      const replyEnvelope = await executor(envelope, tx);

      await this.inbox.saveReplyEnvelope?.(
        ACCOUNT_CONSUMER_NAME,
        envelope.commandId,
        replyEnvelope,
        tx,
      );
      await this.appendReplyOutbox(envelope.correlationId, replyEnvelope, tx);

      return replyEnvelope;
    });
  }

  private async checkInboxOrReplay(
    envelope: SagaCommandEnvelope,
    payloadHash: string,
    tx: TransactionHandle,
  ): Promise<SagaReplyEnvelope | null> {
    const isNew = this.inbox.findEntry
      ? await this.inbox.recordIfNew(
          ACCOUNT_CONSUMER_NAME,
          envelope.commandId,
          envelope.commandType,
          tx,
          payloadHash,
        )
      : await this.inbox.recordIfNew(
          ACCOUNT_CONSUMER_NAME,
          envelope.commandId,
          envelope.commandType,
          tx,
        );

    if (isNew) {
      return null;
    }

    const existing = await this.inbox.findEntry?.(ACCOUNT_CONSUMER_NAME, envelope.commandId, tx);
    if (existing?.payloadHash && existing.payloadHash !== payloadHash) {
      throw new InboxPayloadConflictError(
        `Conflicting payload hash for duplicate account command ${envelope.commandId}`,
      );
    }
    if (existing?.replyEnvelope) {
      const cachedReply = existing.replyEnvelope as SagaReplyEnvelope;
      await this.appendReplyOutbox(envelope.correlationId, cachedReply, tx);
      return cachedReply;
    }
    return null;
  }

  private async appendReplyOutbox(
    correlationId: string,
    replyEnvelope: SagaReplyEnvelope,
    tx: TransactionHandle,
  ): Promise<void> {
    await this.outbox.append(
      {
        aggregateType: 'Account',
        aggregateId: correlationId,
        eventType: replyEnvelope.replyType,
        topic: SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES,
        partitionKey: correlationId,
        payload: replyEnvelope,
      },
      tx,
    );
  }

  private async executeReserve(
    envelope: SagaCommandEnvelope,
    tx: TransactionHandle,
  ): Promise<SagaReplyEnvelope> {
    const payload = envelope.payload as {
      accountId: string;
      paymentId: string;
      amountVnd: string;
      ttlSeconds?: number;
    };

    const cmd = {
      accountId: payload.accountId,
      paymentId: payload.paymentId,
      amountVnd: payload.amountVnd,
      ttlSeconds: payload.ttlSeconds,
    };
    const result =
      typeof this.reserveHandler.executeWithinTransaction === 'function'
        ? await this.reserveHandler.executeWithinTransaction(cmd, tx)
        : await (
            this.reserveHandler as {
              execute(
                c: typeof cmd,
                t?: TransactionHandle,
              ): ReturnType<ReserveFundsHandler['execute']>;
            }
          ).execute(cmd, tx);

    const isSuccess =
      result.result === ReservationResult.SUCCESS ||
      result.result === ReservationResult.ALREADY_RESERVED;
    const symbolicCode = RESERVATION_CODE_LABELS[result.result] ?? String(result.result);

    return {
      replyId: uuidv7(),
      commandId: envelope.commandId,
      correlationId: envelope.correlationId,
      sagaId: envelope.sagaId,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: isSuccess ? 'SUCCESS' : 'FAILED',
      code: symbolicCode,
      timestamp: formatUtcMicrosecondIso(new Date()),
      payload: {
        result: symbolicCode,
        reservationId: result.reservationId,
        resultingAvailableVnd: result.resultingAvailableVnd.toString(),
      },
    };
  }

  private async executeCapture(
    envelope: SagaCommandEnvelope,
    tx: TransactionHandle,
  ): Promise<SagaReplyEnvelope> {
    const payload = envelope.payload as {
      paymentId: string;
      amountVnd: string;
      operationReference?: string;
    };

    const cmd = {
      paymentId: payload.paymentId,
      amountVnd: payload.amountVnd,
      operationReference: payload.operationReference,
    };
    const result =
      typeof this.captureHandler.executeWithinTransaction === 'function'
        ? await this.captureHandler.executeWithinTransaction(cmd, tx)
        : await (
            this.captureHandler as {
              execute(
                c: typeof cmd,
                t?: TransactionHandle,
              ): ReturnType<CaptureReservationHandler['execute']>;
            }
          ).execute(cmd, tx);

    const isSuccess =
      result.result === CaptureResult.SUCCESS || result.result === CaptureResult.ALREADY_CAPTURED;
    const symbolicCode = CAPTURE_CODE_LABELS[result.result] ?? String(result.result);

    return {
      replyId: uuidv7(),
      commandId: envelope.commandId,
      correlationId: envelope.correlationId,
      sagaId: envelope.sagaId,
      sagaStep: 'CAPTURE',
      replyType: 'account.reply.capture-funds.v1',
      status: isSuccess ? 'SUCCESS' : 'FAILED',
      code: symbolicCode,
      timestamp: formatUtcMicrosecondIso(new Date()),
      payload: {
        result: symbolicCode,
        capturedAmountVnd: result.capturedAmountVnd.toString(),
        capturedAtIso: result.capturedAtIso,
      },
    };
  }

  private async executeRelease(
    envelope: SagaCommandEnvelope,
    tx: TransactionHandle,
  ): Promise<SagaReplyEnvelope> {
    const payload = envelope.payload as {
      paymentId: string;
      reason: string;
    };

    const cmd = {
      paymentId: payload.paymentId,
      reason: payload.reason,
    };
    const result =
      typeof this.releaseHandler.executeWithinTransaction === 'function'
        ? await this.releaseHandler.executeWithinTransaction(cmd, tx)
        : await (
            this.releaseHandler as {
              execute(
                c: typeof cmd,
                t?: TransactionHandle,
              ): ReturnType<ReleaseReservationHandler['execute']>;
            }
          ).execute(cmd, tx);

    const isSuccess =
      result.result === ReleaseResult.SUCCESS || result.result === ReleaseResult.ALREADY_RELEASED;
    const status = isSuccess
      ? 'SUCCESS'
      : result.result === ReleaseResult.RESERVATION_NOT_FOUND
        ? 'REJECTED'
        : 'FAILED';
    const symbolicCode = RELEASE_CODE_LABELS[result.result] ?? String(result.result);

    return {
      replyId: uuidv7(),
      commandId: envelope.commandId,
      correlationId: envelope.correlationId,
      sagaId: envelope.sagaId,
      sagaStep: 'RELEASE',
      replyType: 'account.reply.release-funds.v1',
      status,
      code: symbolicCode,
      timestamp: formatUtcMicrosecondIso(new Date()),
      payload: {
        result: symbolicCode,
        releasedAtIso: result.releasedAtIso,
      },
    };
  }
}
