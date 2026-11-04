import 'reflect-metadata';
import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { startService, reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig, SERVICE_CONFIG } from '../../../packages/runtime/config';
import { HealthController } from '../../../packages/runtime/health.controller';
import { Postgres } from '../../../packages/runtime/postgres';
import { UniversityHealthController } from './university-health.controller';
import { UniversityHealthClient } from './university-health.client';

@Module({})
class BankingModule {}

async function main(): Promise<void> {
  const config = loadConfig('banking');
  await startService({
    module: BankingModule,
    controllers: [HealthController, UniversityHealthController],
    providers: [{ provide: SERVICE_CONFIG, useValue: config }, Postgres, UniversityHealthClient],
  }, config, resolve(__dirname, '../../../../apps/banking/migrations'));
}

void main().catch(reportStartupError);
