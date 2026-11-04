import 'reflect-metadata';
import { resolve } from 'node:path';
import { startService, reportStartupError } from '../../../packages/runtime/bootstrap';
import { loadConfig } from '../../../packages/runtime/config';
import { BankingAppModule } from './app.module';

async function main(): Promise<void> {
  const config = loadConfig('banking');
  await startService(BankingAppModule.register(config), config,
    resolve(__dirname, '../../../../apps/banking/migrations'));
}

void main().catch(reportStartupError);
