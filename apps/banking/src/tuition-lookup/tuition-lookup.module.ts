import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { TUITION_READ_PORT, type TuitionReadPort } from './application/ports/tuition-read.port';
import { TuitionQueryHandler } from './application/queries/tuition-query.handler';
import { UniversityTuitionClient } from './infrastructure/university-tuition.client';
import { TuitionLookupController } from './interfaces/http/tuition-lookup.controller';

@Module({
  imports: [CustomersModule],
  controllers: [TuitionLookupController],
  providers: [
    UniversityTuitionClient,
    {
      provide: TUITION_READ_PORT,
      useExisting: UniversityTuitionClient,
    },
    {
      provide: TuitionQueryHandler,
      useFactory: (university: TuitionReadPort) => new TuitionQueryHandler(university),
      inject: [TUITION_READ_PORT],
    },
  ],
  exports: [TUITION_READ_PORT, UniversityTuitionClient],
})
export class TuitionLookupModule {}
