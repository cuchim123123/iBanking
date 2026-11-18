import { MAX_PG_BIGINT, NON_NEGATIVE_VND_AMOUNT_REGEX } from '@ibanking/contracts';

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_REGEX = /^[A-Za-z0-9._-]{2,64}$/;

export class CustomerDomainViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomerDomainViolation';
    Object.setPrototypeOf(this, CustomerDomainViolation.prototype);
  }
}

export function parseNonNegativeInt64(raw: bigint | string | number, field: string): bigint {
  let value: bigint;
  if (typeof raw === 'bigint') {
    value = raw;
  } else if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) {
      throw new CustomerDomainViolation(`${field} must be a non-negative integer amount`);
    }
    value = BigInt(raw);
  } else {
    if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(raw)) {
      throw new CustomerDomainViolation(`${field} must be a non-negative integer amount`);
    }
    value = BigInt(raw);
  }
  if (value < 0n || value > MAX_PG_BIGINT) {
    throw new CustomerDomainViolation(`${field} must be within PostgreSQL signed bigint range`);
  }
  return value;
}

export class CustomerIdentity {
  private constructor(
    private readonly fullName: string,
    private readonly phone: string,
    private readonly email: string,
  ) {}

  static reconstitute(input: { fullName: string; phone: string; email: string }): CustomerIdentity {
    const fullName = input.fullName.trim();
    const phone = input.phone.trim();
    const email = input.email.trim();
    if (!fullName || !phone || !email) {
      throw new CustomerDomainViolation('Customer profile fields must not be empty');
    }
    if (!SIMPLE_EMAIL_REGEX.test(email)) {
      throw new CustomerDomainViolation('Customer email must be a valid email address');
    }
    return new CustomerIdentity(fullName, phone, email);
  }

  toProfile(): { fullName: string; phone: string; email: string } {
    return {
      fullName: this.fullName,
      phone: this.phone,
      email: this.email,
    };
  }
}

export class Customer {
  private constructor(
    private readonly _id: string,
    private readonly _username: string,
    private readonly _passwordHash: string,
    private _identity: CustomerIdentity,
    private readonly _createdAt: Date,
  ) {}

  static create(input: {
    id: string;
    username: string;
    passwordHash: string;
    fullName: string;
    phone: string;
    email: string;
    createdAt?: Date;
  }): Customer {
    const username = input.username.trim();
    if (!USERNAME_REGEX.test(username)) {
      throw new CustomerDomainViolation(
        'Username must be 2–64 characters using letters, numbers, dots, underscores, or hyphens',
      );
    }
    return new Customer(
      input.id.toLowerCase(),
      username,
      input.passwordHash,
      CustomerIdentity.reconstitute({
        fullName: input.fullName,
        phone: input.phone,
        email: input.email,
      }),
      input.createdAt ?? new Date(),
    );
  }

  static reconstitute(input: {
    id: string;
    username: string;
    passwordHash: string;
    fullName: string;
    phone: string;
    email: string;
    createdAt: Date;
  }): Customer {
    const username = input.username.trim();
    if (!USERNAME_REGEX.test(username)) {
      throw new CustomerDomainViolation('Persisted customer username is invalid');
    }
    return new Customer(
      input.id.toLowerCase(),
      username,
      input.passwordHash,
      CustomerIdentity.reconstitute({
        fullName: input.fullName,
        phone: input.phone,
        email: input.email,
      }),
      input.createdAt,
    );
  }

  get id(): string {
    return this._id;
  }

  get username(): string {
    return this._username;
  }

  get passwordHash(): string {
    return this._passwordHash;
  }

  get fullName(): string {
    return this._identity.toProfile().fullName;
  }

  get phone(): string {
    return this._identity.toProfile().phone;
  }

  get email(): string {
    return this._identity.toProfile().email;
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  updateProfile(patch: { fullName?: string; phone?: string; email?: string }): void {
    const current = this._identity.toProfile();
    this._identity = CustomerIdentity.reconstitute({
      fullName: patch.fullName ?? current.fullName,
      phone: patch.phone ?? current.phone,
      email: patch.email ?? current.email,
    });
  }
}
