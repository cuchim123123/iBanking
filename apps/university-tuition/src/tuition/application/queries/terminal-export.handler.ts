import type { TerminalResult } from '../../../../../../packages/contracts/settlement';

export type ExportPosition = { upper: string; after: string };

export interface TerminalExportReadPort {
  upperBound(bankId: string): Promise<string>;
  page(bankId: string, position: ExportPosition, size: number): Promise<{ position: string; result: TerminalResult }[]>;
}

export class TerminalExportHandler {
  constructor(private readonly results: TerminalExportReadPort) {}

  async execute(bankId: string, cursor: ExportPosition | null, limit: number) {
    const position = cursor ?? { upper: await this.results.upperBound(bankId), after: '0' };
    const rows = await this.results.page(bankId, position, limit + 1);
    const items = rows.slice(0, limit);
    return {
      items: items.map(row => row.result),
      nextPosition: rows.length > limit ? { upper: position.upper, after: items[limit - 1].position } : null,
    };
  }
}
