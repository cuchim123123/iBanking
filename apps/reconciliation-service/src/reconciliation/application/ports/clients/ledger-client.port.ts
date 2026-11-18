import type { GetJournalResponse } from '@ibanking/contracts/grpc';

export const LEDGER_CLIENT_PORT = Symbol('LEDGER_CLIENT_PORT');

export interface LedgerClientPort {
  getJournal(paymentId: string): Promise<GetJournalResponse | null>;
}
