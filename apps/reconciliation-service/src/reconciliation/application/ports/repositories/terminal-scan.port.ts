import type { Discrepancy } from '../../../domain/entities/discrepancy.entity';
import type { ReconciliationPageRecord } from '../../records/reconciliation-page.record';
import type { QuarantineItem } from './reconciliation-audit.repository.port';

export const TERMINAL_SCAN_PORT = Symbol('TERMINAL_SCAN_PORT');

export interface TerminalScanCheckpoint {
  readonly stream: string;
  readonly expected: string | null;
  readonly resume: string;
}

export interface TerminalScanPage {
  readonly page: ReconciliationPageRecord;
  readonly quarantines: readonly QuarantineItem[];
  readonly discrepancies: readonly Discrepancy[];
  readonly checkpoint?: TerminalScanCheckpoint;
}

export interface TerminalScanPort {
  getCursor(stream: string): Promise<string | null>;
  commitPage(batch: TerminalScanPage): Promise<boolean>;
}
