import type { OtpChallengeIssuance } from '../shared/otp-challenge-issuance';
import type { CreateChallengeCommand } from './create-challenge.command';

export class CreateChallengeHandler {
  constructor(private readonly issuance: OtpChallengeIssuance) {}

  execute(command: CreateChallengeCommand) {
    return this.issuance.issue(command, { kind: 'CREATE' });
  }
}
