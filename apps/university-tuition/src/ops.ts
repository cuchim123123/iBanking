import { loadConfig } from '@ibanking/runtime/config';
import { runOperations } from '@ibanking/runtime/operations-cli';
import { reportStartupError } from '@ibanking/runtime/bootstrap';

async function main() {
  await runOperations(loadConfig('university'), 'work');
}

void main().catch(reportStartupError);
