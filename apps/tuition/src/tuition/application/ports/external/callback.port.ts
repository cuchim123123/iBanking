import type { TerminalResult } from '@ibanking/contracts/settlement';

export const CALLBACK_PORT = Symbol('CALLBACK_PORT');

export interface CallbackPort {
  deliver(message: { eventId: string; result: TerminalResult }): Promise<void>;
}
