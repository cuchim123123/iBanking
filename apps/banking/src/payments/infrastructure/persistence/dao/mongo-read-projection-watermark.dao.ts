import { Injectable } from '@nestjs/common';
import { ReadConcern, ReadPreference } from 'mongodb';
import {
  bsonLongToBigInt,
  MONGO_COLLECTIONS,
  MongoReadService,
  type PayerProjectionWatermarkDocument,
} from '../../../../database/mongo-read.service';
import type {
  ReadProjectionWatermarkPort,
  ReadProjectionWatermarkSnapshot,
} from '../../../application/ports/dao/read-model-watermark.port';

@Injectable()
export class MongoReadProjectionWatermarkDao implements ReadProjectionWatermarkPort {
  constructor(private readonly mongoRead: MongoReadService) {}

  isAvailable(): boolean {
    return this.mongoRead.isConfigured();
  }

  async findWatermark(payerId: string): Promise<ReadProjectionWatermarkSnapshot | null> {
    await this.mongoRead.ensureConnected();
    const row = await this.mongoRead
      .collection<PayerProjectionWatermarkDocument>(MONGO_COLLECTIONS.PAYER_WATERMARKS)
      .findOne(
        { _id: payerId },
        {
          readPreference: ReadPreference.primary,
          readConcern: new ReadConcern('majority'),
        },
      );
    if (!row) return null;
    return {
      maxContiguousSeq: bsonLongToBigInt(row.maxContiguousSeq),
      generation: row.generation,
    };
  }
}
