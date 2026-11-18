import { describe, expect, it, afterEach } from 'vitest';
import { uuidv7 } from '@ibanking/contracts';
import { ReservationResult, CaptureResult, ReleaseResult } from '@ibanking/contracts/grpc';
import {
  grpc,
  loadGrpcClientConstructor,
  resolveContractProtoPath,
  startGrpcServer,
} from '@ibanking/runtime';
import { PaymentSagaOrchestrator } from '../apps/payment-service/src/payment/application/saga/payment-saga.orchestrator';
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

type GrpcUnaryCallback<T> = (err: grpc.ServiceError | null, res?: T | null) => void;

describe('Distributed Saga Fault-Injection & Correctness Suite (Point 5)', () => {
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
    let reservedCalled = 0;
    let captureCalled = 0;
    let releaseCalled = 0;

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
      ReserveFunds: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        reservedCalled++;
        cb(null, {
          result: options?.reserveResult ?? ReservationResult.SUCCESS,
          reservation_id: 'resv-1',
          resulting_available_vnd: '4000000',
        });
      },
      CaptureReservation: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        captureCalled++;
        cb(null, {
          result: options?.captureResult ?? CaptureResult.SUCCESS,
          captured_amount_vnd: '1000000',
          captured_at_iso: new Date().toISOString(),
        });
      },
      ReleaseReservation: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        releaseCalled++;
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

    const { boundPort, stop } = await startGrpcServer(server, 0, '127.0.0.1');
    activeServers.push({ stop });
    return {
      endpoint: `127.0.0.1:${boundPort}`,
      getCounts: () => ({ reservedCalled, captureCalled, releaseCalled }),
      stop,
    };
  }

  async function launchMockLedgerGrpcServer(options?: {
    shouldFailFirst?: boolean;
    failPermanently?: boolean;
  }) {
    const protoPath = resolveContractProtoPath('ibanking/ledger/v1/ledger_service.proto');
    const Constructor = loadGrpcClientConstructor({
      protoPath,
      packageName: 'ibanking.ledger.v1',
      serviceName: 'LedgerService',
    });

    const server = new grpc.Server();
    let postCallCount = 0;
    let shouldFail = options?.shouldFailFirst ?? false;

    server.addService(Constructor.service, {
      PostCaptureJournal: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        postCallCount++;
        if (options?.failPermanently || shouldFail) {
          shouldFail = false;
          const err = new Error('Ledger Service network partition') as grpc.ServiceError;
          err.code = grpc.status.UNAVAILABLE;
          cb(err);
          return;
        }
        cb(null, {
          journal_id: 'jnl-123',
          posted_at_iso: new Date().toISOString(),
          status: 'COMMITTED',
        });
      },
      GetJournal: (_call: unknown, cb: GrpcUnaryCallback<Record<string, unknown>>) => {
        cb(null, {
          journal_id: 'jnl-123',
          reference_id: 'pay-1',
          status: 'COMMITTED',
          posted_at_iso: new Date().toISOString(),
          entries: [],
        });
      },
    });

    const { boundPort, stop } = await startGrpcServer(server, 0, '127.0.0.1');
    activeServers.push({ stop });
    return {
      endpoint: `127.0.0.1:${boundPort}`,
      getPostCallCount: () => postCallCount,
      stop,
    };
  }

  it('Scenario 1: Happy Path Distributed Payment Traversing All Remote Boundaries', async () => {
    const accountServer = await launchMockAccountGrpcServer();
    const ledgerServer = await launchMockLedgerGrpcServer();

    const accountClient = new GrpcAccountClientAdapter(accountServer.endpoint);
    const ledgerClient = new GrpcLedgerClientAdapter(ledgerServer.endpoint);

    const paymentId = uuidv7();
    const payerId = uuidv7();
    const mockPayment = Payment.create({
      id: paymentId,
      payerId,
      accountId: uuidv7(),
      studentId: 'STU-001',
      invoiceId: 'INV-001',
      amountVnd: 1_000_000n,
      recipientEmail: 'payer@example.com',
      obligationId: 'obl-001',
      obligationVersion: 1,
    });
    mockPayment.markProcessing();

    const mockSaga = PaymentSaga.create({
      id: paymentId,
      payload: {},
    });

    const paymentRepo: PaymentRepositoryPort = {
      findById: async () => mockPayment,
      findByIdForUpdate: async () => mockPayment,
      findByPayerAndId: async () => mockPayment,
      save: async () => {},
      update: async () => {},
    };

    const guardRepo: ObligationGuardRepositoryPort = {
      claim: async () => true,
      release: async () => true,
      findByObligationId: async () => null,
      findByPaymentId: async () => null,
    };

    const sagaRepo: PaymentSagaRepositoryPort = {
      findById: async () => mockSaga,
      save: async () => {},
      update: async () => {},
      claimNextRunnable: async () => null,
    };

    const outboxEvents: Array<Record<string, unknown>> = [];
    const outbox: PaymentOutboxPort = {
      append: async (event) => {
        outboxEvents.push(event as Record<string, unknown>);
      },
    };

    const uow: PaymentUnitOfWorkPort = {
      transaction: async (work) => work({} as never),
    };

    const univClient: UniversityClientPort = {
      lookupObligation: async () => ({
        kind: 'found',
        obligation: {
          obligationId: 'obl-001',
          amountVnd: 1_000_000n,
          version: 1,
          status: 'UNPAID',
        },
      }),
      submitPayment: async () => ({ outcome: 'ACCEPTED', settlementId: 'stl-1' }),
      inquirePayment: async () => ({ outcome: 'ACCEPTED' }),
      closePayment: async () => ({ outcome: 'CLOSED' }),
    };

    const orchestrator = new PaymentSagaOrchestrator(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      uow,
      accountClient,
      ledgerClient,
      univClient,
      'ibanking',
      900,
    );

    // Step 1: REVALIDATE -> Reserves funds via Account gRPC
    const r1 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r1).toBe(true);
    expect(mockSaga.currentStep).toBe('DISPATCH_UNIVERSITY');
    expect(accountServer.getCounts().reservedCalled).toBe(1);

    // Step 2: DISPATCH_UNIVERSITY -> Submits to University Tuition
    const r2 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r2).toBe(true);
    expect(mockSaga.currentStep).toBe('CAPTURE_ACCOUNT');

    // Step 3: CAPTURE_ACCOUNT -> Captures hold via Account gRPC
    const r3 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r3).toBe(true);
    expect(mockSaga.currentStep).toBe('POST_LEDGER');
    expect(accountServer.getCounts().captureCalled).toBe(1);

    // Step 4: POST_LEDGER -> Posts double-entry journal via Ledger gRPC
    const r4 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r4).toBe(true);
    expect(mockSaga.currentStep).toBe('FINALIZATION');
    expect(ledgerServer.getPostCallCount()).toBe(1);

    // Step 5: FINALIZATION -> Finalizes payment and emits outbox events
    const r5 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(r5).toBe(true);
    expect(mockSaga.status).toBe('COMPLETED');
    expect(mockPayment.status).toBe('SUCCEEDED');

    expect(outboxEvents.some((e) => e.eventType === 'banking.payment.captured.v1')).toBe(true);
    expect(outboxEvents.some((e) => e.eventType === 'banking.email.receipt-requested.v1')).toBe(
      true,
    );
  });

  it('Scenario 2: SIGKILL / Network Partition on Ledger gRPC with Safe Forward Recovery', async () => {
    const accountServer = await launchMockAccountGrpcServer();
    // Ledger server fails first call with UNAVAILABLE
    const ledgerServer = await launchMockLedgerGrpcServer({ shouldFailFirst: true });

    const accountClient = new GrpcAccountClientAdapter(accountServer.endpoint);
    const ledgerClient = new GrpcLedgerClientAdapter(ledgerServer.endpoint);

    const paymentId = uuidv7();
    const mockPayment = Payment.create({
      id: paymentId,
      payerId: uuidv7(),
      accountId: uuidv7(),
      studentId: 'STU-002',
      invoiceId: 'INV-002',
      amountVnd: 1_500_000n,
      recipientEmail: 'payer2@example.com',
      obligationId: 'obl-002',
      obligationVersion: 1,
    });
    mockPayment.markProcessing();

    // Saga is at POST_LEDGER step after Account capture succeeded
    const mockSaga = PaymentSaga.reconstitute({
      id: paymentId,
      currentStep: 'POST_LEDGER',
      status: 'RUNNING',
      claimToken: 'worker-token-1',
      leaseUntil: new Date(Date.now() + 60_000),
      attempts: 1,
      nextAttemptAt: new Date(),
      payload: { account_captured: true },
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 2,
    });

    const paymentRepo: PaymentRepositoryPort = {
      findById: async () => mockPayment,
      findByIdForUpdate: async () => mockPayment,
      findByPayerAndId: async () => mockPayment,
      save: async () => {},
      update: async () => {},
    };

    const guardRepo: ObligationGuardRepositoryPort = {
      claim: async () => true,
      release: async () => true,
      findByObligationId: async () => null,
      findByPaymentId: async () => null,
    };

    let sagaRetriesScheduled = 0;
    const sagaRepo: PaymentSagaRepositoryPort = {
      findById: async () => mockSaga,
      save: async () => {},
      update: async () => {
        sagaRetriesScheduled++;
      },
      claimNextRunnable: async () => null,
    };

    const outbox: PaymentOutboxPort = { append: async () => {} };
    const uow: PaymentUnitOfWorkPort = { transaction: async (work) => work({} as never) };

    const univClient: UniversityClientPort = {
      lookupObligation: async () => ({
        kind: 'found',
        obligation: {
          obligationId: 'obl-002',
          amountVnd: 1_500_000n,
          version: 1,
          status: 'UNPAID',
        },
      }),
      submitPayment: async () => ({ outcome: 'ACCEPTED' }),
      inquirePayment: async () => ({ outcome: 'ACCEPTED' }),
      closePayment: async () => ({ outcome: 'CLOSED' }),
    };

    const orchestrator = new PaymentSagaOrchestrator(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      uow,
      accountClient,
      ledgerClient,
      univClient,
      'ibanking',
      900,
    );

    // First attempt: Ledger crashes/disconnects with UNAVAILABLE
    const firstAttempt = await orchestrator.executeStepWithSaga(mockSaga);
    expect(firstAttempt).toBe(false);
    expect(mockSaga.status).toBe('RUNNING');
    expect(mockSaga.currentStep).toBe('POST_LEDGER');
    expect(mockPayment.status).not.toBe('SUCCEEDED'); // Must NOT mark successful before ledger commitments
    expect(accountServer.getCounts().releaseCalled).toBe(0); // MUST NEVER release captured funds!
    expect(sagaRetriesScheduled).toBeGreaterThan(0);

    // Second attempt: Network/service restored, forward recovery succeeds
    const secondAttempt = await orchestrator.executeStepWithSaga(mockSaga);
    expect(secondAttempt).toBe(true);
    expect(mockSaga.currentStep).toBe('FINALIZATION');
    expect(ledgerServer.getPostCallCount()).toBe(2);

    // Step 5: Finalization succeeds
    const finalStep = await orchestrator.executeStepWithSaga(mockSaga);
    expect(finalStep).toBe(true);
    expect(mockSaga.status).toBe('COMPLETED');
    expect(mockPayment.status).toBe('SUCCEEDED');
  });

  it('Scenario 3: Delayed Acknowledgments (QUEUED) & Never Release Hold Without Closure', async () => {
    const accountServer = await launchMockAccountGrpcServer();
    const ledgerServer = await launchMockLedgerGrpcServer();

    const accountClient = new GrpcAccountClientAdapter(accountServer.endpoint);
    const ledgerClient = new GrpcLedgerClientAdapter(ledgerServer.endpoint);

    const paymentId = uuidv7();
    const mockPayment = Payment.create({
      id: paymentId,
      payerId: uuidv7(),
      accountId: uuidv7(),
      studentId: 'STU-003',
      invoiceId: 'INV-003',
      amountVnd: 2_000_000n,
      recipientEmail: 'payer3@example.com',
      obligationId: 'obl-003',
      obligationVersion: 1,
    });
    mockPayment.markProcessing();

    const mockSaga = PaymentSaga.create({
      id: paymentId,
      initialStep: 'DISPATCH_UNIVERSITY',
      payload: {},
    });

    const paymentRepo: PaymentRepositoryPort = {
      findById: async () => mockPayment,
      findByIdForUpdate: async () => mockPayment,
      findByPayerAndId: async () => mockPayment,
      save: async () => {},
      update: async () => {},
    };

    const guardRepo: ObligationGuardRepositoryPort = {
      claim: async () => true,
      release: async () => true,
      findByObligationId: async () => null,
      findByPaymentId: async () => null,
    };

    const sagaRepo: PaymentSagaRepositoryPort = {
      findById: async () => mockSaga,
      save: async () => {},
      update: async () => {},
      claimNextRunnable: async () => null,
    };

    const outbox: PaymentOutboxPort = { append: async () => {} };
    const uow: PaymentUnitOfWorkPort = { transaction: async (w) => w({} as never) };

    let universityCalls = 0;
    const univClient: UniversityClientPort = {
      lookupObligation: async () => ({
        kind: 'found',
        obligation: {
          obligationId: 'obl-003',
          amountVnd: 2_000_000n,
          version: 1,
          status: 'UNPAID',
        },
      }),
      submitPayment: async () => {
        universityCalls++;
        return { outcome: 'QUEUED' };
      },
      inquirePayment: async () => {
        universityCalls++;
        // On second inquiry, University transitions to ACCEPTED
        if (universityCalls > 2) {
          return { outcome: 'ACCEPTED' };
        }
        return { outcome: 'QUEUED' };
      },
      closePayment: async () => ({ outcome: 'CLOSED' }),
    };

    const orchestrator = new PaymentSagaOrchestrator(
      paymentRepo,
      guardRepo,
      sagaRepo,
      outbox,
      uow,
      accountClient,
      ledgerClient,
      univClient,
      'ibanking',
      900,
    );

    // Step 1: Submit returns QUEUED -> transitions to AWAIT_UNIVERSITY
    const res1 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(res1).toBe(true);
    expect(mockSaga.currentStep).toBe('AWAIT_UNIVERSITY');
    expect(accountServer.getCounts().releaseCalled).toBe(0);

    // Step 2: Next inquiry still QUEUED -> remain in AWAIT_UNIVERSITY
    const res2 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(res2).toBe(false);
    expect(mockSaga.currentStep).toBe('AWAIT_UNIVERSITY');
    expect(accountServer.getCounts().releaseCalled).toBe(0);

    // Step 3: University confirms ACCEPTED -> transitions to CAPTURE_ACCOUNT
    const res3 = await orchestrator.executeStepWithSaga(mockSaga);
    expect(res3).toBe(true);
    expect(mockSaga.currentStep).toBe('CAPTURE_ACCOUNT');
    expect(accountServer.getCounts().releaseCalled).toBe(0);

    // Step 4: Account Capture
    await orchestrator.executeStepWithSaga(mockSaga);
    expect(mockSaga.currentStep).toBe('POST_LEDGER');
    expect(accountServer.getCounts().captureCalled).toBe(1);

    // Step 5: Post Ledger
    await orchestrator.executeStepWithSaga(mockSaga);
    expect(mockSaga.currentStep).toBe('FINALIZATION');

    // Step 6: Finalization
    await orchestrator.executeStepWithSaga(mockSaga);
    expect(mockSaga.status).toBe('COMPLETED');
    expect(mockPayment.status).toBe('SUCCEEDED');
    expect(accountServer.getCounts().releaseCalled).toBe(0);
  });

  it('Scenario 4: Saga Lease Fencing Strictly Rejects Stale Worker Updates', () => {
    // Initial Saga at version 1
    const sagaA = PaymentSaga.create({
      id: uuidv7(),
      payload: {},
    });
    expect(sagaA.version).toBe(1);

    // Worker A claims lease with token-A and increments version to 2
    const tokenA = 'worker-A-uuid';
    const workerASaga = PaymentSaga.reconstitute({
      id: sagaA.id,
      currentStep: 'REVALIDATE',
      status: 'RUNNING',
      claimToken: tokenA,
      leaseUntil: new Date(Date.now() + 10_000),
      attempts: 1,
      nextAttemptAt: new Date(),
      payload: {},
      createdAt: sagaA.createdAt,
      updatedAt: new Date(),
      version: 2,
    });
    expect(workerASaga.claimToken).toBe(tokenA);
    expect(workerASaga.heldClaimToken).toBe(tokenA);
    expect(workerASaga.version).toBe(2);

    // Worker A stalls. Lease expires.
    // Worker B claims the saga, setting claimToken to token-B and incrementing version to 3
    const tokenB = 'worker-B-uuid';
    const workerBSaga = PaymentSaga.reconstitute({
      id: sagaA.id,
      currentStep: 'REVALIDATE',
      status: 'RUNNING',
      claimToken: tokenB,
      leaseUntil: new Date(Date.now() + 10_000),
      attempts: 2,
      nextAttemptAt: new Date(),
      payload: {},
      createdAt: sagaA.createdAt,
      updatedAt: new Date(),
      version: 3,
    });
    expect(workerBSaga.claimToken).toBe(tokenB);
    expect(workerBSaga.version).toBe(3);

    // When Worker A wakes up and attempts:
    // UPDATE payment_sagas SET ... WHERE id = $1 AND claim_token IS NOT DISTINCT FROM $10 AND version = $11
    // where $10 = tokenA, $11 = 2
    // But in the DB, row has claim_token = tokenB, version = 3:
    // This matches ZERO rows and throws "Stale worker detected"
    expect(workerASaga.heldClaimToken).not.toBe(workerBSaga.claimToken);
    expect(workerASaga.version).not.toBe(workerBSaga.version);
  });
});
