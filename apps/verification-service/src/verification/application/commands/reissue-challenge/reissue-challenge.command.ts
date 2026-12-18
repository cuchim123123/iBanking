import type { CreateChallengeCommand } from '../create-challenge/create-challenge.command';

export interface ReissueChallengeCommand extends CreateChallengeCommand {
  readonly eligibleUntil?: Date;
  readonly requestKey?: string;
}
