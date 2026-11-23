import { timingSafeEqual } from 'node:crypto';

export type OtpStatus = 'ACTIVE' | 'CONSUMED' | 'LOCKED' | 'EXPIRED';
export type OtpDecision = 'VALID' | 'INVALID' | 'LOCKED' | 'EXPIRED' | 'ALREADY_CONSUMED';

export interface OtpChallengeProps {
  id: string;
  paymentId: string;
  payerId: string;
  fingerprint: Buffer;
  status: OtpStatus;
  failedAttempts: number;
  createdAt: Date;
  expiresAt: Date;
}

export class OtpChallenge {
  private constructor(private readonly props: OtpChallengeProps) {}

  static create(input: {
    id: string;
    paymentId: string;
    payerId: string;
    fingerprint: Buffer;
    now?: Date;
    ttlSeconds?: number;
  }): OtpChallenge {
    const createdAt = input.now ?? new Date();
    const ttl = Math.min(input.ttlSeconds ?? 300, 300); // 5-minute maximum TTL (INV-006)
    const expiresAt = new Date(createdAt.getTime() + ttl * 1000);

    return new OtpChallenge({
      id: input.id,
      paymentId: input.paymentId,
      payerId: input.payerId,
      fingerprint: input.fingerprint,
      status: 'ACTIVE',
      failedAttempts: 0,
      createdAt,
      expiresAt,
    });
  }

  static reconstitute(props: OtpChallengeProps): OtpChallenge {
    return new OtpChallenge({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get paymentId(): string {
    return this.props.paymentId;
  }

  get payerId(): string {
    return this.props.payerId;
  }

  get fingerprint(): Buffer {
    return this.props.fingerprint;
  }

  get status(): OtpStatus {
    return this.props.status;
  }

  get failedAttempts(): number {
    return this.props.failedAttempts;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  get expiresAt(): Date {
    return this.props.expiresAt;
  }

  verify(candidateFingerprint: Buffer, now = new Date(), maxAttempts = 3): OtpDecision {
    if (this.props.status === 'CONSUMED') {
      return 'ALREADY_CONSUMED';
    }

    if (this.props.status === 'LOCKED') {
      return 'LOCKED';
    }

    if (this.props.status === 'EXPIRED' || now >= this.props.expiresAt) {
      this.props.status = 'EXPIRED';
      return 'EXPIRED';
    }

    const matches =
      candidateFingerprint.length === this.props.fingerprint.length &&
      timingSafeEqual(candidateFingerprint, this.props.fingerprint);

    if (matches) {
      this.props.status = 'CONSUMED';
      return 'VALID';
    }

    this.props.failedAttempts += 1;
    if (this.props.failedAttempts >= maxAttempts) {
      this.props.status = 'LOCKED';
      return 'LOCKED';
    }

    return 'INVALID';
  }

  isExpired(now = new Date()): boolean {
    return this.props.status === 'EXPIRED' || now >= this.props.expiresAt;
  }

  isActiveAndUnexpired(now = new Date()): boolean {
    return this.props.status === 'ACTIVE' && now < this.props.expiresAt;
  }

  remainingTtlSeconds(now = new Date()): number {
    return Math.max(1, Math.ceil((this.props.expiresAt.getTime() - now.getTime()) / 1000));
  }

  canDeliverOtp(now = new Date()): 'ACTIVE' | 'ALREADY_CONSUMED' | 'EXPIRED' {
    if (this.props.status === 'CONSUMED' || this.props.status === 'LOCKED') {
      return 'ALREADY_CONSUMED';
    }
    if (this.isExpired(now)) {
      this.props.status = 'EXPIRED';
      return 'EXPIRED';
    }
    return 'ACTIVE';
  }

  consume(): void {
    if (this.props.status !== 'ACTIVE') {
      throw new Error(`Cannot consume OTP challenge from status ${this.props.status}`);
    }
    this.props.status = 'CONSUMED';
  }

  lock(): void {
    if (this.props.status !== 'ACTIVE') {
      throw new Error(`Cannot lock OTP challenge from status ${this.props.status}`);
    }
    this.props.status = 'LOCKED';
  }

  expire(): void {
    if (this.props.status === 'CONSUMED' || this.props.status === 'LOCKED') {
      return;
    }
    this.props.status = 'EXPIRED';
  }

  toSnapshot(): OtpChallengeProps {
    return { ...this.props };
  }
}
