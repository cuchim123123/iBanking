export const MAX_OTP_TTL_SECONDS = 300;

export type OtpStatus = 'ACTIVE' | 'CONSUMED' | 'LOCKED' | 'EXPIRED';
export type OtpDecision = 'VALID' | 'INVALID' | 'LOCKED' | 'EXPIRED' | 'ALREADY_CONSUMED';

export interface OtpChallengeProps {
  id: string;
  paymentId: string;
  payerId: string;
  fingerprint: Uint8Array;
  status: OtpStatus;
  failedAttempts: number;
  createdAt: Date;
  expiresAt: Date;
}

export class OtpChallenge {
  private constructor(private props: Readonly<OtpChallengeProps>) {}

  static create(input: {
    id: string;
    paymentId: string;
    payerId: string;
    fingerprint: Uint8Array;
    now: Date;
    ttlSeconds?: number;
  }): OtpChallenge {
    const createdAt = new Date(input.now);
    const ttl = OtpChallenge.boundedTtlSeconds(input.ttlSeconds ?? MAX_OTP_TTL_SECONDS);
    const expiresAt = new Date(createdAt.getTime() + ttl * 1000);

    return new OtpChallenge({
      id: input.id,
      paymentId: input.paymentId,
      payerId: input.payerId,
      fingerprint: new Uint8Array(input.fingerprint),
      status: 'ACTIVE',
      failedAttempts: 0,
      createdAt,
      expiresAt,
    });
  }

  static boundedTtlSeconds(seconds: number): number {
    return Math.max(1, Math.min(seconds, MAX_OTP_TTL_SECONDS));
  }

  static reconstitute(props: OtpChallengeProps): OtpChallenge {
    return new OtpChallenge({
      ...props,
      fingerprint: new Uint8Array(props.fingerprint),
      createdAt: new Date(props.createdAt),
      expiresAt: new Date(props.expiresAt),
    });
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

  get fingerprint(): Uint8Array {
    return new Uint8Array(this.props.fingerprint);
  }

  get status(): OtpStatus {
    return this.props.status;
  }

  get failedAttempts(): number {
    return this.props.failedAttempts;
  }

  get createdAt(): Date {
    return new Date(this.props.createdAt);
  }

  get expiresAt(): Date {
    return new Date(this.props.expiresAt);
  }

  verify(fingerprintMatches: boolean, now: Date, maxAttempts = 3): OtpDecision {
    if (this.props.status === 'CONSUMED') {
      return 'ALREADY_CONSUMED';
    }

    if (this.props.status === 'LOCKED') {
      return 'LOCKED';
    }

    if (this.props.status === 'EXPIRED' || now >= this.props.expiresAt) {
      this.props = { ...this.props, status: 'EXPIRED' };
      return 'EXPIRED';
    }

    if (fingerprintMatches) {
      this.props = { ...this.props, status: 'CONSUMED' };
      return 'VALID';
    }

    this.props = { ...this.props, failedAttempts: this.props.failedAttempts + 1 };
    if (this.props.failedAttempts >= maxAttempts) {
      this.props = { ...this.props, status: 'LOCKED' };
      return 'LOCKED';
    }

    return 'INVALID';
  }

  isExpired(now: Date): boolean {
    return this.props.status === 'EXPIRED' || now >= this.props.expiresAt;
  }

  isActiveAndUnexpired(now: Date): boolean {
    return this.props.status === 'ACTIVE' && now < this.props.expiresAt;
  }

  remainingTtlSeconds(now: Date): number {
    return Math.max(1, Math.ceil((this.props.expiresAt.getTime() - now.getTime()) / 1000));
  }

  canDeliverOtp(now: Date): 'ACTIVE' | 'ALREADY_CONSUMED' | 'EXPIRED' {
    if (this.props.status === 'CONSUMED' || this.props.status === 'LOCKED') {
      return 'ALREADY_CONSUMED';
    }
    if (this.isExpired(now)) {
      this.props = { ...this.props, status: 'EXPIRED' };
      return 'EXPIRED';
    }
    return 'ACTIVE';
  }

  consume(): void {
    if (this.props.status !== 'ACTIVE') {
      throw new Error(`Cannot consume OTP challenge from status ${this.props.status}`);
    }
    this.props = { ...this.props, status: 'CONSUMED' };
  }

  lock(): void {
    if (this.props.status !== 'ACTIVE') {
      throw new Error(`Cannot lock OTP challenge from status ${this.props.status}`);
    }
    this.props = { ...this.props, status: 'LOCKED' };
  }

  expire(): void {
    if (this.props.status === 'CONSUMED' || this.props.status === 'LOCKED') {
      return;
    }
    this.props = { ...this.props, status: 'EXPIRED' };
  }

  toSnapshot(): OtpChallengeProps {
    return {
      ...this.props,
      fingerprint: this.fingerprint,
      createdAt: this.createdAt,
      expiresAt: this.expiresAt,
    };
  }
}
