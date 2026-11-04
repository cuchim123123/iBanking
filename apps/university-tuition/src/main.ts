import 'reflect-metadata';
import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { startService, reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig, SERVICE_CONFIG } from '../../../packages/runtime/config';
import { HealthController } from '../../../packages/runtime/health.controller';
import { Postgres } from '../../../packages/runtime/postgres';

@Module({})
class UniversityModule {}

async function main(): Promise<void> {
  const config = loadConfig('university');
  await startService({
    module: UniversityModule,
    controllers: [HealthController],
    providers: [{ provide: SERVICE_CONFIG, useValue: config }, Postgres],
  }, config, resolve(__dirname, '../../../../apps/university-tuition/migrations'));
}

void main().catch(reportStartupError);
