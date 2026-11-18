import type { ReconciliationPage } from '../../../domain/entities/reconciliation-page.entity';

export const RECONCILIATION_AUDIT_PORT = Symbol('RECONCILIATION_AUDIT_PORT');

export interface QuarantineItem {
  id: string;
  paymentId: string;
  source: string;
  reason: string;
  digest?: string | null;
  payload: Record<string, unknown>;
  recordedAt: Date;
}

export interface RedriveItem {
  id: string;
  workId: string;
  serviceName: string;
  actor: string;
  reason: string;
  previousAttempts: number;
  recordedAt: Date;
}

export interface ReconciliationStatusSummary {
  lastPage: ReconciliationPage | null;
  quarantineCount: number;
}

export interface ReconciliationAuditRepositoryPort {
  record(page: ReconciliationPage): Promise<void>;
  getLastPage(): Promise<ReconciliationPage | null>;
  recordQuarantine(quarantine: QuarantineItem): Promise<void>;
  recordRedrive(redrive: RedriveItem): Promise<void>;
  getStatus(): Promise<ReconciliationStatusSummary>;
}
