import { Module } from '@nestjs/common';
import { LoginHandler } from './application/commands/login/login.handler';
import { CustomerQueries } from './application/queries/customer.queries';
import { Authentication } from './infrastructure/authentication';
import { CustomerDao } from './infrastructure/customer.dao';
import { CustomerController } from './interfaces/http/customer.controller';

@Module({
  controllers: [CustomerController],
  providers: [
    CustomerDao, Authentication,
    {
      provide: LoginHandler,
      useFactory: (customers: CustomerDao, auth: Authentication) => new LoginHandler(customers, auth),
      inject: [CustomerDao, Authentication],
    },
    {
      provide: CustomerQueries,
      useFactory: (customers: CustomerDao) => new CustomerQueries(customers),
      inject: [CustomerDao],
    },
  ],
  exports: [Authentication],
})
export class CustomersModule {}
