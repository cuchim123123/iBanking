import { Injectable } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import {
  NON_NEGATIVE_VND_AMOUNT_REGEX,
  type GetJournalRequest,
  type GetJournalResponse,
  type PostCaptureJournalRequest,
  type PostCaptureJournalResponse,
} from '@ibanking/contracts';
import { JournalConflictError } from '../../domain/entities/journal.entity';
import { PostCaptureJournalHandler } from '../../application/commands/post-capture-journal/post-capture-journal.handler';
import { GetJournalHandler } from '../../application/queries/get-journal/get-journal.handler';

@Injectable()
export class LedgerGrpcController {
  constructor(
    private readonly postCaptureHandler: PostCaptureJournalHandler,
    private readonly getJournalHandler: GetJournalHandler,
  ) {}

  async postCaptureJournal(
    call: grpc.ServerUnaryCall<PostCaptureJournalRequest, PostCaptureJournalResponse>,
    callback: grpc.sendUnaryData<PostCaptureJournalResponse>,
  ): Promise<void> {
    try {
      const { payment_id, payer_account_id, amount_vnd } = call.request;
      if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(String(amount_vnd ?? ''))) {
        callback({
          code: grpc.status.INVALID_ARGUMENT,
          message: 'amount_vnd must be a non-negative integer string',
        });
        return;
      }

      const result = await this.postCaptureHandler.execute({
        paymentId: payment_id,
        payerAccountId: payer_account_id,
        amountVnd: BigInt(amount_vnd),
      });

      callback(null, {
        journal_id: result.journalId,
        already_posted: result.alreadyPosted,
        posted_at_iso: result.postedAtIso,
      });
    } catch (error) {
      if (error instanceof JournalConflictError) {
        callback({
          code: grpc.status.FAILED_PRECONDITION,
          message: error.message,
        });
        return;
      }
      callback({
        code: grpc.status.INTERNAL,
        message:
          error instanceof Error ? error.message : 'Internal gRPC error in postCaptureJournal',
      });
    }
  }

  async getJournal(
    call: grpc.ServerUnaryCall<GetJournalRequest, GetJournalResponse>,
    callback: grpc.sendUnaryData<GetJournalResponse>,
  ): Promise<void> {
    try {
      const { payment_id } = call.request;

      const result = await this.getJournalHandler.execute({
        paymentId: payment_id,
      });

      if (!result) {
        callback({
          code: grpc.status.NOT_FOUND,
          message: `Journal for payment ${payment_id} not found`,
        });
        return;
      }

      callback(null, {
        journal_id: result.journalId,
        payment_id: result.paymentId,
        operation: result.operation,
        posted_at_iso: result.postedAtIso,
        entries: result.entries.map((e) => ({
          account_id: e.accountId,
          signed_amount_vnd: e.signedAmountVnd,
        })),
      });
    } catch (error) {
      callback({
        code: grpc.status.INTERNAL,
        message: error instanceof Error ? error.message : 'Internal gRPC error in getJournal',
      });
    }
  }
}
