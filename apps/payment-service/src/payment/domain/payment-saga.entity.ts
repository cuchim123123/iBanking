import type { UniversityEvidence } from './university-evidence';
import type {
  ParticipantEvidence,
  ParticipantReply,
  ParticipantStep,
} from './participant-evidence';
import { DomainInvariantViolation, type Payment } from './payment.entity';

export class StaleWorkerError extends Error {
  constructor(sagaId: string) {
    super(`Stale worker detected for saga ${sagaId}: claim token mismatch or lease lost`);
    this.name = 'StaleWorkerError';
  }
}

export type SagaStatus =
  'AWAITING_OTP' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'COMPENSATING' | 'STALLED';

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

const AWAITING_REPLY_STEPS = new Set<SagaStepName>([
  'AWAITING_RESERVE_REPLY',
  'AWAITING_CAPTURE_REPLY',
  'AWAITING_LEDGER_REPLY',
  'AWAITING_RELEASE_REPLY',
]);

export const DEFAULT_SAGA_COMMAND_TIMEOUT_MS = 15_000;

export class PaymentSaga {
  private _heldClaimToken: string | null = null;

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
    private _activeCommandId: string | null = null,
    private _commandDispatchedAt: Date | null = null,
  ) {
    this._heldClaimToken = _claimToken;
    this._payload = structuredClone(_payload);
    this._stepHistory = structuredClone(_stepHistory);
    if (!this._activeCommandId && typeof _payload.lastCommandId === 'string') {
      this._activeCommandId = _payload.lastCommandId;
    }
    if (!this._commandDispatchedAt && typeof _payload.lastDispatchedAt === 'string') {
      const parsed = new Date(_payload.lastDispatchedAt);
      if (!Number.isNaN(parsed.getTime())) {
        this._commandDispatchedAt = parsed;
      }
    }
  }

  static create(input: {
    id: string;
    payload: Record<string, unknown>;
    initialStep?: SagaStepName;
    initialStatus?: SagaStatus;
    now: Date;
  }): PaymentSaga {
    const now = new Date(input.now);
    return new PaymentSaga(
      input.id.toLowerCase(),
      input.initialStep ?? 'REVALIDATE',
      input.initialStatus ?? 'RUNNING',
      null,
      null,
      0,
      now,
      input.payload,
      now,
      now,
      1,
      [],
      null,
      null,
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
    activeCommandId?: string | null;
    commandDispatchedAt?: Date | null;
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
      input.activeCommandId ?? null,
      input.commandDispatchedAt ?? null,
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

  commitVersion(): void {
    this._version += 1;
    this._heldClaimToken = this._claimToken;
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
    return structuredClone(this._payload);
  }

  get activeCommandId(): string | null {
    if (this.isTerminal()) {
      return null;
    }
    return this._activeCommandId ?? (this._payload.lastCommandId as string) ?? null;
  }

  private clearActiveCommand(): void {
    this._activeCommandId = null;
    this._commandDispatchedAt = null;
    if ('lastCommandId' in this._payload || 'lastDispatchedAt' in this._payload) {
      const restPayload = { ...this._payload };
      delete restPayload.lastCommandId;
      delete restPayload.lastDispatchedAt;
      this._payload = restPayload;
    }
  }

  get lastCommandId(): string | null {
    return this.activeCommandId;
  }

  get commandDispatchedAt(): Date | null {
    return this._commandDispatchedAt;
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  get stepHistory(): ReadonlyArray<SagaStepRecord> {
    return structuredClone(this._stepHistory);
  }

  ownsClaim(token: string | null, version: number, now: Date): boolean {
    return (
      this.isRunnable() &&
      token !== null &&
      this.claimToken === token &&
      this.version === version &&
      this._leaseUntil !== null &&
      this._leaseUntil > now
    );
  }

  isRunnable(): boolean {
    return this._status === 'RUNNING' || this._status === 'COMPENSATING';
  }

  isTerminal(): boolean {
    return this._status === 'COMPLETED' || this._status === 'FAILED';
  }

  prepareParticipantStep(
    payment: Payment,
    bankId: string,
    capture: ParticipantEvidence | null,
    now: Date,
  ):
    | { step: 'RESERVE' }
    | { step: 'CAPTURE' }
    | { step: 'POST_LEDGER' }
    | { step: 'RELEASE'; reason: string }
    | null {
    if (!this.isRunnable() || payment.id !== this.id)
      throw new DomainInvariantViolation('Payment does not match runnable saga');
    switch (this.currentStep) {
      case 'REVALIDATE':
      case 'AWAITING_RESERVE_REPLY':
        if (!payment.canConfirmReservation())
          return this.blockDispatch('UNVERIFIED_RESERVATION', now);
        if (this.currentStep === 'REVALIDATE')
          this.transitionTo('AWAITING_RESERVE_REPLY', undefined, now);
        return { step: 'RESERVE' };
      case 'CAPTURE_ACCOUNT':
      case 'AWAITING_CAPTURE_REPLY':
        if (!payment.hasBoundUniversityAcceptance(bankId))
          return this.blockDispatch('UNVERIFIED_UNIVERSITY_CAPTURE', now);
        if (this.currentStep === 'CAPTURE_ACCOUNT' && !this.activeCommandId)
          this.transitionTo('AWAITING_CAPTURE_REPLY', undefined, now);
        return { step: 'CAPTURE' };
      case 'POST_LEDGER':
      case 'AWAITING_LEDGER_REPLY':
        if (!payment.canPostJournal(capture, bankId))
          return this.blockDispatch(
            this.currentStep === 'POST_LEDGER'
              ? 'UNVERIFIED_LEGACY_CAPTURE'
              : 'UNVERIFIED_ACCOUNT_CAPTURE',
            now,
          );
        if (this.currentStep === 'POST_LEDGER' && !this.activeCommandId)
          this.transitionTo('AWAITING_LEDGER_REPLY', undefined, now);
        return { step: 'POST_LEDGER' };
      case 'COMPENSATE_RELEASE':
      case 'AWAITING_RELEASE_REPLY': {
        const reason = payment.authorizedUniversityReleaseReason(bankId);
        if (!reason) return this.blockDispatch('UNVERIFIED_UNIVERSITY_RELEASE', now);
        if (this.currentStep === 'COMPENSATE_RELEASE' && !this.activeCommandId)
          this.transitionTo('AWAITING_RELEASE_REPLY', undefined, now);
        return { step: 'RELEASE', reason };
      }
      default:
        throw new DomainInvariantViolation('Not a participant dispatch step');
    }
  }

  private blockDispatch(reason: string, now: Date): null {
    this.markStalled(reason, now);
    return null;
  }

  expectsParticipantReply(
    reply: Pick<ParticipantReply, 'sagaId' | 'paymentId' | 'step' | 'commandId'>,
  ): boolean {
    if (
      this.isTerminal() ||
      reply.sagaId !== this.id ||
      reply.paymentId !== this.id ||
      !this.activeCommandId ||
      reply.commandId !== this.activeCommandId
    )
      return false;
    if (this._status === 'COMPENSATING' && reply.step !== 'RELEASE') return false;
    const expected: Partial<Record<SagaStepName, ParticipantStep>> = {
      AWAITING_RESERVE_REPLY: 'RESERVE',
      CAPTURE_ACCOUNT: 'CAPTURE',
      AWAITING_CAPTURE_REPLY: 'CAPTURE',
      POST_LEDGER: 'POST_LEDGER',
      AWAITING_LEDGER_REPLY: 'POST_LEDGER',
      COMPENSATE_RELEASE: 'RELEASE',
      AWAITING_RELEASE_REPLY: 'RELEASE',
    };
    return expected[this._currentStep] === reply.step;
  }

  recordReservationConfirmed(now: Date): void {
    this.transitionTo('DISPATCH_UNIVERSITY', undefined, now);
  }

  recordCaptureConfirmed(now: Date): void {
    this.transitionTo('AWAITING_LEDGER_REPLY', undefined, now);
  }

  retryParticipant(now: Date, delayMs: number): void {
    this.scheduleRetry(delayMs, now, { clearActiveCommand: true });
  }

  isPostPointOfNoReturn(): boolean {
    return (
      this._currentStep === 'CAPTURE_ACCOUNT' ||
      this._currentStep === 'AWAITING_CAPTURE_REPLY' ||
      this._currentStep === 'POST_LEDGER' ||
      this._currentStep === 'AWAITING_LEDGER_REPLY' ||
      this._currentStep === 'FINALIZATION'
    );
  }

  recordDispatchedCommand(
    commandId: string,
    now: Date,
    timeoutMs: number = DEFAULT_SAGA_COMMAND_TIMEOUT_MS,
  ): void {
    if (!this.isRunnable() || (this.activeCommandId && this.activeCommandId !== commandId)) {
      throw new DomainInvariantViolation('Cannot replace an outstanding participant command');
    }
    this._activeCommandId = commandId;
    this._commandDispatchedAt = now;
    this._payload = {
      ...this._payload,
      lastCommandId: commandId,
      lastDispatchedAt: now.toISOString(),
    };
    this._nextAttemptAt = new Date(now.getTime() + timeoutMs);
    this._claimToken = null;
    this._leaseUntil = null;
    this._updatedAt = now;
  }

  acquireLease(claimToken: string, leaseDurationMs: number, now: Date): void {
    if (this._leaseUntil && this._leaseUntil.getTime() > now.getTime()) {
      throw new DomainInvariantViolation('Cannot acquire active lease owned by another worker');
    }
    this._claimToken = claimToken;
    this._leaseUntil = new Date(now.getTime() + leaseDurationMs);
    this._attempts += 1;
    this._updatedAt = now;
  }

  releaseLease(now: Date): void {
    this._claimToken = null;
    this._leaseUntil = null;
    this._updatedAt = now;
  }

  activateFromOtp(now: Date): void {
    if (this._status === 'AWAITING_OTP') {
      this._status = 'RUNNING';
    }
    this._nextAttemptAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
    this._updatedAt = now;
  }

  transitionTo(nextStep: SagaStepName, stepResult: unknown, now: Date): void {
    if (this._status === 'COMPLETED' || this._status === 'FAILED') {
      throw new DomainInvariantViolation(`Cannot transition terminal saga (${this._status})`);
    }
    if (this._status === 'AWAITING_OTP' || this._status === 'STALLED') {
      this._status = 'RUNNING';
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
    this._nextAttemptAt = AWAITING_REPLY_STEPS.has(nextStep)
      ? new Date(now.getTime() + DEFAULT_SAGA_COMMAND_TIMEOUT_MS)
      : now;
    this._claimToken = null;
    this._leaseUntil = null;
    this.clearActiveCommand();
    if (stepResult) {
      this._payload = {
        ...this._payload,
        [this._currentStep.toLowerCase()]: stepResult,
      };
    }
  }

  awaitsUniversityEvidence(): boolean {
    return (
      (this._status === 'RUNNING' || this._status === 'STALLED') &&
      (this._currentStep === 'DISPATCH_UNIVERSITY' || this._currentStep === 'AWAIT_UNIVERSITY')
    );
  }

  applyUniversityDecision(evidence: UniversityEvidence, now: Date): void {
    if (!this.awaitsUniversityEvidence()) {
      throw new DomainInvariantViolation('Saga is outside the University decision step');
    }
    if (evidence.outcome === 'ACCEPTED') {
      this.transitionTo('AWAITING_CAPTURE_REPLY', evidence, now);
    } else {
      this.markCompensating(evidence.code, now);
      this.transitionTo('AWAITING_RELEASE_REPLY', evidence, now);
    }
  }

  markCompensating(reason: string, now: Date): void {
    // If we already reached CAPTURE_ACCOUNT, AWAITING_CAPTURE_REPLY, POST_LEDGER, AWAITING_LEDGER_REPLY, or FINALIZATION
    // due to University acceptance, compensation is forbidden (Forward Recovery strictly required!)
    if (this.isPostPointOfNoReturn()) {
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
    this.clearActiveCommand();
    this._payload = { ...this._payload, reason };
    this._updatedAt = now;
    this._nextAttemptAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  markStalled(reason: string, now: Date): void {
    if (this._status === 'COMPLETED' || this._status === 'FAILED') {
      return;
    }
    this._status = 'STALLED';
    this._payload = { ...this._payload, stallReason: reason };
    this._updatedAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  complete(now: Date): void {
    this._stepHistory.push({
      stepName: this._currentStep,
      status: 'EXECUTED',
      executedAt: now,
    });
    this._currentStep = 'FINALIZATION';
    this._status = 'COMPLETED';
    this.clearActiveCommand();
    this._updatedAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  fail(reason: string, now: Date): void {
    this._stepHistory.push({
      stepName: this._currentStep,
      status: 'FAILED',
      result: { reason },
      executedAt: now,
    });
    this._status = 'FAILED';
    this.clearActiveCommand();
    this._updatedAt = now;
    this._claimToken = null;
    this._leaseUntil = null;
  }

  scheduleRetry(delayMs: number, now: Date, options?: { clearActiveCommand?: boolean }): void {
    this._nextAttemptAt = new Date(now.getTime() + delayMs);
    this._claimToken = null;
    this._leaseUntil = null;
    if (options?.clearActiveCommand) {
      this.clearActiveCommand();
    }
    this._updatedAt = now;
  }
}
