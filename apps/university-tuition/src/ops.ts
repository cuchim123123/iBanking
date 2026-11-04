import { loadConfig } from '../../../packages/runtime/config';
import { runOperations } from '../../../packages/runtime/operations-cli';
import { reportStartupError } from '../../../packages/runtime/bootstrap';

async function main() {
  await runOperations(loadConfig('university'), 'work');
}

void main().catch(reportStartupError);
