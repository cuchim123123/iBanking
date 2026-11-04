import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { TuitionQueryHandler } from './application/queries/tuition-query.handler';
import { UniversityTuitionClient } from './infrastructure/university-tuition.client';
import { TuitionLookupController } from './interfaces/http/tuition-lookup.controller';

@Module({
  imports: [CustomersModule],
  controllers: [TuitionLookupController],
  providers: [
    UniversityTuitionClient,
    {
      provide: TuitionQueryHandler,
      useFactory: (university: UniversityTuitionClient) => new TuitionQueryHandler(university),
      inject: [UniversityTuitionClient],
    },
  ],
  exports: [UniversityTuitionClient],
})
export class TuitionLookupModule {}
