import type { ConfirmationEvidence } from '../../../domain/confirmation-operation';

export type ExportPosition = { upper: string; after: string };

export const TERMINAL_EXPORT_READ_PORT = Symbol('TERMINAL_EXPORT_READ_PORT');

export interface TerminalExportReadPort {
  upperBound(bankId: string): Promise<string>;
  page(
    bankId: string,
    position: ExportPosition,
    size: number,
  ): Promise<{ position: string; result: ConfirmationEvidence }[]>;
}
