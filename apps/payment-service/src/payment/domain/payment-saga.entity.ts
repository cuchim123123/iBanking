import { DomainInvariantViolation } from './payment.entity';

export type SagaStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'COMPENSATING';

export type SagaStepName =
  | 'REVALIDATE'
  | 'AWAITING_RESERVE_REPLY'
  | 'DISPATCH_UNIVERSITY'
  | 'AWAIT_UNIVERSITY'
  | 'CAPTURE_ACCOUNT'
  | 'AWAITING_CAPTURE_REPLY'
  | 'POST_LEDGER'
  | 'AWAITING_LEDGER_REPLY'
  | 'FINALIZATION'
  | 'AWAITING_RELEASE_REPLY'
  | 'COMPENSATE_RELEASE';

export interface SagaStepRecord {
  stepName: SagaStepName;
  status: 'PENDING' | 'EXECUTED' | 'COMPENSATED' | 'FAILED';
  result?: unknown;
  executedAt: Date;
}

const ALLOWED_STEP_TRANSITIONS: Record<SagaStepName, readonly SagaStepName[]> = {
  REVALIDATE: ['AWAITING_RESERVE_REPLY', 'DISPATCH_UNIVERSITY', 'COMPENSATE_RELEASE'],
  AWAITING_RESERVE_REPLY: ['DISPATCH_UNIVERSITY', 'COMPENSATE_RELEASE'],
  DISPATCH_UNIVERSITY: [
    'AWAIT_UNIVERSITY',
    'CAPTURE_ACCOUNT',
    'AWAITING_CAPTURE_REPLY',
    'COMPENSATE_RELEASE',
  ],
  AWAIT_UNIVERSITY: [
    'AWAIT_UNIVERSITY',
    'CAPTURE_ACCOUNT',
    'AWAITING_CAPTURE_REPLY',
    'COMPENSATE_RELEASE',
  ],
  CAPTURE_ACCOUNT: ['AWAITING_CAPTURE_REPLY', 'POST_LEDGER', 'AWAITING_LEDGER_REPLY'],
  AWAITING_CAPTURE_REPLY: ['POST_LEDGER', 'AWAITING_LEDGER_REPLY', 'AWAITING_CAPTURE_REPLY'],
  POST_LEDGER: ['AWAITING_LEDGER_REPLY', 'FINALIZATION'],
  AWAITING_LEDGER_REPLY: ['FINALIZATION', 'AWAITING_LEDGER_REPLY'],
  FINALIZATION: [],
  COMPENSATE_RELEASE: ['AWAITING_RELEASE_REPLY'],
  AWAITING_RELEASE_REPLY: ['AWAITING_RELEASE_REPLY'],
};

export class PaymentSaga {
  private readonly _heldClaimToken: string | null = null;

  private constructor(
    private readonly _id: string,
    private _currentStep: SagaStepName,
    private _status: SagaStatus,
    private _claimToken: string | null,
    private _leaseUntil: Date | null,
    private _attempts: number,
    private _nextAttemptAt: Date,
    private _payload: Record<string, unknown>,
    private readonly _createdAt: Date,
    private _updatedAt: Date,
    private _version: number = 1,
    private _stepHistory: SagaStepRecord[] = [],
  ) {
    this._heldClaimToken = _claimToken;
  }

  static create(input: {
    id: string;
    payload: Record<string, unknown>;
    initialStep?: SagaStepName;
    now?: Date;
  }): PaymentSaga {
    const now = input.now ?? new Date();
    return new PaymentSaga(
      input.id.toLowerCase(),
      input.initialStep ?? 'REVALIDATE',
      'RUNNING',
      null,
      null,
      0,
      now,
      input.payload,
      now,
      now,
      1,
      [],
    );
  }

  static reconstitute(input: {
    id: string;
    currentStep: SagaStepName;
    status: SagaStatus;
    claimToken: string | null;
    leaseUntil: Date | null;
    attempts: number;
    nextAttemptAt: Date;
    payload: Record<string, unknown>;
    createdAt: Date;
    updatedAt: Date;
    version?: number;
    stepHistory?: SagaStepRecord[];
  }): PaymentSaga {
    return new PaymentSaga(
      input.id.toLowerCase(),
      input.currentStep,
      input.status,
      input.claimToken,
      input.leaseUntil,
      input.attempts,
      input.nextAttemptAt,
      input.payload,
      input.createdAt,
      input.updatedAt,
      input.version ?? 1,
      input.stepHistory ?? [],
    );
  }

  get id(): string {
    return this._id;
  }

  get currentStep(): SagaStepName {
    return this._currentStep;
  }

