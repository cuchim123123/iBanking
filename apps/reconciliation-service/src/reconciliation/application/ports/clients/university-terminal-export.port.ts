import type { TerminalResult } from '@ibanking/contracts/settlement';

export type UniversityTerminalRecord = TerminalResult;

export const UNIVERSITY_TERMINAL_EXPORT_PORT = Symbol('UNIVERSITY_TERMINAL_EXPORT_PORT');

export interface UniversityTerminalExportPort {
  read(cursor: string | null): Promise<{
    items: UniversityTerminalRecord[];
    nextCursor: string | null;
    resumeCursor: string;
  }>;
  inquire(paymentId: string): Promise<{
    outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
    code?: string;
    settlementId?: string;
  } | null>;
}
