import { describe, expect, it, afterEach } from 'vitest';
import { uuidv7 } from '@ibanking/contracts';
import { ReservationResult, CaptureResult, ReleaseResult } from '@ibanking/contracts/grpc';
import {
  grpc,
  loadGrpcClientConstructor,
  resolveContractProtoPath,
  startGrpcServer,
} from '@ibanking/runtime';
import { grpcSagaFixture } from './support/grpc-saga-fixture';
import { PaymentSaga } from '../apps/payment-service/src/payment/domain/payment-saga.entity';
import { Payment } from '../apps/payment-service/src/payment/domain/payment.entity';
import { GrpcAccountClientAdapter } from '../apps/payment-service/src/payment/infrastructure/clients/grpc-account-client.adapter';
import { GrpcLedgerClientAdapter } from '../apps/payment-service/src/payment/infrastructure/clients/grpc-ledger-client.adapter';
import type {
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  UniversityClientPort,
} from '../apps/payment-service/src/payment/application/ports/payment.ports';

import {
  acceptedUniversityEvidence,
  fixtureJournalId,
  participantOwnerFixture,
  prepareUniversityHold,
} from './support/university-evidence-fixture';

type GrpcUnaryCallback<T> = (err: grpc.ServiceError | null, res?: T | null) => void;

