import { uuidv7 } from '@ibanking/contracts';
import type { DiscrepancyType } from '../value-objects/discrepancy-type.vo';

export interface DiscrepancyProps {
  id: string;
  paymentId: string;
  discrepancyType: DiscrepancyType;
  details: Record<string, unknown>;
  resolved: boolean;
  detectedAt: Date;
}

export class Discrepancy {
  private constructor(private readonly props: DiscrepancyProps) {}

  static create(input: {
    paymentId: string;
    discrepancyType: DiscrepancyType;
    details: Record<string, unknown>;
  }): Discrepancy {
    if (!input.paymentId || input.paymentId.trim() === '') {
      throw new Error('paymentId is required for Discrepancy');
    }
    return new Discrepancy({
      id: uuidv7(),
      paymentId: input.paymentId,
      discrepancyType: input.discrepancyType,
      details: input.details,
      resolved: false,
      detectedAt: new Date(),
    });
  }

  static reconstitute(props: DiscrepancyProps): Discrepancy {
    return new Discrepancy({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get paymentId(): string {
    return this.props.paymentId;
  }

  get discrepancyType(): DiscrepancyType {
    return this.props.discrepancyType;
  }

  get details(): Record<string, unknown> {
    return { ...this.props.details };
  }

  get resolved(): boolean {
    return this.props.resolved;
  }

  get detectedAt(): Date {
    return new Date(this.props.detectedAt.getTime());
  }

  resolve(): void {
    if (this.props.resolved) {
      return;
    }
    (this.props as { resolved: boolean }).resolved = true;
  }
}
