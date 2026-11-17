import { Module } from '@nestjs/common';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import {
  AUTHENTICATION_PORT,
  TOKEN_VERIFIER_PORT,
  type AuthenticationPort,
} from './application/ports/authentication.port';
import {
  CUSTOMER_ADMIN_READ_PORT,
  CUSTOMER_ADMIN_UOW_PORT,
  type CustomerAdminReadPort,
  type CustomerAdminUnitOfWork,
} from './application/ports/customer-admin.port';
import {
  CUSTOMER_READ_PORT,
  type CustomerReadPort,
} from './application/ports/customer-read.dao.port';
import {
  PASSWORD_HASHER_PORT,
  type PasswordHasherPort,
} from './application/ports/password-hasher.port';
import { CreateCustomerAccountHandler } from './application/commands/create-customer-account/create-customer-account.handler';
import { DeleteCustomerAccountHandler } from './application/commands/delete-customer-account/delete-customer-account.handler';
import { ClearCustomerAccountsHandler } from './application/commands/clear-customer-accounts/clear-customer-accounts.handler';
import { LoginHandler } from './application/commands/login/login.handler';
import { UpdateCustomerAccountHandler } from './application/commands/update-customer-account/update-customer-account.handler';
import { CustomerAdminQueries } from './application/queries/customer-admin.queries';
import { CustomerQueries } from './application/queries/customer.queries';
import { PrismaCustomerAdminAdapter } from './infrastructure/persistence/prisma-customer-admin.adapter';
import { PrismaCustomerDao } from './infrastructure/persistence/prisma-customer.dao';
import { JwtAuthenticationAdapter } from './infrastructure/security/jwt-authentication.adapter';
import { CustomerAdminController } from './presentation/http/customer-admin.controller';
import { CustomerController } from './presentation/http/customer.controller';
import { JwtAuthGuard } from './presentation/http/jwt-auth.guard';

@Module({
  controllers: [CustomerController, CustomerAdminController],
  providers: [
    PrismaCustomerDao,
    PrismaCustomerAdminAdapter,
    JwtAuthenticationAdapter,
    JwtAuthGuard,
    AdminAuthGuard,
    { provide: CUSTOMER_READ_PORT, useExisting: PrismaCustomerDao },
    { provide: CUSTOMER_ADMIN_READ_PORT, useExisting: PrismaCustomerAdminAdapter },
    { provide: CUSTOMER_ADMIN_UOW_PORT, useExisting: PrismaCustomerAdminAdapter },
    { provide: AUTHENTICATION_PORT, useExisting: JwtAuthenticationAdapter },
    { provide: TOKEN_VERIFIER_PORT, useExisting: JwtAuthenticationAdapter },
    { provide: PASSWORD_HASHER_PORT, useExisting: JwtAuthenticationAdapter },
    {
      provide: LoginHandler,
      useFactory: (customers: CustomerReadPort, auth: AuthenticationPort) =>
        new LoginHandler(customers, auth),
      inject: [CUSTOMER_READ_PORT, AUTHENTICATION_PORT],
    },
    {
      provide: CustomerQueries,
      useFactory: (customers: CustomerReadPort) => new CustomerQueries(customers),
      inject: [CUSTOMER_READ_PORT],
    },
    {
      provide: CustomerAdminQueries,
      useFactory: (reader: CustomerAdminReadPort) => new CustomerAdminQueries(reader),
      inject: [CUSTOMER_ADMIN_READ_PORT],
    },
    {
      provide: CreateCustomerAccountHandler,
      useFactory: (uow: CustomerAdminUnitOfWork, hasher: PasswordHasherPort) =>
        new CreateCustomerAccountHandler(uow, hasher),
      inject: [CUSTOMER_ADMIN_UOW_PORT, PASSWORD_HASHER_PORT],
    },
    {
      provide: UpdateCustomerAccountHandler,
      useFactory: (uow: CustomerAdminUnitOfWork) => new UpdateCustomerAccountHandler(uow),
      inject: [CUSTOMER_ADMIN_UOW_PORT],
    },
    {
      provide: DeleteCustomerAccountHandler,
      useFactory: (uow: CustomerAdminUnitOfWork) => new DeleteCustomerAccountHandler(uow),
      inject: [CUSTOMER_ADMIN_UOW_PORT],
    },
    {
      provide: ClearCustomerAccountsHandler,
      useFactory: (uow: CustomerAdminUnitOfWork) => new ClearCustomerAccountsHandler(uow),
      inject: [CUSTOMER_ADMIN_UOW_PORT],
    },
  ],
  exports: [JwtAuthGuard, AUTHENTICATION_PORT, TOKEN_VERIFIER_PORT, CUSTOMER_READ_PORT],
})
export class CustomersModule {}
