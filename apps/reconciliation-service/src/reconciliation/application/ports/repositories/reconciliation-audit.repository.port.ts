import type { ReconciliationPageRecord } from '../../records/reconciliation-page.record';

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
  lastPage: ReconciliationPageRecord | null;
  quarantineCount: number;
}

export interface ReconciliationAuditRepositoryPort {
  record(page: ReconciliationPageRecord): Promise<void>;
  getLastPage(): Promise<ReconciliationPageRecord | null>;
  getCursor?(streamName: string): Promise<string | null>;
  saveCursor?(streamName: string, highWatermark: string | null): Promise<void>;
  recordQuarantine(quarantine: QuarantineItem): Promise<void>;
  recordQuarantineBatch?(quarantines: readonly QuarantineItem[]): Promise<void>;
  recordRedrive(redrive: RedriveItem): Promise<void>;
  admitPaymentRedrive(
    redrive: Omit<RedriveItem, 'serviceName' | 'previousAttempts'>,
  ): Promise<boolean>;
  getStatus(): Promise<ReconciliationStatusSummary>;
}
