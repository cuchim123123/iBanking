import type { TerminalResult } from '@ibanking/contracts/settlement';

export const UNIVERSITY_TERMINAL_EXPORT_PORT = Symbol('UNIVERSITY_TERMINAL_EXPORT_PORT');
export const RECONCILIATION_AUDIT_PORT = Symbol('RECONCILIATION_AUDIT_PORT');

export type ReconciliationSummary = {
  matched: number;
  quarantined: number;
  nextCursor: string | null;
};

export interface UniversityTerminalExportPort {
  read(cursor: string | null): Promise<{ items: TerminalResult[]; nextCursor: string | null }>;
}

export interface ReconciliationAuditPort {
  record(actor: string, inputCursor: string | null, summary: ReconciliationSummary): Promise<void>;
}
