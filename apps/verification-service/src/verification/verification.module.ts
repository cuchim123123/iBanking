import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { SERVICE_CONFIG, type VerificationConfig } from '@ibanking/runtime/config';
import type { RedisClient } from '@ibanking/runtime/redis';
import {
  OTP_CHALLENGE_STORE_PORT,
  type OtpChallengeStorePort,
} from './application/ports/otp-challenge-store.port';
import {
  OTP_VERIFICATION_EVIDENCE_PORT,
  type OtpVerificationEvidencePort,
} from './application/ports/otp-verification-evidence.port';
import {
  VERIFICATION_UNIT_OF_WORK_PORT,
  type VerificationUnitOfWorkPort,
} from './application/ports/verification-unit-of-work.port';
import { ClaimOtpDeliveryHandler } from './application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from './application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from './application/commands/verify-challenge.handler';
import { PostgresVerificationEvidenceRepository } from './infrastructure/persistence/postgres-verification-evidence.repository';
import { PostgresVerificationUnitOfWork } from './infrastructure/persistence/postgres-verification.unit-of-work';
import { RedisOtpChallengeAdapter } from './infrastructure/redis/redis-otp-challenge.adapter';
import { VerificationGrpcController } from './presentation/grpc/verification-grpc.controller';

export interface VerificationModuleOptions {
  pool: Pool;
  redis: RedisClient;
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
          provide: OTP_CHALLENGE_STORE_PORT,
          useFactory: () => new RedisOtpChallengeAdapter(options.redis),
        },
        {
          provide: OTP_VERIFICATION_EVIDENCE_PORT,
          useFactory: () => new PostgresVerificationEvidenceRepository(options.pool),
        },
        {
          provide: VERIFICATION_UNIT_OF_WORK_PORT,
          useFactory: () => new PostgresVerificationUnitOfWork(options.pool),
        },
        {
          provide: CreateChallengeHandler,
          useFactory: (
            store: OtpChallengeStorePort,
            evidenceRepo: OtpVerificationEvidencePort,
            uow: VerificationUnitOfWorkPort,
          ) =>
            new CreateChallengeHandler(
              store,
              evidenceRepo,
              uow,
              options.otpKey,
              options.config?.OTP_TTL_SECONDS ?? 300,
              options.config?.OTP_ATTEMPT_LIMIT ?? 5,
            ),
          inject: [
            OTP_CHALLENGE_STORE_PORT,
            OTP_VERIFICATION_EVIDENCE_PORT,
            VERIFICATION_UNIT_OF_WORK_PORT,
          ],
        },
        {
          provide: VerifyChallengeHandler,
          useFactory: (
            store: OtpChallengeStorePort,
            evidenceRepo: OtpVerificationEvidencePort,
            uow: VerificationUnitOfWorkPort,
          ) =>
            new VerifyChallengeHandler(
              store,
              evidenceRepo,
              uow,
              options.otpKey,
              options.config?.OTP_ATTEMPT_LIMIT ?? 5,
              options.config?.OTP_VERIFY_LEASE_MS ?? 5_000,
            ),
          inject: [
            OTP_CHALLENGE_STORE_PORT,
            OTP_VERIFICATION_EVIDENCE_PORT,
            VERIFICATION_UNIT_OF_WORK_PORT,
          ],
        },
        {
          provide: ClaimOtpDeliveryHandler,
          useFactory: (store: OtpChallengeStorePort, evidenceRepo: OtpVerificationEvidencePort) =>
            new ClaimOtpDeliveryHandler(
              store,
              evidenceRepo,
              options.otpKey,
              options.config?.OTP_CLAIM_LEASE_MS ?? 10_000,
            ),
          inject: [OTP_CHALLENGE_STORE_PORT, OTP_VERIFICATION_EVIDENCE_PORT],
        },
        {
          provide: VerificationGrpcController,
          useFactory: (
            createHandler: CreateChallengeHandler,
            verifyHandler: VerifyChallengeHandler,
            claimHandler: ClaimOtpDeliveryHandler,
          ) => {
            return new VerificationGrpcController(createHandler, verifyHandler, claimHandler);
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
