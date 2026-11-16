import 'reflect-metadata';
import { resolve } from 'node:path';
import { reportStartupError, startService } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { ApiErrorFilter } from '@ibanking/runtime/http-errors';
import { TuitionAppModule } from './app.module';

async function main(): Promise<void> {
  const config = loadConfig('tuition');
  await startService(
    TuitionAppModule.register(config),
    config,
    resolve(__dirname, '../../../../apps/tuition/migrations'),
    new ApiErrorFilter('flat'),
  );
}

void main().catch(reportStartupError);
