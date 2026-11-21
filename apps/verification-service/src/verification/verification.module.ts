import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { SERVICE_CONFIG, type VerificationConfig } from '@ibanking/runtime/config';
import {
  VERIFICATION_UNIT_OF_WORK_PORT,
  type VerificationUnitOfWorkPort,
} from './application/ports/verification-unit-of-work.port';
import { ClaimOtpDeliveryHandler } from './application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from './application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from './application/commands/verify-challenge.handler';
import { PostgresVerificationUnitOfWork } from './infrastructure/persistence/postgres-verification.unit-of-work';
import { VerificationGrpcController } from './presentation/grpc/verification-grpc.controller';

export interface VerificationModuleOptions {
  pool: Pool;
  otpKey: string;
  config?: VerificationConfig;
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
        ...(options.config
          ? [
              {
                provide: SERVICE_CONFIG,
                useValue: options.config,
              },
            ]
          : []),
        {
          provide: 'OTP_KEY',
          useValue: options.otpKey,
        },
        {
          provide: VERIFICATION_UNIT_OF_WORK_PORT,
          useFactory: () => new PostgresVerificationUnitOfWork(options.pool),
        },
        {
          provide: CreateChallengeHandler,
          useFactory: (uow: VerificationUnitOfWorkPort) => new CreateChallengeHandler(uow),
          inject: [VERIFICATION_UNIT_OF_WORK_PORT],
        },
        {
          provide: VerifyChallengeHandler,
          useFactory: (uow: VerificationUnitOfWorkPort) => new VerifyChallengeHandler(uow),
          inject: [VERIFICATION_UNIT_OF_WORK_PORT],
        },
        {
          provide: ClaimOtpDeliveryHandler,
          useFactory: (uow: VerificationUnitOfWorkPort) => new ClaimOtpDeliveryHandler(uow),
          inject: [VERIFICATION_UNIT_OF_WORK_PORT],
        },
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
              options.config?.OTP_ATTEMPT_LIMIT ?? 3,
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
