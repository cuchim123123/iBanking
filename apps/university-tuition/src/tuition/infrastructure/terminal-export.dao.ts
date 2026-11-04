import { Injectable } from '@nestjs/common';
import type { TerminalResult } from '../../../../../packages/contracts/settlement';
import { Postgres } from '../../../../../packages/runtime/postgres';
import type { ExportPosition, TerminalExportReadPort } from '../application/queries/terminal-export.handler';

@Injectable()
export class TerminalExportDao implements TerminalExportReadPort {
  constructor(private readonly db: Postgres) {}

  async upperBound(bankId: string): Promise<string> {
    const [{ upper }] = await this.db.read<{ upper: string }>(
      'SELECT coalesce(max(export_position), 0)::text AS upper FROM confirmation_operations WHERE bank_id = $1', [bankId],
    );
    return upper;
  }

  page(bankId: string, cursor: ExportPosition, size: number) {
    return this.db.read<{ position: string; result: TerminalResult }>(
      `SELECT export_position::text AS position, result FROM confirmation_operations
       WHERE bank_id = $1 AND export_position > $2 AND export_position <= $3
       ORDER BY export_position LIMIT $4`,
      [bankId, cursor.after, cursor.upper, size],
    );
  }
}
