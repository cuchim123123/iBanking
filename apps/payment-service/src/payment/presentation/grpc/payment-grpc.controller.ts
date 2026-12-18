import { terminalSchema } from '@ibanking/contracts/settlement';
import { z } from 'zod';
import { RecoverUniversityOutcomeCommand } from '../../application/commands/recover-university-outcome/recover-university-outcome.command';
import { RecoverUniversityOutcomeHandler } from '../../application/commands/recover-university-outcome/recover-university-outcome.handler';
import { Inject, Injectable, Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  RecoverUniversityOutcomeRequest,
  RecoverUniversityOutcomeResponse,
} from '@ibanking/contracts';

const recoveryRequest = z.object({
  payment_id: z.uuid().transform((value) => value.toLowerCase()),
  exported_terminal: z
    .string()
    .max(2048)
    .transform((json, ctx) => {
      try {
        return JSON.parse(json) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Invalid exported terminal JSON' });
        return z.NEVER;
      }
    })
    .pipe(terminalSchema)
    .or(z.literal('').transform(() => undefined))
    .optional(),
  operator_redrive: z.boolean().optional(),
});

@Injectable()
export class PaymentGrpcController {
  private readonly logger = new Logger(PaymentGrpcController.name);

  constructor(
    @Inject(RecoverUniversityOutcomeHandler)
    private readonly recoverOutcome: Pick<RecoverUniversityOutcomeHandler, 'execute'>,
  ) {}

  async recoverUniversityOutcome(
    call: grpc.ServerUnaryCall<RecoverUniversityOutcomeRequest, RecoverUniversityOutcomeResponse>,
    callback: grpc.sendUnaryData<RecoverUniversityOutcomeResponse>,
  ): Promise<void> {
    const parsed = recoveryRequest.safeParse(call.request);
    if (
      !parsed.success ||
      Boolean(parsed.data.operator_redrive) === Boolean(parsed.data.exported_terminal)
    ) {
      callback({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'Invalid University recovery request',
      });
      return;
    }
    try {
      const request = parsed.data;
      const command = new RecoverUniversityOutcomeCommand(
        request.payment_id,
        request.operator_redrive
          ? { kind: 'OPERATOR' }
          : { kind: 'EXPORT', evidence: request.exported_terminal! },
      );
      callback(null, { result: await this.recoverOutcome.execute(command) });
    } catch (error) {
      this.logger.warn('University outcome recovery failed: ' + (error as Error).message);
      callback({
        code: grpc.status.UNAVAILABLE,
        message: 'University outcome recovery unavailable',
      });
    }
  }
}
