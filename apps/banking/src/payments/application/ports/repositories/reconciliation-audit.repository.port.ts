export const RECONCILIATION_AUDIT_PORT = Symbol('RECONCILIATION_AUDIT_PORT');

export type ReconciliationSummary = {
  matched: number;
  quarantined: number;
  nextCursor: string | null;
};

export interface ReconciliationAuditPort {
  record(actor: string, inputCursor: string | null, summary: ReconciliationSummary): Promise<void>;
}
