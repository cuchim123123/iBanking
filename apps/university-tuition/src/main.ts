import 'reflect-metadata';
import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { startService, reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig, SERVICE_CONFIG } from '../../../packages/runtime/config';
import { HealthController } from '../../../packages/runtime/health.controller';
import { Postgres } from '../../../packages/runtime/postgres';
import { ApiErrorFilter } from '../../../packages/runtime/http-errors';

import { TuitionController } from './tuition.controller';
import { TuitionLookupHandler } from './application/tuition';
import { ObligationDao } from './infrastructure/obligation.dao';

@Module({})
class UniversityModule {}

async function main(): Promise<void> {
  const config = loadConfig('university');
  await startService({
    module: UniversityModule,
    controllers: [HealthController, TuitionController],
    providers: [
      { provide: SERVICE_CONFIG, useValue: config }, Postgres, ObligationDao,
      {
        provide: TuitionLookupHandler,
        useFactory: (obligations: ObligationDao) => new TuitionLookupHandler(obligations),
        inject: [ObligationDao],
      },
    ],
  }, config, resolve(__dirname, '../../../../apps/university-tuition/migrations'), new ApiErrorFilter('flat'));
}

void main().catch(reportStartupError);
