import { randomUUID as journalId } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import type {
  GetJournalRequest,
  GetJournalResponse,
  PostCaptureJournalRequest,
  PostCaptureJournalResponse,
} from '@ibanking/contracts';
import { PostCaptureJournalHandler } from '../../application/commands/post-capture-journal/post-capture-journal.handler';
import { GetJournalHandler } from '../../application/queries/get-journal/get-journal.handler';
import { Journal } from '../../domain/entities/journal.entity';
import type { JournalRepositoryPort } from '../../application/ports/journal.repository.port';
import type { LedgerAccountRepositoryPort } from '../../application/ports/ledger-account.repository.port';
import type { LedgerUnitOfWorkPort } from '../../application/ports/ledger-unit-of-work.port';
import { LedgerGrpcController } from './ledger-grpc.controller';

describe('LedgerGrpcController', () => {
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const payerAccountId = '22222222-2222-4222-8222-222222222222';
  const clearingAccountId = '00000000-0000-4000-8000-000000000001';

  it('coordinates double-entry capture posting via gRPC signature', async () => {
    let savedJournal: Journal | null = null;
    const mockJournals: JournalRepositoryPort = {
      findByPaymentId: vi.fn().mockResolvedValue(null),
      save: vi.fn(async (j) => {
        savedJournal = j;
        return true;
      }),
    };

    const mockAccounts: LedgerAccountRepositoryPort = {
      findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId),
    };

    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(async (fn) =>
        fn({
          journals: mockJournals,
          accounts: mockAccounts,
          inbox: { claim: vi.fn(), saveAndPublish: vi.fn(), publish: vi.fn() },
        }),
      ),
    };

    const postCaptureHandler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
    const getJournalHandler = new GetJournalHandler({
      findByPaymentId: vi.fn().mockResolvedValue(null),
    });
    const controller = new LedgerGrpcController(postCaptureHandler, getJournalHandler);

    const call = {
      request: {
        payment_id: paymentId,
        payer_account_id: payerAccountId,
        amount_vnd: '1200000',
      },
    } as unknown as grpc.ServerUnaryCall<PostCaptureJournalRequest, PostCaptureJournalResponse>;

    const response = await new Promise<PostCaptureJournalResponse>((resolve, reject) => {
      controller.postCaptureJournal(call, (err, res) => {
        if (err) reject(err);
        else if (res) resolve(res);
        else reject(new Error('No response returned'));
      });
    });

    expect(response.journal_id).toBeDefined();
    expect(response.already_posted).toBe(false);
    expect(savedJournal).not.toBeNull();
  });

  it('coordinates getJournal query and returns NOT_FOUND when missing', async () => {
    const mockUow: LedgerUnitOfWorkPort = {
      executeInTransaction: vi.fn(),
    };

    const postCaptureHandler = new PostCaptureJournalHandler(mockUow, journalId, () => new Date());
    const getJournalHandler = new GetJournalHandler({
      findByPaymentId: vi.fn().mockResolvedValue(null),
    });
    const controller = new LedgerGrpcController(postCaptureHandler, getJournalHandler);

    const call = {
      request: {
        payment_id: 'unknown-payment',
      },
    } as unknown as grpc.ServerUnaryCall<GetJournalRequest, GetJournalResponse>;

    const error = await new Promise<grpc.ServiceError>((resolve, reject) => {
      controller.getJournal(call, (err, res) => {
        if (err) resolve(err as grpc.ServiceError);
        else reject(new Error(`Expected error, got ${JSON.stringify(res)}`));
      });
    });

    expect(error.code).toBe(grpc.status.NOT_FOUND);
  });
});
