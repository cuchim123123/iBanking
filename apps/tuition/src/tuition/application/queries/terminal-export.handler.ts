import type { ExportPosition, TerminalExportReadPort } from '../ports/dao/terminal-export.dao.port';

export type { ExportPosition, TerminalExportReadPort };

export class TerminalExportHandler {
  constructor(private readonly results: TerminalExportReadPort) {}

  async execute(bankId: string, cursor: ExportPosition | null, limit: number, incremental = false) {
    const after = cursor?.after ?? '0';
    const renew = !cursor || (incremental && cursor.upper === cursor.after);
    const upper = renew ? await this.results.upperBound(bankId) : cursor.upper;
    if (BigInt(after) > BigInt(upper)) throw new Error('University export moved behind its cursor');
    const position = { upper, after };
    const rows = await this.results.page(bankId, position, limit + 1);
    const items = rows.slice(0, limit);
    const nextPosition = rows.length > limit ? { upper, after: items[limit - 1].position } : null;
    return {
      items: items.map((row) => row.result),
      nextPosition,
      resumePosition: nextPosition ?? { upper, after: upper },
    };
  }
}
