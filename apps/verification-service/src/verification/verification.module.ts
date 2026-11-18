import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { VERIFICATION_UNIT_OF_WORK_PORT } from './application/ports/verification-unit-of-work.port';
import { ClaimOtpDeliveryHandler } from './application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from './application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from './application/commands/verify-challenge.handler';
import { PostgresVerificationUnitOfWork } from './infrastructure/persistence/postgres-verification.unit-of-work';
import { VerificationGrpcController } from './presentation/grpc/verification-grpc.controller';

export interface VerificationModuleOptions {
  pool: Pool;
  otpKey: string;
}

@Module({})
export class VerificationModule {
  static register(options: VerificationModuleOptions): DynamicModule {
    return {
      module: VerificationModule,
      providers: [
        {
          provide: Pool,
          useValue: options.pool,
        },
        {
          provide: 'OTP_KEY',
          useValue: options.otpKey,
        },
        {
          provide: VERIFICATION_UNIT_OF_WORK_PORT,
          useFactory: () => new PostgresVerificationUnitOfWork(options.pool),
        },
        CreateChallengeHandler,
        VerifyChallengeHandler,
        ClaimOtpDeliveryHandler,
        {
          provide: VerificationGrpcController,
          useFactory: (
            createHandler: CreateChallengeHandler,
            verifyHandler: VerifyChallengeHandler,
            claimHandler: ClaimOtpDeliveryHandler,
          ) => {
            return new VerificationGrpcController(
              createHandler,
              verifyHandler,
              claimHandler,
              options.otpKey,
            );
          },
          inject: [CreateChallengeHandler, VerifyChallengeHandler, ClaimOtpDeliveryHandler],
        },
      ],
      exports: [
        CreateChallengeHandler,
        VerifyChallengeHandler,
        ClaimOtpDeliveryHandler,
        VerificationGrpcController,
      ],
    };
  }
}
