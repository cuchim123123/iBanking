import { Money } from './money';
import type { PayableTuition } from './payment.types';

export class PaymentInitiation {
  constructor(
    private readonly invoiceId: string,
    private readonly acceptedTerms: string,
    private readonly studentId?: string,
  ) {}

  acceptsTerms(currentVersion: string): boolean {
    return this.acceptedTerms === currentVersion;
  }

  checkTuition(
    tuition: PayableTuition | null,
  ): 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | null {
    if (!tuition || tuition.obligationId !== this.invoiceId) return 'INVOICE_NOT_FOUND';
    if (
      this.studentId !== undefined &&
      tuition.studentId !== undefined &&
      tuition.studentId !== this.studentId
    ) {
      return 'INVOICE_NOT_FOUND';
    }
    return tuition.status === 'PAID' ? 'INVOICE_ALREADY_PAID' : null;
  }

  static canAfford(availableVnd: string, amountVnd: string): boolean {
    return Money.from(availableVnd).canAfford(Money.from(amountVnd));
  }

  static issuanceLimitReached(issued: number, limit: number): boolean {
    return issued >= limit;
  }
}
