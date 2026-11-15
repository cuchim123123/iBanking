import type { TerminalResult } from '@ibanking/contracts/settlement';

export const UNIVERSITY_TERMINAL_EXPORT_PORT = Symbol('UNIVERSITY_TERMINAL_EXPORT_PORT');

export interface UniversityTerminalExportPort {
  read(cursor: string | null): Promise<{ items: TerminalResult[]; nextCursor: string | null }>;
}
