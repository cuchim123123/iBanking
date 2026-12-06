import { Logger, Module, type DynamicModule } from '@nestjs/common';
import { Pool } from 'pg';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { SERVICE_CONFIG, type AccountConfig } from '@ibanking/runtime/config';
import {
  HEALTH_READINESS_CHECK,
  ServiceHealthController,
} from '@ibanking/runtime/health.controller';
import { pingRedis, type RedisClient } from '@ibanking/runtime/redis';
import { ClearCustomerAccountsHandler } from './application/commands/clear-customer-accounts/clear-customer-accounts.handler';
import { CreateCustomerAccountHandler } from './application/commands/create-customer-account/create-customer-account.handler';
import { DeleteCustomerAccountHandler } from './application/commands/delete-customer-account/delete-customer-account.handler';
import { LoginHandler } from './application/commands/login/login.handler';
import { UpdateCustomerAccountHandler } from './application/commands/update-customer-account/update-customer-account.handler';
import { CaptureReservationHandler } from './application/commands/capture-reservation/capture-reservation.handler';
import { ProcessAccountSagaCommandHandler } from './application/commands/process-saga-command/process-account-saga-command.handler';
import { ReleaseReservationHandler } from './application/commands/release-reservation/release-reservation.handler';
import { ReserveFundsHandler } from './application/commands/reserve-funds/reserve-funds.handler';
import {
  ACCOUNT_OPERATION_REPOSITORY_PORT,
  ACCOUNT_OUTBOX_PORT,
  ACCOUNT_REPOSITORY_PORT,
  ACCOUNT_UNIT_OF_WORK_PORT,
  AUTHENTICATION_PORT,
  CONSUMER_INBOX_PORT,
  CUSTOMER_ACCOUNT_READ_PORT,
  CUSTOMER_REPOSITORY_PORT,
  LOGIN_RATE_LIMITER_PORT,
  PASSWORD_HASHER_PORT,
  RESERVATION_READ_PORT,
} from './application/ports/account.ports';
import { ListCustomerAccountsHandler } from './application/queries/list-customer-accounts/list-customer-accounts.handler';
import { CustomerQueries } from './application/queries/customer/customer.queries';
import { GetReservationHandler } from './application/queries/get-reservation/get-reservation.handler';
import { GetWalletHandler } from './application/queries/get-wallet/get-wallet.handler';
import { PostgresAccountOperationRepository } from './infrastructure/persistence/postgres-account-operation.repository';
import { PostgresAccountOutboxRepository } from './infrastructure/persistence/postgres-account-outbox.repository';
import { PostgresAccountRepository } from './infrastructure/persistence/postgres-account.repository';
import { PostgresAccountUnitOfWork } from './infrastructure/persistence/postgres-account.unit-of-work';
import { PostgresConsumerInboxRepository } from './infrastructure/persistence/postgres-consumer-inbox.repository';
import { PostgresCustomerAccountDao } from './infrastructure/persistence/postgres-customer-account.dao';
import { PostgresCustomerRepository } from './infrastructure/persistence/postgres-customer.repository';
import { RedisLoginRateLimiterAdapter } from './infrastructure/rate-limit/redis-login-rate-limiter.adapter';
import { JwtAuthenticationAdapter } from './infrastructure/security/jwt-authentication.adapter';
import { ScryptPasswordHasher } from './infrastructure/security/scrypt-password-hasher';
import { AccountGrpcController } from './presentation/grpc/account-grpc.controller';
import { CustomerAdminController } from './presentation/http/customer-admin.controller';
import { CustomerController } from './presentation/http/customer.controller';
import { JwtAuthGuard } from './presentation/http/jwt-auth.guard';
import { LoginRateLimiter } from './presentation/http/login-rate-limiter';
import { AccountCommandConsumer } from './presentation/messaging/account-command.consumer';

export interface AccountModuleOptions {
  pool: Pool;
  redis?: RedisClient;
  config: AccountConfig;
}

