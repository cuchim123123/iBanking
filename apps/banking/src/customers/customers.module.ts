import { Module } from '@nestjs/common';
import {
  AUTHENTICATION_PORT,
  CUSTOMER_READ_PORT,
  type AuthenticationPort,
  type CustomerReadPort,
} from './application/ports/customer.ports';
import { LoginHandler } from './application/commands/login/login.handler';
import { CustomerQueries } from './application/queries/customer.queries';
import { Authentication } from './infrastructure/authentication';
import { CustomerDao } from './infrastructure/customer.dao';
import { CustomerController } from './interfaces/http/customer.controller';
import { JwtAuthGuard } from './interfaces/http/jwt-auth.guard';

@Module({
  controllers: [CustomerController],
  providers: [
    CustomerDao,
    Authentication,
    JwtAuthGuard,
    { provide: CUSTOMER_READ_PORT, useExisting: CustomerDao },
    { provide: AUTHENTICATION_PORT, useExisting: Authentication },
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
  exports: [Authentication, JwtAuthGuard, AUTHENTICATION_PORT, CUSTOMER_READ_PORT],
})
export class CustomersModule {}
