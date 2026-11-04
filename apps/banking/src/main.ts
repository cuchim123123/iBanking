import 'reflect-metadata';
import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { startService, reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig, SERVICE_CONFIG } from '../../../packages/runtime/config';
import { HealthController } from '../../../packages/runtime/health.controller';
import { Postgres } from '../../../packages/runtime/postgres';
import { UniversityHealthController } from './university-health.controller';
import { UniversityHealthClient } from './university-health.client';

import { CustomerController } from './customer.controller';
import { CustomerQueries, LoginHandler } from './application/customer';
import { TuitionQueryHandler } from './application/tuition';
import { CustomerDao } from './infrastructure/customer.dao';
import { Authentication } from './infrastructure/authentication';
import { UniversityTuitionClient } from './infrastructure/university-tuition.client';

@Module({})
class BankingModule {}

async function main(): Promise<void> {
  const config = loadConfig('banking');
  await startService({
    module: BankingModule,
    controllers: [HealthController, UniversityHealthController, CustomerController],
    providers: [
      { provide: SERVICE_CONFIG, useValue: config },
      Postgres, UniversityHealthClient, CustomerDao, Authentication, UniversityTuitionClient,
      {
        provide: LoginHandler,
        useFactory: (customers: CustomerDao, auth: Authentication) => new LoginHandler(customers, auth),
        inject: [CustomerDao, Authentication],
      },
      {
        provide: CustomerQueries,
        useFactory: (customers: CustomerDao) => new CustomerQueries(customers),
        inject: [CustomerDao],
      },
      {
        provide: TuitionQueryHandler,
        useFactory: (university: UniversityTuitionClient) => new TuitionQueryHandler(university),
        inject: [UniversityTuitionClient],
      },
    ],
  }, config, resolve(__dirname, '../../../../apps/banking/migrations'));
}

void main().catch(reportStartupError);
