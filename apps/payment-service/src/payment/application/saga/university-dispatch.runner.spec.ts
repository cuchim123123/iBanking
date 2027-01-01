import { claimForTest, workerFixture } from '../../../../../../tests/support/saga-worker-fixture';
import { encodeSagaCommand } from '../../infrastructure/messaging/encode-saga-command';
import { describe, expect, it, vi } from 'vitest';
import { Payment, PaymentSaga } from '../../domain';
import type { UniversityEvidence } from '../../domain/university-evidence';
import { ApplyUniversityOutcomeHandler } from '../commands/apply-university-outcome/apply-university-outcome.handler';
import { ApplyUniversityOutcomeCommand } from '../commands/apply-university-outcome/apply-university-outcome.command';
import type { UniversityGatewayPort } from '../ports/university-gateway.port';
import { SagaCommandDispatcher } from './saga-command.dispatcher';
import { UniversityDispatchRunner } from './university-dispatch.runner';

function fixture(
  options: {
    due?: boolean;
    fingerprint?: string;
    step?: 'DISPATCH_UNIVERSITY' | 'AWAIT_UNIVERSITY';
  } = {},
) {
  const id = '01933df5-0000-7000-8000-000000000001';
  const cutoff = new Date(Date.now() + (options.due ? -60_000 : 60_000));
  const payment = Payment.create({
    createdAt: new Date(),
    id,
    payerId: id,
    accountId: id,
    obligationId: id,
    obligationVersion: '1',
    amountVnd: 100n,
    termsVersion: '1',
    recipientEmail: 'fixture@example.test',
  });
  payment.markProcessing();
  payment.placeHold(
    cutoff,
    {
      obligationId: id,
      expectedVersion: '1',
      amountVnd: '100',
      currency: 'VND',
      acceptUntil: cutoff.toISOString(),
    },
    options.fingerprint ?? 'a'.repeat(64),
  );
  const saga = PaymentSaga.create({
    now: new Date(),
    id,
    payload: {},
    initialStep: options.step ?? 'DISPATCH_UNIVERSITY',
  });
  const payments = {
    findById: vi.fn(async () => payment),
    findByIdForUpdate: vi.fn(async () => payment),
    save: vi.fn(),
    update: vi.fn(),
  };
  const sagas = {
    findById: vi.fn(async () => saga),
    findByIdForUpdate: vi.fn(async () => saga),
    save: vi.fn(),
    update: vi.fn(),
    claimNextRunnable: vi.fn(),
  };
  const gateway = {
    submitPayment: vi.fn<UniversityGatewayPort['submitPayment']>(),
    inquirePayment: vi.fn<UniversityGatewayPort['inquirePayment']>(),
    closePayment: vi.fn<UniversityGatewayPort['closePayment']>(),
  };
  const port = { append: vi.fn() };
  const inbox = { record: vi.fn() };
  inbox.record.mockResolvedValue('NEW');
  const dispatcher = new SagaCommandDispatcher(port, encodeSagaCommand);
  const uow = { transaction: async <T>(work: (tx: unknown) => Promise<T>) => work({}) };
  const apply = new ApplyUniversityOutcomeHandler(
    payments,
    workerFixture(sagas),
    uow,
    inbox,
    dispatcher,
    port,
    'test-bank',
  );
  const runner = new UniversityDispatchRunner(
    payments,
    workerFixture(sagas),
    uow,
    gateway,
    apply,
    20,
  );
  const accepted = {
    bankId: 'test-bank',
    paymentId: id,
    requestFingerprint: 'a'.repeat(64),
    outcome: 'ACCEPTED',
    settlementId: id,
    recordedAt: new Date(+cutoff - 1).toISOString(),
  } as const satisfies UniversityEvidence;
  const callback = (evidence: UniversityEvidence = accepted) =>
    apply.execute(
      new ApplyUniversityOutcomeCommand(id, evidence, { kind: 'CALLBACK', eventId: id }),
    );
  const events = () => port.append.mock.calls.map(([event]) => event.eventType);
  return { payment, saga, runner, gateway, accepted, callback, events, inbox, cutoff };
}

