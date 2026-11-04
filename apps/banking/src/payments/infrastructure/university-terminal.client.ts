import { terminalPageSchema } from '../../../../../packages/contracts/settlement';
import type { BankingConfig } from '../../../../../packages/runtime/config';
import type { UniversityTerminalExportPort } from '../application/commands/reconcile-terminals/reconcile-terminals.handler';

export class UniversityTerminalClient implements UniversityTerminalExportPort {
  constructor(private readonly config: BankingConfig) {}

  async read(cursor: string | null) {
    const url = new URL(`/v1/banks/${encodeURIComponent(this.config.PARTNER_BANK_ID)}/tuition-confirmations`,
      this.config.UNIVERSITY_BASE_URL);
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${this.config.BANK_PARTNER_TOKEN}` },
      redirect: 'error', signal: AbortSignal.timeout(this.config.UNIVERSITY_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('University export returned HTTP ' + response.status);
    }
    return terminalPageSchema.parse(await response.json());
  }
}
