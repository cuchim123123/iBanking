import type { OtpChallengeIssuance } from '../shared/otp-challenge-issuance';
import type { ReissueChallengeCommand } from './reissue-challenge.command';

export class ReissueChallengeHandler {
  constructor(private readonly issuance: OtpChallengeIssuance) {}

  execute({ requestKey, eligibleUntil, ...command }: ReissueChallengeCommand) {
    return this.issuance.issue(command, { kind: 'REISSUE', requestKey, eligibleUntil });
  }
}
