import { Inject, Injectable, Logger } from '@nestjs/common';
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
import {
  ACCOUNT_OUTBOX_PORT,
  ACCOUNT_UNIT_OF_WORK_PORT,
  CONSUMER_INBOX_PORT,
  type AccountOutboxPort,
  type AccountUnitOfWorkPort,
  type ConsumerInboxPort,
} from '../../application/ports/account.ports';
import { ReserveFundsHandler } from '../../application/commands/reserve-funds/reserve-funds.handler';
import { CaptureReservationHandler } from '../../application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../../application/commands/release-reservation/release-reservation.handler';

function formatReservationCode(result: ReservationResult): string {
  switch (result) {
    case ReservationResult.SUCCESS:
      return 'SUCCESS';
    case ReservationResult.ALREADY_RESERVED:
      return 'ALREADY_RESERVED';
    case ReservationResult.INSUFFICIENT_FUNDS:
      return 'INSUFFICIENT_FUNDS';
    case ReservationResult.ACCOUNT_NOT_FOUND:
      return 'ACCOUNT_NOT_FOUND';
    case ReservationResult.ALREADY_CAPTURED:
      return 'ALREADY_CAPTURED';
    case ReservationResult.ALREADY_RELEASED:
      return 'ALREADY_RELEASED';
    case ReservationResult.CONFLICT:
      return 'CONFLICT';
    case ReservationResult.INVALID_AMOUNT:
      return 'INVALID_AMOUNT';
    default:
      return String(result);
  }
}

function formatCaptureCode(result: CaptureResult): string {
  switch (result) {
    case CaptureResult.SUCCESS:
      return 'SUCCESS';
    case CaptureResult.ALREADY_CAPTURED:
      return 'ALREADY_CAPTURED';
    case CaptureResult.RESERVATION_NOT_FOUND:
      return 'RESERVATION_NOT_FOUND';
    case CaptureResult.RESERVATION_RELEASED:
      return 'RESERVATION_RELEASED';
    case CaptureResult.AMOUNT_MISMATCH:
      return 'AMOUNT_MISMATCH';
    case CaptureResult.INVALID_AMOUNT:
      return 'INVALID_AMOUNT';
    default:
      return String(result);
  }
}

function formatReleaseCode(result: ReleaseResult): string {
  switch (result) {
    case ReleaseResult.SUCCESS:
      return 'SUCCESS';
    case ReleaseResult.ALREADY_RELEASED:
      return 'ALREADY_RELEASED';
    case ReleaseResult.RESERVATION_NOT_FOUND:
      return 'RESERVATION_NOT_FOUND';
    case ReleaseResult.ALREADY_CAPTURED:
      return 'ALREADY_CAPTURED';
    default:
      return String(result);
  }
}

@Injectable()
export class AccountCommandConsumer {
  private readonly logger = new Logger(AccountCommandConsumer.name);

  constructor(
    @Inject(ACCOUNT_UNIT_OF_WORK_PORT)
    private readonly uow: AccountUnitOfWorkPort,
    @Inject(ACCOUNT_OUTBOX_PORT)
    private readonly outbox: AccountOutboxPort,
    @Inject(CONSUMER_INBOX_PORT)
    private readonly inbox: ConsumerInboxPort,
    private readonly reserveHandler: ReserveFundsHandler,
    private readonly captureHandler: CaptureReservationHandler,
    private readonly releaseHandler: ReleaseReservationHandler,
  ) {}

