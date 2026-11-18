import { Injectable } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  GetJournalRequest,
  GetJournalResponse,
  PostCaptureJournalRequest,
  PostCaptureJournalResponse,
} from '@ibanking/contracts';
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
