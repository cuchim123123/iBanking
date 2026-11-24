import { Injectable } from '@nestjs/common';
import { terminalSchema, type TerminalResult } from '@ibanking/contracts/settlement';
import { PrismaService } from '../../../../database/prisma.service';
import type {
  ExportPosition,
  TerminalExportReadPort,
} from '../../../application/ports/dao/terminal-export.dao.port';

@Injectable()
export class PrismaTerminalExportDao implements TerminalExportReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async upperBound(bankId: string): Promise<string> {
    const aggregate = await this.prisma.confirmationOperation.aggregate({
      where: {
        bankId,
        exportPosition: { not: null },
      },
      _max: { exportPosition: true },
    });
    return (aggregate._max.exportPosition ?? 0n).toString();
  }

  async page(
    bankId: string,
    cursor: ExportPosition,
    size: number,
  ): Promise<Array<{ position: string; result: TerminalResult }>> {
    const rows = await this.prisma.confirmationOperation.findMany({
      where: {
        bankId,
        exportPosition: {
          gt: BigInt(cursor.after),
          lte: BigInt(cursor.upper),
        },
      },
      orderBy: { exportPosition: 'asc' },
      take: size,
      select: {
        exportPosition: true,
        result: true,
      },
    });

    return rows.map((row) => ({
      position: row.exportPosition ? row.exportPosition.toString() : '0',
      result: terminalSchema.parse(row.result),
    }));
  }
}
