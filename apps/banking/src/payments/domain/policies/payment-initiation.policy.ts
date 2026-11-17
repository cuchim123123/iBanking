import { normalizeStudentId, STUDENT_ID_MAX_LENGTH, STUDENT_ID_REGEX } from '@ibanking/contracts';
import { DomainInvariantViolation } from '../errors/domain-error';
import { Money } from '../value-objects/money.vo';
import type { PayableTuition } from '../types/payment.types';

function validateStudentId(raw: string): string {
  const normalized = normalizeStudentId(raw);
  if (
    !normalized ||
    normalized.length > STUDENT_ID_MAX_LENGTH ||
    !STUDENT_ID_REGEX.test(normalized)
  ) {
    throw new DomainInvariantViolation(
      `Student ID must be 1..${STUDENT_ID_MAX_LENGTH} non-whitespace characters`,
    );
  }
  return normalized;
}

export class PaymentInitiation {
  private readonly invoiceId: string;
  private readonly studentId?: string;

  constructor(
    invoiceId: string,
    private readonly acceptedTerms: string,
    studentId?: string,
  ) {
    this.invoiceId = invoiceId.trim().toLowerCase();
    this.studentId = studentId !== undefined ? validateStudentId(studentId) : undefined;
  }

  acceptsTerms(currentVersion: string): boolean {
    return this.acceptedTerms === currentVersion;
  }

  checkTuition(
    tuition: PayableTuition | null,
  ): 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | null {
    if (!tuition || tuition.obligationId.trim().toLowerCase() !== this.invoiceId) {
      return 'INVOICE_NOT_FOUND';
    }
    if (
      this.studentId !== undefined &&
      tuition.studentId !== undefined &&
      validateStudentId(tuition.studentId) !== this.studentId
    ) {
      return 'INVOICE_NOT_FOUND';
    }
    if (
      (tuition.amount !== undefined && tuition.amount.isZero()) ||
      (tuition.amountVnd !== undefined && Money.from(tuition.amountVnd).isZero())
    ) {
      throw new DomainInvariantViolation('Tuition obligation amount must be positive (> 0)');
    }
    return tuition.status === 'PAID' ? 'INVOICE_ALREADY_PAID' : null;
  }

  static canAfford(availableVnd: string, amountVnd: string): boolean {
    const required = Money.from(amountVnd);
    if (required.isZero()) {
      throw new DomainInvariantViolation('Tuition payment amount must be positive (> 0)');
    }
    return Money.from(availableVnd).canAfford(required);
  }

  static issuanceLimitReached(issued: number, limit: number): boolean {
    return issued >= limit;
  }
}
