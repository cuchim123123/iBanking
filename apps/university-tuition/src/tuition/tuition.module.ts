import { Module } from '@nestjs/common';
import { TuitionLookupHandler } from './application/queries/tuition-lookup.handler';
import { ObligationDao } from './infrastructure/obligation.dao';
import { TuitionController } from './interfaces/http/tuition.controller';

@Module({
  controllers: [TuitionController],
  providers: [
    ObligationDao,
    {
      provide: TuitionLookupHandler,
      useFactory: (obligations: ObligationDao) => new TuitionLookupHandler(obligations),
      inject: [ObligationDao],
    },
  ],
})
export class TuitionModule {}
