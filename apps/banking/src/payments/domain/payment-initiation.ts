import type { PayableTuition } from './payment';

export class PaymentInitiation {
  constructor(private readonly invoiceId: string, private readonly acceptedTerms: string) {}

  acceptsTerms(currentVersion: string): boolean {
    return this.acceptedTerms === currentVersion;
  }

  checkTuition(tuition: PayableTuition | null): 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | null {
    if (!tuition || tuition.obligationId !== this.invoiceId) return 'INVOICE_NOT_FOUND';
    return tuition.status === 'PAID' ? 'INVOICE_ALREADY_PAID' : null;
  }

  static canAfford(availableVnd: string, amountVnd: string): boolean {
    return BigInt(availableVnd) >= BigInt(amountVnd);
  }

  static issuanceLimitReached(issued: number, limit: number): boolean {
    return issued >= limit;
  }
}