  get status(): SagaStatus {
    return this._status;
  }

  get claimToken(): string | null {
    return this._claimToken;
  }

  get heldClaimToken(): string | null {
    return this._heldClaimToken ?? this._claimToken;
  }

  get version(): number {
    return this._version;
  }

  get leaseUntil(): Date | null {
    return this._leaseUntil;
  }

  get attempts(): number {
    return this._attempts;
  }

  get nextAttemptAt(): Date {
    return this._nextAttemptAt;
  }

  get payload(): Record<string, unknown> {
    return this._payload;
  }

  get lastCommandId(): string | null {
    return (this._payload.lastCommandId as string) ?? null;
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  get stepHistory(): ReadonlyArray<SagaStepRecord> {
    return this._stepHistory;
  }

  recordDispatchedCommand(commandId: string, now: Date = new Date()): void {
    this._payload = {
      ...this._payload,
      lastCommandId: commandId,
      lastDispatchedAt: now.toISOString(),
    };
    this._updatedAt = now;
  }

  acquireLease(claimToken: string, leaseDurationMs: number, now: Date = new Date()): void {
    if (this._leaseUntil && this._leaseUntil.getTime() > now.getTime()) {
      throw new DomainInvariantViolation('Cannot acquire active lease owned by another worker');
    }
    this._claimToken = claimToken;
    this._leaseUntil = new Date(now.getTime() + leaseDurationMs);
    this._attempts += 1;
    this._updatedAt = now;
  }

  releaseLease(now: Date = new Date()): void {
    this._claimToken = null;
    this._leaseUntil = null;
    this._updatedAt = now;
  }

  transitionTo(nextStep: SagaStepName, stepResult?: unknown, now: Date = new Date()): void {
    if (this._status === 'COMPLETED' || this._status === 'FAILED') {
      throw new DomainInvariantViolation(`Cannot transition terminal saga (${this._status})`);
    }

    const allowed = ALLOWED_STEP_TRANSITIONS[this._currentStep];
    if (!allowed || !allowed.includes(nextStep)) {
      throw new DomainInvariantViolation(
        `Illegal saga step transition from ${this._currentStep} to ${nextStep}`,
      );
    }

    this._stepHistory.push({
      stepName: this._currentStep,
      status: 'EXECUTED',
      result: stepResult,
      executedAt: now,
    });
    this._currentStep = nextStep;
    this._updatedAt = now;
    this._nextAttemptAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
    const restPayload = { ...this._payload };
    delete restPayload.lastCommandId;
    this._payload = {
      ...restPayload,
      ...(stepResult ? { [this._currentStep.toLowerCase()]: stepResult } : {}),
    };
  }

  markCompensating(reason: string, now: Date = new Date()): void {
    // If we already reached CAPTURE_ACCOUNT, AWAITING_CAPTURE_REPLY, POST_LEDGER, AWAITING_LEDGER_REPLY, or FINALIZATION
    // due to University acceptance, compensation is forbidden (Forward Recovery strictly required!)
    if (
      this._currentStep === 'CAPTURE_ACCOUNT' ||
      this._currentStep === 'AWAITING_CAPTURE_REPLY' ||
      this._currentStep === 'POST_LEDGER' ||
      this._currentStep === 'AWAITING_LEDGER_REPLY' ||
      this._currentStep === 'FINALIZATION'
    ) {
      throw new DomainInvariantViolation(
        'Cannot compensate saga after tuition debt is accepted by University; forward recovery required',
      );
    }
    this._stepHistory.push({
      stepName: this._currentStep,
      status: 'FAILED',
      result: { reason },
      executedAt: now,
    });
    this._status = 'COMPENSATING';
    this._currentStep = 'COMPENSATE_RELEASE';
    this._payload = { ...this._payload, reason };
    this._updatedAt = now;
    this._nextAttemptAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  complete(now: Date = new Date()): void {
    this._stepHistory.push({
      stepName: this._currentStep,
      status: 'EXECUTED',
      executedAt: now,
    });
    this._status = 'COMPLETED';
    this._updatedAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  fail(reason: string, now: Date = new Date()): void {
    this._stepHistory.push({
      stepName: this._currentStep,
      status: 'FAILED',
      result: { reason },
      executedAt: now,
    });
    this._status = 'FAILED';
    this._updatedAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  scheduleRetry(delayMs: number, now: Date = new Date()): void {
    this._nextAttemptAt = new Date(now.getTime() + delayMs);
    this._claimToken = null;
    this._leaseUntil = null;
    this._updatedAt = now;
  }
}