describe('Genuine Distributed Microservices gRPC Integration Tests', () => {
  const activeServers: Array<{ stop: () => Promise<void> }> = [];

  afterEach(async () => {
    for (const s of activeServers) {
      await s.stop();
    }
    activeServers.length = 0;
  });

  async function launchMockAccountGrpcServer(options?: {
    reserveResult?: ReservationResult;
    captureResult?: CaptureResult;
    releaseResult?: ReleaseResult;
  }) {
    const protoPath = resolveContractProtoPath('ibanking/account/v1/account_service.proto');
    const Constructor = loadGrpcClientConstructor({
      protoPath,
      packageName: 'ibanking.account.v1',
      serviceName: 'AccountService',
    });

    const server = new grpc.Server();
    let reservedCalled = false;
    let captureCalled = false;
    let releaseCalled = false;

    server.addService(Constructor.service, {
      GetWallet: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        cb(null, {
          account_id: 'acc-1',
          customer_id: 'cust-1',
          account_number: 'VND-001',
          posted_balance_vnd: '5000000',
          reserved_vnd: '0',
          available_balance_vnd: '5000000',
          customer_email: 'test@example.com',
          customer_full_name: 'Test Customer',
        });
      },
      ReserveFunds: (
        call: { request: { payment_id: string } },
        cb: GrpcUnaryCallback<Record<string, unknown>>,
      ) => {
        reservedCalled = true;
        cb(null, {
          result: options?.reserveResult ?? ReservationResult.SUCCESS,
          reservation_id: call.request.payment_id,
          resulting_available_vnd: '4000000',
        });
      },
      CaptureReservation: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        captureCalled = true;
        cb(null, {
          result: options?.captureResult ?? CaptureResult.SUCCESS,
          captured_amount_vnd: '1000000',
          captured_at_iso: new Date().toISOString(),
        });
      },
      ReleaseReservation: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        releaseCalled = true;
        cb(null, {
          result: options?.releaseResult ?? ReleaseResult.SUCCESS,
          released_at_iso: new Date().toISOString(),
        });
      },
      GetReservation: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        cb(null, {
          reservation_id: 'resv-1',
          account_id: 'acc-1',
          payment_id: 'pay-1',
          amount_vnd: '1000000',
          status: 'ACTIVE',
          expires_at_iso: new Date().toISOString(),
        });
      },
    });

    const instance = await startGrpcServer(server, 0, '127.0.0.1');
    activeServers.push(instance);
    return {
      address: `127.0.0.1:${instance.boundPort}`,
      wasReserveCalled: () => reservedCalled,
      wasCaptureCalled: () => captureCalled,
      wasReleaseCalled: () => releaseCalled,
    };
  }

  async function launchMockLedgerGrpcServer(options?: { shouldFail?: boolean }) {
    const protoPath = resolveContractProtoPath('ibanking/ledger/v1/ledger_service.proto');
    const Constructor = loadGrpcClientConstructor({
      protoPath,
      packageName: 'ibanking.ledger.v1',
      serviceName: 'LedgerService',
    });

    const server = new grpc.Server();
    let postJournalCalled = false;

    server.addService(Constructor.service, {
      PostCaptureJournal: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        postJournalCalled = true;
        if (options?.shouldFail) {
          const err = new Error('Ledger DB connection timeout') as grpc.ServiceError;
          err.code = grpc.status.UNAVAILABLE;
          return cb(err);
        }
        cb(null, {
          journal_id: fixtureJournalId,
          already_posted: false,
          posted_at_iso: new Date().toISOString(),
        });
      },
      GetJournal: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        cb(null, {
          journal_id: fixtureJournalId,
          payment_id: 'pay-1',
          posted_at_iso: new Date().toISOString(),
          entries: [],
        });
      },
    });

    const instance = await startGrpcServer(server, 0, '127.0.0.1');
    activeServers.push(instance);
    return {
      address: `127.0.0.1:${instance.boundPort}`,
      wasPostJournalCalled: () => postJournalCalled,
    };
  }

  it('reserves funds and resumes a bound accepted payment across real gRPC sockets', async () => {
    // 1. Launch real gRPC servers for Account and Ledger services
    const accountServer = await launchMockAccountGrpcServer();
    const ledgerServer = await launchMockLedgerGrpcServer();

    // 2. Connect Payment Service via real gRPC client adapters
    const accountClient = new GrpcAccountClientAdapter(accountServer.address);
    const ledgerClient = new GrpcLedgerClientAdapter(ledgerServer.address);

    const paymentId = uuidv7();
    const payerId = uuidv7();
    const obligationId = uuidv7();

    const mockPayment = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId,
      accountId: 'acc-1',
      obligationId,
      obligationVersion: '1',
      studentId: 'SV01',
      amountVnd: 1_000_000n,
      termsVersion: '2026.1',
      recipientEmail: 'payer@example.com',
    });
    mockPayment.markProcessing();

    const mockSaga = PaymentSaga.create({
      now: new Date(),
      id: paymentId,
      payload: {
        invoiceId: obligationId,
        studentId: 'SV01',
        amountVnd: '1000000',
      },
      initialStep: 'REVALIDATE',
    });
    mockSaga.acquireLease('worker-1', 30000, new Date());

    const paymentRepo: PaymentRepositoryPort = {
      findById: async () => mockPayment,
      findByIdForUpdate: async () => mockPayment,
      save: async () => {},
      update: async () => {},
      countRecentByPayer: async () => 0,
    };

    const guardRepo: ObligationGuardRepositoryPort = {
      claim: async () => true,
      release: async () => true,
      findByObligationId: async () => null,
      findByPaymentId: async () => null,
    };

    const sagaRepo: PaymentSagaRepositoryPort = {
      findById: async () => mockSaga,
      findByIdForUpdate: async () => mockSaga,
      save: async () => {},
      update: async () => {},
      claimNextRunnable: async () => null,
    };

    const outbox: PaymentOutboxPort = {
      append: async () => {},
    };

    const mockUow: PaymentUnitOfWorkPort = {
      transaction: async <T>(fn: (client: unknown) => Promise<T>): Promise<T> => fn({} as never),
      read: async () => [],
    };

    const universityClient: UniversityClientPort = {
      lookupObligation: async () => ({
        kind: 'found',
        obligation: {
          obligationId,
          studentId: 'SV01',
          amountVnd: 1_000_000n,
          version: '1',
          status: 'OPEN',
        },
      }),
    };

    const orchestrator = grpcSagaFixture(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      mockUow,
      accountClient,
      ledgerClient,
      universityClient,
      'VCB_DIGITAL',

      participantOwnerFixture(mockPayment),
    );

    // Step 1: REVALIDATE -> Calls Account ReserveFunds over real gRPC
    const r1 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r1).toBe(true);
    expect(accountServer.wasReserveCalled()).toBe(true);
    expect(mockSaga.currentStep).toBe('DISPATCH_UNIVERSITY');

    // Continue a historical participant step after matching University evidence is durable.
    const evidence = acceptedUniversityEvidence(mockPayment, 'VCB_DIGITAL');
    expect(mockPayment.recordUniversityEvidence(evidence, 'VCB_DIGITAL', true)).toBe('APPLIED');
    mockSaga.transitionTo('CAPTURE_ACCOUNT', undefined, new Date());

    // Step 3: CAPTURE_ACCOUNT -> Calls Account CaptureReservation over real gRPC
    const r3 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r3).toBe(true);
    expect(accountServer.wasCaptureCalled()).toBe(true);
    expect(mockSaga.currentStep).toBe('AWAITING_LEDGER_REPLY');

    // Step 4: POST_LEDGER -> Calls Ledger PostCaptureJournal over real gRPC
    const r4 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r4).toBe(true);
    expect(ledgerServer.wasPostJournalCalled()).toBe(true);
    expect(mockSaga.currentStep).toBe('FINALIZATION');

    // Ledger reply finalizes the payment atomically.
    expect(mockSaga.status).toBe('COMPLETED');
    expect(mockPayment.status).toBe('SUCCEEDED');
  });

  it('proves forward recovery when Ledger gRPC server fails after University acceptance', async () => {
    const accountServer = await launchMockAccountGrpcServer();
    // Ledger server is down / failing RPC
    const ledgerServer = await launchMockLedgerGrpcServer({ shouldFail: true });

    const accountClient = new GrpcAccountClientAdapter(accountServer.address);
    const ledgerClient = new GrpcLedgerClientAdapter(ledgerServer.address);

    const paymentId = uuidv7();
    const mockPayment = Payment.create({
      createdAt: new Date(),
      id: paymentId,
      payerId: uuidv7(),
      accountId: 'acc-1',
      obligationId: uuidv7(),
      obligationVersion: '1',
      studentId: 'SV01',
      amountVnd: 1_000_000n,
      termsVersion: '2026.1',
      recipientEmail: 'payer@example.com',
    });

    prepareUniversityHold(mockPayment, 'VCB_DIGITAL');
    const evidence = acceptedUniversityEvidence(mockPayment, 'VCB_DIGITAL');
    expect(mockPayment.recordUniversityEvidence(evidence, 'VCB_DIGITAL', true)).toBe('APPLIED');

    const mockSaga = PaymentSaga.create({
      now: new Date(),
      id: paymentId,
      payload: {},
      initialStep: 'POST_LEDGER', // Already accepted and captured!
    });
    mockSaga.acquireLease('worker-1', 30000, new Date());

    const paymentRepo: PaymentRepositoryPort = {
      findById: async () => mockPayment,
      findByIdForUpdate: async () => mockPayment,
      save: async () => {},
      update: async () => {},
      countRecentByPayer: async () => 0,
    };
    const guardRepo: ObligationGuardRepositoryPort = {
      claim: async () => true,
      release: async () => true,
      findByObligationId: async () => null,
      findByPaymentId: async () => null,
    };
    const sagaRepo: PaymentSagaRepositoryPort = {
      findById: async () => mockSaga,
      findByIdForUpdate: async () => mockSaga,
      save: async () => {},
      update: async () => {},
      claimNextRunnable: async () => null,
    };
    const outbox: PaymentOutboxPort = { append: async () => {} };
    const mockUow: PaymentUnitOfWorkPort = {
      transaction: async <T>(fn: (client: unknown) => Promise<T>): Promise<T> => fn({} as never),
      read: async () => [],
    };
    const universityClient: UniversityClientPort = {
      lookupObligation: async () => ({ kind: 'missing' }),
    };

    const orchestrator = grpcSagaFixture(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      mockUow,
      accountClient,
      ledgerClient,
      universityClient,
      'VCB_DIGITAL',

      participantOwnerFixture(mockPayment),
    );

    // Attempt POST_LEDGER with failing Ledger service
    const res = await orchestrator.executeStepWithSaga(mockSaga);
    // Must return false (retrying) and MUST NOT mark compensating or release funds!
    expect(res).toBe(false);
    expect(mockSaga.status).toBe('RUNNING');
    expect(mockSaga.currentStep).toBe('AWAITING_LEDGER_REPLY');
    expect(accountServer.wasReleaseCalled()).toBe(false);
  });
});
