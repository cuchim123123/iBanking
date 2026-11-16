import 'reflect-metadata';
import { resolve } from 'node:path';
import { reportStartupError, startService } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { ApiErrorFilter } from '@ibanking/runtime/http-errors';
import { StudentAppModule } from './app.module';

async function main(): Promise<void> {
  const config = loadConfig('student');
  await startService(
    StudentAppModule.register(config),
    config,
    resolve(__dirname, '../../../../apps/student-management/migrations'),
    new ApiErrorFilter('flat'),
  );
}

void main().catch(reportStartupError);
