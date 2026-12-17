import type { ParticipantReply } from '../../../domain/participant-evidence';

export class ProcessSagaReplyCommand {
  constructor(
    readonly reply: ParticipantReply,
    readonly digest: string,
  ) {}
}
