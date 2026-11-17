export const DURABILITY_DATASETS = [
  'payments',
  'balances',
  'holds',
  'work',
  'journals',
  'university',
  'outbox_events',
  'notifications',
  'mongo',
  'inbox_quarantine',
] as const;

export type DurabilityDataset = (typeof DURABILITY_DATASETS)[number];

export type DurabilityCellValue = string | number | boolean | null;

export type DurabilityRow = Record<string, DurabilityCellValue>;

export interface DurabilityInspectionResult {
  readonly dataset: DurabilityDataset;
  readonly queriedAt: string;
  readonly columns: readonly string[];
  readonly rows: readonly DurabilityRow[];
}

export interface CrashBarrierStatus {
  readonly active: boolean;
  readonly target: 'journal_entries' | 'holds' | null;
  readonly expiresAt: string | null;
}

export const DURABILITY_INSPECTOR_PORT = Symbol('DURABILITY_INSPECTOR_PORT');

export interface DurabilityInspectorPort {
  inspect(dataset: DurabilityDataset, paymentId?: string): Promise<DurabilityInspectionResult>;
  redriveWork(workId: string, reason: string): Promise<{ workId: string; rescheduled: boolean }>;
  replayCallback(
    paymentId: string,
    mode: 'duplicate' | 'tampered',
  ): Promise<{
    httpStatus: number;
    mode: 'duplicate' | 'tampered';
    eventId: string;
    paymentId: string;
  }>;
  getBarrierStatus(): CrashBarrierStatus;
  holdBarrier(
    target: 'journal_entries' | 'holds',
    durationSeconds: number,
  ): Promise<CrashBarrierStatus>;
  releaseBarrier(): Promise<CrashBarrierStatus>;
}
