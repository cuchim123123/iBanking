import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  CaptureResult,
  ReleaseResult,
  ReservationResult,
  SAGA_COMMAND_TOPICS,
  uuidv7,
  type SagaCommandEnvelope,
  type SagaReplyEnvelope,
} from '@ibanking/contracts';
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

    return this.uow.transaction(async (tx) => {
      // 1. Transactional Inbox Deduplication via dedicated port
      const isNew = await this.inbox.recordIfNew(
        'account-command-consumer',
        envelope.commandId,
        envelope.commandType,
        tx,
      );

      if (!isNew) {
        this.logger.log(
          `Command ${envelope.commandId} already processed in consumer_inbox, replaying current state`,
        );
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

          replyEnvelope = {
            replyId: uuidv7(),
            commandId: envelope.commandId,
            correlationId: envelope.correlationId,
            sagaId: envelope.sagaId,
            sagaStep: 'RESERVE',
            replyType: 'account.reply.reserve-funds.v1',
            status: isSuccess ? 'SUCCESS' : 'FAILED',
            code: String(result.result),
            timestamp: new Date().toISOString(),
            payload: {
              result: String(result.result),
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

          replyEnvelope = {
            replyId: uuidv7(),
            commandId: envelope.commandId,
            correlationId: envelope.correlationId,
            sagaId: envelope.sagaId,
            sagaStep: 'CAPTURE',
            replyType: 'account.reply.capture-funds.v1',
            status: isSuccess ? 'SUCCESS' : 'FAILED',
            code: String(result.result),
            timestamp: new Date().toISOString(),
            payload: {
              result: String(result.result),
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
            result.result === ReleaseResult.ALREADY_RELEASED ||
            result.result === ReleaseResult.RESERVATION_NOT_FOUND;

          replyEnvelope = {
            replyId: uuidv7(),
            commandId: envelope.commandId,
            correlationId: envelope.correlationId,
            sagaId: envelope.sagaId,
            sagaStep: 'RELEASE',
            replyType: 'account.reply.release-funds.v1',
            status: isSuccess ? 'SUCCESS' : 'FAILED',
            code: String(result.result),
            timestamp: new Date().toISOString(),
            payload: {
              result: String(result.result),
              releasedAtIso: result.releasedAtIso,
            },
          };
          break;
        }

        default:
          throw new Error(`Unsupported account command type: ${envelope.commandType}`);
      }

      // 2. Append reply to Outbox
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