describe('Receiving University evidence', () => {
  it('retains the hold on submit timeout and captures once when a delayed callback arrives', async () => {
    const f = fixture();
    f.gateway.submitPayment.mockRejectedValueOnce(new Error('timeout'));
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(false);
    expect(f.saga.currentStep).toBe('AWAIT_UNIVERSITY');
    expect(f.events()).toEqual([]);
    expect(await f.callback()).toBe('APPLIED');
    f.inbox.record.mockResolvedValue('REPLAY');
    expect(await f.callback()).toBe('REPLAY');
    expect(f.payment.status).toBe('PROCESSING');
    expect(f.events()).toEqual([
      'banking.payment.university-confirmed.v1',
      'account.command.capture-funds.v1',
    ]);
  });

  it.each(['bankId', 'paymentId', 'requestFingerprint'] as const)(
    'rejects a mismatched %s before inbox or fund movement',
    async (field) => {
      const f = fixture();
      expect(await f.callback({ ...f.accepted, [field]: 'wrong' })).toBe('CONFLICT');
      expect(f.inbox.record).not.toHaveBeenCalled();
      expect(f.events()).toEqual([]);
    },
  );

  it('rejects a missing dispatch fingerprint', async () => {
    const f = fixture({ fingerprint: '' });
    expect(await f.callback()).toBe('CONFLICT');
    expect(f.events()).toEqual([]);
  });

  it('rejects acceptance stamped at the cutoff', async () => {
    const f = fixture();
    expect(await f.callback({ ...f.accepted, recordedAt: f.cutoff.toISOString() })).toBe(
      'CONFLICT',
    );
    expect(f.events()).toEqual([]);
  });

  it('rejects a conflicting callback after HTTP acceptance', async () => {
    const f = fixture();
    f.gateway.submitPayment.mockResolvedValueOnce(f.accepted);
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(true);
    expect(await f.callback({ ...f.accepted, outcome: 'REJECTED', code: 'ALREADY_PAID' })).toBe(
      'CONFLICT',
    );
    expect(f.events()).toEqual([
      'banking.payment.university-confirmed.v1',
      'account.command.capture-funds.v1',
    ]);
  });

  it('releases only after definitive closure at the cutoff', async () => {
    const f = fixture({ due: true, step: 'AWAIT_UNIVERSITY' });
    f.gateway.inquirePayment.mockResolvedValue(null);
    f.gateway.closePayment.mockResolvedValueOnce({ outcome: 'UNRESOLVED' }).mockResolvedValueOnce({
      bankId: f.accepted.bankId,
      paymentId: f.payment.id,
      requestFingerprint: f.accepted.requestFingerprint,
      outcome: 'CLOSED',
      code: 'ACCEPTANCE_WINDOW_ELAPSED',
      recordedAt: f.cutoff.toISOString(),
    });
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(false);
    expect(f.events()).toEqual([]);
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(true);
    expect(f.events()).toEqual(['account.command.release-funds.v1']);
    expect(f.saga.status).toBe('COMPENSATING');
  });

  it('recovers acceptance via inquiry following an unresolved submit', async () => {
    const f = fixture();
    f.gateway.submitPayment.mockResolvedValue({ outcome: 'UNRESOLVED' });
    f.gateway.inquirePayment.mockResolvedValueOnce(f.accepted);
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(false);
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(true);
    expect(f.events()).not.toContain('account.command.release-funds.v1');
    expect(f.events()).toContain('account.command.capture-funds.v1');
  });

  it('replays the original submission when inquiry has no row before the cutoff', async () => {
    const f = fixture({ step: 'AWAIT_UNIVERSITY' });
    f.gateway.inquirePayment.mockResolvedValueOnce(null);
    f.gateway.submitPayment.mockResolvedValueOnce({ outcome: 'QUEUED' });
    expect(await f.runner.dispatchSaga(claimForTest(f.saga))).toBe(false);
    expect(f.gateway.submitPayment).toHaveBeenCalledWith(f.payment.universityRequest());
    expect(f.events()).toEqual([]);
  });
});
