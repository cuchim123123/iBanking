import {
  submissionSchema,
  terminalSchema,
  type Submission,
  type TerminalResult,
} from '@ibanking/contracts/settlement';

export function parseTerminalResult(raw: unknown): TerminalResult | null {
  if (raw === null || raw === undefined) return null;
  const parsed = terminalSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Corrupted terminal result in confirmation_operations');
  }
  return parsed.data;
}

export function parseEnvelope(raw: unknown): Submission {
  const parsed = submissionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Corrupted request_envelope in confirmation_operations');
  }
  return parsed.data;
}
