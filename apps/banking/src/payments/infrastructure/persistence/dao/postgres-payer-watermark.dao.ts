import { Injectable } from '@nestjs/common';
import { Postgres } from '@ibanking/runtime/postgres';
import type { WritePayerWatermarkPort } from '../../../application/ports/dao/read-model-watermark.port';

@Injectable()
export class PostgresWritePayerWatermarkDao implements WritePayerWatermarkPort {
  constructor(private readonly db: Postgres) {}

  async findLastSeq(payerId: string): Promise<bigint> {
    const [row] = await this.db.read<{ seq: string }>(
      `SELECT last_seq::text AS seq
       FROM payer_watermarks
       WHERE payer_id = $1::uuid`,
      [payerId],
    );
    return row ? BigInt(row.seq) : 0n;
  }
}
