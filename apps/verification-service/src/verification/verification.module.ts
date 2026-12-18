import { OtpChallengeIssuance } from './application/commands/shared/otp-challenge-issuance';
import { ReissueChallengeHandler } from './application/commands/reissue-challenge/reissue-challenge.handler';
import { NodeOtpCryptography } from './infrastructure/crypto/node-otp-cryptography.adapter';
import { Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { SERVICE_CONFIG, type VerificationConfig } from '@ibanking/runtime/config';
import type { RedisClient } from '@ibanking/runtime/redis';
import {
  OTP_CHALLENGE_STORE_PORT,
  type OtpChallengeStorePort,
} from './application/ports/otp-challenge-store.port';
import {
  VERIFICATION_UNIT_OF_WORK_PORT,
  type VerificationUnitOfWorkPort,
} from './application/ports/verification-unit-of-work.port';
import { ClaimOtpDeliveryHandler } from './application/commands/claim-otp-delivery/claim-otp-delivery.handler';
import { CreateChallengeHandler } from './application/commands/create-challenge/create-challenge.handler';
import { VerifyChallengeHandler } from './application/commands/verify-challenge/verify-challenge.handler';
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
          provide: NodeOtpCryptography,
          useFactory: () => new NodeOtpCryptography(options.otpKey),
        },
        {
          provide: OTP_CHALLENGE_STORE_PORT,
          useFactory: () => new RedisOtpChallengeAdapter(options.redis),
        },
        {
          provide: VERIFICATION_UNIT_OF_WORK_PORT,
          useFactory: () => new PostgresVerificationUnitOfWork(options.pool),
        },
        {
          provide: OtpChallengeIssuance,
          useFactory: (
            store: OtpChallengeStorePort,
            uow: VerificationUnitOfWorkPort,
            cryptography: NodeOtpCryptography,
          ) => new OtpChallengeIssuance(store, uow, cryptography, options.config?.OTP_TTL_SECONDS),
          inject: [OTP_CHALLENGE_STORE_PORT, VERIFICATION_UNIT_OF_WORK_PORT, NodeOtpCryptography],
        },
        {
          provide: CreateChallengeHandler,
          useFactory: (issuance: OtpChallengeIssuance) => new CreateChallengeHandler(issuance),
          inject: [OtpChallengeIssuance],
        },
        {
          provide: ReissueChallengeHandler,
          useFactory: (issuance: OtpChallengeIssuance) => new ReissueChallengeHandler(issuance),
          inject: [OtpChallengeIssuance],
        },
        {
          provide: VerifyChallengeHandler,
          useFactory: (
            store: OtpChallengeStorePort,
            uow: VerificationUnitOfWorkPort,
            cryptography: NodeOtpCryptography,
          ) =>
            new VerifyChallengeHandler(
              store,
              uow,
              cryptography,
              options.config?.OTP_ATTEMPT_LIMIT ?? 5,
              options.config?.OTP_VERIFY_LEASE_MS ?? 5_000,
            ),
          inject: [OTP_CHALLENGE_STORE_PORT, VERIFICATION_UNIT_OF_WORK_PORT, NodeOtpCryptography],
        },
        {
          provide: ClaimOtpDeliveryHandler,
          useFactory: (
            store: OtpChallengeStorePort,
            uow: VerificationUnitOfWorkPort,
            cryptography: NodeOtpCryptography,
          ) =>
            new ClaimOtpDeliveryHandler(
              store,
              uow,
              cryptography,
              options.config?.OTP_CLAIM_LEASE_MS ?? 10_000,
            ),
          inject: [OTP_CHALLENGE_STORE_PORT, VERIFICATION_UNIT_OF_WORK_PORT, NodeOtpCryptography],
        },
        {
          provide: VerificationGrpcController,
          useFactory: (
            createHandler: CreateChallengeHandler,
            reissueHandler: ReissueChallengeHandler,
            verifyHandler: VerifyChallengeHandler,
            claimHandler: ClaimOtpDeliveryHandler,
          ) => {
            return new VerificationGrpcController(
              createHandler,
              reissueHandler,
              verifyHandler,
              claimHandler,
            );
          },
          inject: [
            CreateChallengeHandler,
            ReissueChallengeHandler,
            VerifyChallengeHandler,
            ClaimOtpDeliveryHandler,
          ],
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
