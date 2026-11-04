import 'reflect-metadata';
import { resolve } from 'node:path';
import { startService, reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig } from '../../../packages/runtime/config';
import { ApiErrorFilter } from '../../../packages/runtime/http-errors';
import { UniversityAppModule } from './app.module';

async function main(): Promise<void> {
  const config = loadConfig('university');
  await startService(UniversityAppModule.register(config), config,
    resolve(__dirname, '../../../../apps/university-tuition/migrations'), new ApiErrorFilter('flat'));
}

void main().catch(reportStartupError);
