import type { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import type { DiscrepancyType } from '../../../domain/value-objects/discrepancy-type.vo';

export const DISCREPANCY_REPOSITORY_PORT = Symbol('DISCREPANCY_REPOSITORY_PORT');

export interface DiscrepancyRepositoryPort {
  save(discrepancy: Discrepancy): Promise<void>;
  findById(id: string): Promise<Discrepancy | null>;
  findByPaymentIdAndType(paymentId: string, type: DiscrepancyType): Promise<Discrepancy | null>;
  listUnresolved(limit?: number): Promise<Discrepancy[]>;
  countUnresolved(): Promise<number>;
}
