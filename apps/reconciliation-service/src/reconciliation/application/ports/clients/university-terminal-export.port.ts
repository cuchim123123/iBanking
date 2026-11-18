import type { TerminalResult } from '@ibanking/contracts/settlement';

export const UNIVERSITY_TERMINAL_EXPORT_PORT = Symbol('UNIVERSITY_TERMINAL_EXPORT_PORT');

export interface UniversityTerminalExportPort {
  read(cursor: string | null): Promise<{ items: TerminalResult[]; nextCursor: string | null }>;
  inquire(paymentId: string): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  } | null>;
  close(
    paymentId: string,
    submission?: unknown,
  ): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
  }>;
}
