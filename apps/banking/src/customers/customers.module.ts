import { Module } from '@nestjs/common';
import {
  AUTHENTICATION_PORT,
  TOKEN_VERIFIER_PORT,
  type AuthenticationPort,
} from './application/ports/authentication.port';
import {
  CUSTOMER_READ_PORT,
  type CustomerReadPort,
} from './application/ports/customer-read.dao.port';
import { LoginHandler } from './application/commands/login/login.handler';
import { CustomerQueries } from './application/queries/customer.queries';
import { PrismaCustomerDao } from './infrastructure/persistence/prisma-customer.dao';
import { JwtAuthenticationAdapter } from './infrastructure/security/jwt-authentication.adapter';
import { CustomerController } from './presentation/http/customer.controller';
import { JwtAuthGuard } from './presentation/http/jwt-auth.guard';

@Module({
  controllers: [CustomerController],
  providers: [
    PrismaCustomerDao,
    JwtAuthenticationAdapter,
    JwtAuthGuard,
    { provide: CUSTOMER_READ_PORT, useExisting: PrismaCustomerDao },
    { provide: AUTHENTICATION_PORT, useExisting: JwtAuthenticationAdapter },
    { provide: TOKEN_VERIFIER_PORT, useExisting: JwtAuthenticationAdapter },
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
  ],
  exports: [JwtAuthGuard, AUTHENTICATION_PORT, TOKEN_VERIFIER_PORT, CUSTOMER_READ_PORT],
})
export class CustomersModule {}