  async handleCommand(envelope: SagaCommandEnvelope): Promise<SagaReplyEnvelope> {
    this.logger.debug(
      `Handling saga command ${envelope.commandId} (${envelope.commandType}) for correlation ${envelope.correlationId}`,
    );

    const payloadHash = computeInboxPayloadHash(envelope.payload);

    return this.uow.transaction(async (tx) => {
      // 1. Transactional Inbox Deduplication with Cached-Reply Replay
      const isNew = this.inbox.findEntry
        ? await this.inbox.recordIfNew(
            'account-command-consumer',
            envelope.commandId,
            envelope.commandType,
            tx,
            payloadHash,
          )
        : await this.inbox.recordIfNew(
            'account-command-consumer',
            envelope.commandId,
            envelope.commandType,
            tx,
          );

      if (!isNew) {
        const existing = await this.inbox.findEntry?.(
          'account-command-consumer',
          envelope.commandId,
          tx,
        );
        if (existing?.payloadHash && existing.payloadHash !== payloadHash) {
          throw new InboxPayloadConflictError(
            `Conflicting payload hash for duplicate account command ${envelope.commandId}`,
          );
        }
        if (existing?.replyEnvelope) {
          const cachedReply = existing.replyEnvelope as SagaReplyEnvelope;
          this.logger.log(
            `Command ${envelope.commandId} already processed in consumer_inbox, replaying cached reply ${cachedReply.replyId}`,
          );
          await this.outbox.append(
            {
              aggregateType: 'Account',
              aggregateId: envelope.correlationId,
              eventType: cachedReply.replyType,
              topic: SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES,
              partitionKey: envelope.correlationId,
              payload: cachedReply,
            },
            tx,
          );
          return cachedReply;
        }
      }

      let replyEnvelope: SagaReplyEnvelope;

      switch (envelope.commandType) {
        case 'account.command.reserve-funds.v1': {
          const payload = envelope.payload as {
            accountId: string;
            paymentId: string;
            amountVnd: string;
            ttlSeconds?: number;
          };

          const result = await this.reserveHandler.execute(
            {
              accountId: payload.accountId,
              paymentId: payload.paymentId,
              amountVnd: payload.amountVnd,
              ttlSeconds: payload.ttlSeconds,
            },
            tx,
          );

          const isSuccess =
            result.result === ReservationResult.SUCCESS ||
            result.result === ReservationResult.ALREADY_RESERVED;
          const symbolicCode = formatReservationCode(result.result);

          replyEnvelope = {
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
          break;
        }

        case 'account.command.capture-funds.v1': {
          const payload = envelope.payload as {
            paymentId: string;
            amountVnd: string;
            operationReference?: string;
          };

          const result = await this.captureHandler.execute(
            {
              paymentId: payload.paymentId,
              amountVnd: payload.amountVnd,
              operationReference: payload.operationReference,
            },
            tx,
          );

          const isSuccess =
            result.result === CaptureResult.SUCCESS ||
            result.result === CaptureResult.ALREADY_CAPTURED;
          const symbolicCode = formatCaptureCode(result.result);

          replyEnvelope = {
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
          break;
        }

        case 'account.command.release-funds.v1': {
          const payload = envelope.payload as {
            paymentId: string;
            reason: string;
          };

          const result = await this.releaseHandler.execute(
            {
              paymentId: payload.paymentId,
              reason: payload.reason,
            },
            tx,
          );

          const isSuccess =
            result.result === ReleaseResult.SUCCESS ||
            result.result === ReleaseResult.ALREADY_RELEASED;
          const status = isSuccess
            ? 'SUCCESS'
            : result.result === ReleaseResult.RESERVATION_NOT_FOUND
              ? 'REJECTED'
              : 'FAILED';
          const symbolicCode = formatReleaseCode(result.result);

          replyEnvelope = {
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
          break;
        }

        default:
          throw new Error(`Unsupported account command type: ${envelope.commandType}`);
      }

      // 2. Cache reply in consumer_inbox and append to Outbox
      await this.inbox.saveReplyEnvelope?.(
        'account-command-consumer',
        envelope.commandId,
        replyEnvelope,
        tx,
      );

      await this.outbox.append(
        {
          aggregateType: 'Account',
          aggregateId: envelope.correlationId,
          eventType: replyEnvelope.replyType,
          topic: SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES,
          partitionKey: envelope.correlationId,
          payload: replyEnvelope,
        },
        tx,
      );

      return replyEnvelope;
    });
  }
}
