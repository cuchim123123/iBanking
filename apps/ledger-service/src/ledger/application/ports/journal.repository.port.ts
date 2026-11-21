import type { Journal } from '../../domain/entities/journal.entity';

export const JOURNAL_REPOSITORY_PORT = Symbol('JOURNAL_REPOSITORY_PORT');

export interface JournalRepositoryPort {
  findByPaymentId(paymentId: string): Promise<Journal | null>;
  save(journal: Journal): Promise<boolean | void>;
}