@Module({})
export class AccountModule {
  static register(options: AccountModuleOptions): DynamicModule {
    const rateLimiterLogger = new Logger('AccountRateLimiter');
    return {
      module: AccountModule,
      controllers: [CustomerController, CustomerAdminController, ServiceHealthController],
      providers: [
        {
          provide: Pool,
          useValue: options.pool,
        },
        {
          provide: SERVICE_CONFIG,
          useValue: options.config,
        },
        {
          provide: HEALTH_READINESS_CHECK,
          useValue: async () => {
            await options.pool.query('SELECT 1');
            if (options.redis) {
              await pingRedis(options.redis);
            }
          },
        },
        {
          provide: ACCOUNT_UNIT_OF_WORK_PORT,
          useFactory: () => new PostgresAccountUnitOfWork(options.pool),
        },
        {
          provide: ACCOUNT_REPOSITORY_PORT,
          useFactory: () => new PostgresAccountRepository(options.pool),
        },
        {
          provide: RESERVATION_READ_PORT,
          useExisting: ACCOUNT_REPOSITORY_PORT,
        },
        {
          provide: CUSTOMER_REPOSITORY_PORT,
          useFactory: () => new PostgresCustomerRepository(options.pool),
        },
        {
          provide: CUSTOMER_ACCOUNT_READ_PORT,
          useFactory: () => new PostgresCustomerAccountDao(options.pool),
        },
        {
          provide: ACCOUNT_OPERATION_REPOSITORY_PORT,
          useClass: PostgresAccountOperationRepository,
        },
        {
          provide: ACCOUNT_OUTBOX_PORT,
          useClass: PostgresAccountOutboxRepository,
        },
        {
          provide: CONSUMER_INBOX_PORT,
          useFactory: () => new PostgresConsumerInboxRepository(options.pool),
        },
        {
          provide: PASSWORD_HASHER_PORT,
          useClass: ScryptPasswordHasher,
        },
        {
          provide: AUTHENTICATION_PORT,
          useClass: JwtAuthenticationAdapter,
        },
        JwtAuthGuard,
        AdminAuthGuard,
        {
          provide: LOGIN_RATE_LIMITER_PORT,
          useFactory: () =>
            options.redis
              ? new RedisLoginRateLimiterAdapter(
                  options.redis,
                  options.config.LOGIN_RATE_LIMIT_WINDOW_MS,
                  options.config.LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
                  rateLimiterLogger,
                )
              : new LoginRateLimiter({
                  windowMs: options.config.LOGIN_RATE_LIMIT_WINDOW_MS,
                  maxAttempts: options.config.LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
                }),
        },
        // Handlers
        {
          provide: ReserveFundsHandler,
          useFactory: (uow, accounts, operations, outbox) =>
            new ReserveFundsHandler(uow, accounts, operations, outbox),
          inject: [
            ACCOUNT_UNIT_OF_WORK_PORT,
            ACCOUNT_REPOSITORY_PORT,
            ACCOUNT_OPERATION_REPOSITORY_PORT,
            ACCOUNT_OUTBOX_PORT,
          ],
        },
        {
          provide: CaptureReservationHandler,
          useFactory: (uow, accounts, operations, outbox) =>
            new CaptureReservationHandler(uow, accounts, operations, outbox),
          inject: [
            ACCOUNT_UNIT_OF_WORK_PORT,
            ACCOUNT_REPOSITORY_PORT,
            ACCOUNT_OPERATION_REPOSITORY_PORT,
            ACCOUNT_OUTBOX_PORT,
          ],
        },
        {
          provide: ReleaseReservationHandler,
          useFactory: (uow, accounts, operations, outbox) =>
            new ReleaseReservationHandler(uow, accounts, operations, outbox),
          inject: [
            ACCOUNT_UNIT_OF_WORK_PORT,
            ACCOUNT_REPOSITORY_PORT,
            ACCOUNT_OPERATION_REPOSITORY_PORT,
            ACCOUNT_OUTBOX_PORT,
          ],
        },
        {
          provide: GetReservationHandler,
          useFactory: (reservations) => new GetReservationHandler(reservations),
          inject: [RESERVATION_READ_PORT],
        },
        {
          provide: GetWalletHandler,
          useFactory: (customerAccounts) => new GetWalletHandler(customerAccounts),
          inject: [CUSTOMER_ACCOUNT_READ_PORT],
        },
        {
          provide: LoginHandler,
          useFactory: (customers, auth, hasher) => new LoginHandler(customers, auth, hasher),
          inject: [CUSTOMER_REPOSITORY_PORT, AUTHENTICATION_PORT, PASSWORD_HASHER_PORT],
        },
        {
          provide: CreateCustomerAccountHandler,
          useFactory: (uow, customers, accounts, hasher, outbox) =>
            new CreateCustomerAccountHandler(uow, customers, accounts, hasher, outbox),
          inject: [
            ACCOUNT_UNIT_OF_WORK_PORT,
            CUSTOMER_REPOSITORY_PORT,
            ACCOUNT_REPOSITORY_PORT,
            PASSWORD_HASHER_PORT,
            ACCOUNT_OUTBOX_PORT,
          ],
        },
        {
          provide: UpdateCustomerAccountHandler,
          useFactory: (uow, customers, accounts, outbox, operations) =>
            new UpdateCustomerAccountHandler(
              uow,
              customers,
              accounts,
              outbox,
              operations,
              options.config.FIXTURE_ADMIN_ENABLED && options.config.NODE_ENV !== 'production',
            ),
          inject: [
            ACCOUNT_UNIT_OF_WORK_PORT,
            CUSTOMER_REPOSITORY_PORT,
            ACCOUNT_REPOSITORY_PORT,
            ACCOUNT_OUTBOX_PORT,
            ACCOUNT_OPERATION_REPOSITORY_PORT,
          ],
        },
        {
          provide: DeleteCustomerAccountHandler,
          useFactory: (uow, customers) =>
            new DeleteCustomerAccountHandler(
              uow,
              customers,
              options.config.FIXTURE_ADMIN_ENABLED && options.config.NODE_ENV !== 'production',
            ),
          inject: [ACCOUNT_UNIT_OF_WORK_PORT, CUSTOMER_REPOSITORY_PORT],
        },
        {
          provide: ClearCustomerAccountsHandler,
          useFactory: (uow, customers) =>
            new ClearCustomerAccountsHandler(
              uow,
              customers,
              options.config.FIXTURE_ADMIN_ENABLED && options.config.NODE_ENV !== 'production',
            ),
          inject: [ACCOUNT_UNIT_OF_WORK_PORT, CUSTOMER_REPOSITORY_PORT],
        },
        {
          provide: ProcessAccountSagaCommandHandler,
          useFactory: (uow, outbox, inbox, reserve, capture, release) =>
            new ProcessAccountSagaCommandHandler(uow, outbox, inbox, reserve, capture, release),
          inject: [
            ACCOUNT_UNIT_OF_WORK_PORT,
            ACCOUNT_OUTBOX_PORT,
            CONSUMER_INBOX_PORT,
            ReserveFundsHandler,
            CaptureReservationHandler,
            ReleaseReservationHandler,
          ],
        },
        {
          provide: ListCustomerAccountsHandler,
          useFactory: (customerAccounts) => new ListCustomerAccountsHandler(customerAccounts),
          inject: [CUSTOMER_ACCOUNT_READ_PORT],
        },
        {
          provide: CustomerQueries,
          useFactory: (customers, accounts) => new CustomerQueries(customers, accounts),
          inject: [CUSTOMER_REPOSITORY_PORT, ACCOUNT_REPOSITORY_PORT],
        },
        AccountGrpcController,
        AccountCommandConsumer,
      ],
      exports: [
        AccountCommandConsumer,
        ProcessAccountSagaCommandHandler,
        ReserveFundsHandler,
        CaptureReservationHandler,
        ReleaseReservationHandler,
        GetReservationHandler,
        GetWalletHandler,
        LoginHandler,
        CreateCustomerAccountHandler,
        UpdateCustomerAccountHandler,
        DeleteCustomerAccountHandler,
        ClearCustomerAccountsHandler,
        ListCustomerAccountsHandler,
        CustomerQueries,
        AccountGrpcController,
      ],
    };
  }
}
