import type { ExportPosition, TerminalExportReadPort } from '../ports/dao/terminal-export.dao.port';

export type { ExportPosition, TerminalExportReadPort };

export class TerminalExportHandler {
  constructor(private readonly results: TerminalExportReadPort) {}

  async execute(bankId: string, cursor: ExportPosition | null, limit: number) {
    const position = cursor ?? { upper: await this.results.upperBound(bankId), after: '0' };
    const rows = await this.results.page(bankId, position, limit + 1);
    const items = rows.slice(0, limit);
    return {
      items: items.map((row) => row.result),
      nextPosition:
        rows.length > limit ? { upper: position.upper, after: items[limit - 1].position } : null,
    };
  }
}
