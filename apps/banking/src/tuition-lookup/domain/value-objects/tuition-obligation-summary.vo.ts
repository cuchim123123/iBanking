import {
  MAX_PG_BIGINT,
  POSITIVE_VND_AMOUNT_REGEX,
  STUDENT_ID_MAX_LENGTH,
  STUDENT_ID_REGEX,
  normalizeStudentId,
} from '@ibanking/contracts';

export class TuitionLookupDomainViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TuitionLookupDomainViolation';
    Object.setPrototypeOf(this, TuitionLookupDomainViolation.prototype);
  }
}

export class StudentLookupId {
  private constructor(public readonly value: string) {}

  static from(raw: string): StudentLookupId {
    const normalized = normalizeStudentId(raw);
    if (
      !normalized ||
      normalized.length > STUDENT_ID_MAX_LENGTH ||
      !STUDENT_ID_REGEX.test(normalized)
    ) {
      throw new TuitionLookupDomainViolation(
        `Student ID must be 1..${STUDENT_ID_MAX_LENGTH} non-whitespace characters`,
      );
    }
    return new StudentLookupId(normalized);
  }
}

export class TuitionObligationSummary {
  private constructor(
    private readonly studentId: string,
    private readonly fullName: string,
    private readonly obligationId: string,
    private readonly amountVnd: bigint,
    private readonly canonicalStatus: 'OPEN' | 'PAID',
  ) {}

  static reconstitute(input: {
    studentId: string;
    fullName: string;
    obligationId: string;
    amountVnd: string;
    status: 'OPEN' | 'PAID';
  }): TuitionObligationSummary {
    const student = StudentLookupId.from(input.studentId);
    const fullName = input.fullName.trim();
    const obligationId = input.obligationId.trim();
    if (!fullName || !obligationId) {
      throw new TuitionLookupDomainViolation('Tuition obligation must include student name and ID');
    }
    if (!POSITIVE_VND_AMOUNT_REGEX.test(input.amountVnd)) {
      throw new TuitionLookupDomainViolation('Tuition amount must be a positive integer string');
    }
    const amount = BigInt(input.amountVnd);
    if (amount <= 0n || amount > MAX_PG_BIGINT) {
      throw new TuitionLookupDomainViolation(
        'Tuition amount must be within positive PostgreSQL signed bigint range',
      );
    }
    return new TuitionObligationSummary(
      student.value,
      fullName,
      obligationId,
      amount,
      input.status,
    );
  }

  isPayable(): boolean {
    return this.canonicalStatus === 'OPEN';
  }

  toView() {
    return {
      student: {
        studentId: this.studentId,
        fullName: this.fullName,
      },
      invoice: {
        invoiceId: this.obligationId,
        amountVnd: this.amountVnd.toString(),
        status: (this.canonicalStatus === 'OPEN' ? 'UNPAID' : 'PAID') as 'UNPAID' | 'PAID',
      },
    };
  }
}
