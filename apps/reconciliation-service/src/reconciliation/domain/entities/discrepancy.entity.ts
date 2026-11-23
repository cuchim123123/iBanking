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
  private _resolved: boolean;

  private constructor(
    private readonly props: Omit<DiscrepancyProps, 'resolved'>,
    resolved: boolean,
  ) {
    this._resolved = resolved;
  }

  static create(input: {
    paymentId: string;
    discrepancyType: DiscrepancyType;
    details: Record<string, unknown>;
  }): Discrepancy {
    if (!input.paymentId || input.paymentId.trim() === '') {
      throw new Error('paymentId is required for Discrepancy');
    }
    return new Discrepancy(
      {
        id: uuidv7(),
        paymentId: input.paymentId,
        discrepancyType: input.discrepancyType,
        details: input.details,
        detectedAt: new Date(),
      },
      false,
    );
  }

  static reconstitute(props: DiscrepancyProps): Discrepancy {
    const { resolved, ...rest } = props;
    return new Discrepancy(rest, resolved);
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
    return this._resolved;
  }

  get detectedAt(): Date {
    return new Date(this.props.detectedAt.getTime());
  }

  resolveIfOpen(): boolean {
    if (this._resolved) {
      return false;
    }
    this._resolved = true;
    return true;
  }

  resolve(): void {
    this.resolveIfOpen();
  }
}
