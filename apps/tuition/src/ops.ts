import { reportStartupError } from '@ibanking/runtime/bootstrap';
import { loadConfig } from '@ibanking/runtime/config';
import { runOperations } from '@ibanking/runtime/operations-cli';

async function main() {
  await runOperations(loadConfig('tuition'), 'work');
}

void main().catch(reportStartupError);
