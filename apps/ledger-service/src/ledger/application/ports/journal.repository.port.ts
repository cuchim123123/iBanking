import type { Journal } from '../../domain/entities/journal.entity';

export interface JournalRepositoryPort {
  findByPaymentId(paymentId: string): Promise<Journal | null>;
  save(journal: Journal): Promise<boolean>;
}
