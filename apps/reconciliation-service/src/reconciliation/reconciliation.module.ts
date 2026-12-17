import { PaymentOutcomeRedriveController } from './presentation/http/payment-outcome-redrive.controller';
import { ReconciliationOperatorGuard } from './presentation/http/reconciliation-operator.guard';
import { RedrivePaymentOutcomeHandler } from './application/commands/redrive-payment-outcome/redrive-payment-outcome.handler';
import {
  PAYMENT_RECOVERY_PORT,
  type PaymentRecoveryPort,
} from './application/ports/clients/payment-recovery.port';
import { createHash } from 'node:crypto';
import {
  TERMINAL_SCAN_PORT,
  type TerminalScanPort,
} from './application/ports/repositories/terminal-scan.port';
import { PostgresTerminalScan } from './infrastructure/persistence/postgres-terminal-scan';
import { uuidv7 } from '@ibanking/contracts/uuid';
import { type DynamicModule, Module } from '@nestjs/common';
import type { Pool } from 'pg';
import { AdminAuthGuard } from '@ibanking/runtime/admin-auth.guard';
import { SERVICE_CONFIG, type ReconciliationConfig } from '@ibanking/runtime/config';
import {
  HEALTH_READINESS_CHECK,
  ServiceHealthController,
} from '@ibanking/runtime/health.controller';
import {
  RECONCILIATION_AUDIT_PORT,
  type ReconciliationAuditRepositoryPort,
} from './application/ports/repositories/reconciliation-audit.repository.port';
import {
  DISCREPANCY_REPOSITORY_PORT,
  type DiscrepancyRepositoryPort,
} from './application/ports/repositories/discrepancy.repository.port';
import {
  UNIVERSITY_TERMINAL_EXPORT_PORT,
  type UniversityTerminalExportPort,
} from './application/ports/clients/university-terminal-export.port';
import {
  PAYMENT_CLIENT_PORT,
  type PaymentClientPort,
} from './application/ports/clients/payment-client.port';
import {
  ACCOUNT_CLIENT_PORT,
  type AccountClientPort,
} from './application/ports/clients/account-client.port';
import {
  LEDGER_CLIENT_PORT,
  type LedgerClientPort,
} from './application/ports/clients/ledger-client.port';
import { PostgresReconciliationAuditRepository } from './infrastructure/persistence/postgres-reconciliation-audit.repository';
import { PostgresDiscrepancyRepository } from './infrastructure/persistence/postgres-discrepancy.repository';
import { UniversityTerminalClient } from './infrastructure/clients/university-terminal.client';
import { GrpcPaymentClientAdapter } from './infrastructure/clients/grpc-payment-client.adapter';
import { GrpcAccountClientAdapter } from './infrastructure/clients/grpc-account-client.adapter';
import { GrpcLedgerClientAdapter } from './infrastructure/clients/grpc-ledger-client.adapter';
import { ReconcileTerminalsHandler } from './application/commands/reconcile-terminals/reconcile-terminals.handler';
import { AuditAccountingLagHandler } from './application/commands/audit-accounting-lag/audit-accounting-lag.handler';
import { AuditOrphanHoldsHandler } from './application/commands/audit-orphan-holds/audit-orphan-holds.handler';
import { RedriveWorkHandler } from './application/commands/redrive-work/redrive-work.handler';
import { ResolveDiscrepancyHandler } from './application/commands/resolve-discrepancy/resolve-discrepancy.handler';
import { GetReconciliationStatusHandler } from './application/queries/get-reconciliation-status.handler';
import { ListDiscrepanciesHandler } from './application/queries/list-discrepancies.handler';
import { ReconciliationRunner } from './infrastructure/scheduling/reconciliation.runner';
import { ReconciliationController } from './presentation/http/reconciliation.controller';

export interface ReconciliationModuleOptions {
  pool: Pool;
  config: ReconciliationConfig;
  enableScheduler?: boolean;
}

@Module({})
export class ReconciliationModule {
  static register(options: ReconciliationModuleOptions): DynamicModule {
    const providers = [
      {
        provide: SERVICE_CONFIG,
        useValue: options.config,
      },
      {
        provide: HEALTH_READINESS_CHECK,
        useValue: async () => {
          await options.pool.query('SELECT 1');
        },
      },
      AdminAuthGuard,
      ReconciliationOperatorGuard,
      {
        provide: RedrivePaymentOutcomeHandler,
        useFactory: (audit: ReconciliationAuditRepositoryPort, payment: PaymentRecoveryPort) =>
          new RedrivePaymentOutcomeHandler(audit, payment, () => new Date()),
        inject: [RECONCILIATION_AUDIT_PORT, PAYMENT_RECOVERY_PORT],
      },
      {
        provide: RECONCILIATION_AUDIT_PORT,
        useFactory: () => new PostgresReconciliationAuditRepository(options.pool),
      },
      {
        provide: DISCREPANCY_REPOSITORY_PORT,
        useFactory: () => new PostgresDiscrepancyRepository(options.pool),
      },
      {
        provide: UNIVERSITY_TERMINAL_EXPORT_PORT,
        useClass: UniversityTerminalClient,
      },
      {
        provide: PAYMENT_CLIENT_PORT,
        useFactory: () =>
          new GrpcPaymentClientAdapter(options.config.PAYMENT_SERVICE_GRPC, {
            serviceId: 'reconciliation-service',
            token: options.config.INTERNAL_GRPC_TOKEN,
          }),
      },
      { provide: PAYMENT_RECOVERY_PORT, useExisting: PAYMENT_CLIENT_PORT },
      {
        provide: ACCOUNT_CLIENT_PORT,
        useFactory: () =>
          new GrpcAccountClientAdapter(options.config.ACCOUNT_SERVICE_GRPC, {
            serviceId: 'reconciliation-service',
            token: options.config.INTERNAL_GRPC_TOKEN,
          }),
      },
      {
        provide: LEDGER_CLIENT_PORT,
        useFactory: () =>
          new GrpcLedgerClientAdapter(options.config.LEDGER_SERVICE_GRPC, {
            serviceId: 'reconciliation-service',
            token: options.config.INTERNAL_GRPC_TOKEN,
          }),
      },
      {
        provide: TERMINAL_SCAN_PORT,
        useFactory: () => new PostgresTerminalScan(options.pool),
      },
      {
        provide: ReconcileTerminalsHandler,
        useFactory: (
          university: UniversityTerminalExportPort,
          payments: PaymentClientPort,
          recovery: PaymentRecoveryPort,
          account: AccountClientPort,
          ledger: LedgerClientPort,
          scan: TerminalScanPort,
        ) =>
          new ReconcileTerminalsHandler(
            options.config.PARTNER_BANK_ID,
            university,
            payments,
            recovery,
            { account, ledger },
            scan,
            uuidv7,
            (paymentId, reason) =>
              createHash('sha256')
                .update(
                  JSON.stringify({
                    paymentId: paymentId.toLowerCase(),
                    source: 'UNIVERSITY_EXPORT',
                    reason,
                  }),
                )
                .digest('hex'),
            () => new Date(),
          ),
        inject: [
          UNIVERSITY_TERMINAL_EXPORT_PORT,
          PAYMENT_CLIENT_PORT,
          PAYMENT_RECOVERY_PORT,
          ACCOUNT_CLIENT_PORT,
          LEDGER_CLIENT_PORT,
          TERMINAL_SCAN_PORT,
        ],
      },
      {
        provide: AuditAccountingLagHandler,
        useFactory: (
          paymentClient: PaymentClientPort,
          ledgerClient: LedgerClientPort,
          discrepancyRepo: DiscrepancyRepositoryPort,
        ) => new AuditAccountingLagHandler(paymentClient, ledgerClient, discrepancyRepo),
        inject: [PAYMENT_CLIENT_PORT, LEDGER_CLIENT_PORT, DISCREPANCY_REPOSITORY_PORT],
      },
      {
        provide: AuditOrphanHoldsHandler,
        useFactory: (
          accountClient: AccountClientPort,
          paymentClient: PaymentClientPort,
          university: UniversityTerminalExportPort,
          discrepancyRepo: DiscrepancyRepositoryPort,
        ) => new AuditOrphanHoldsHandler(accountClient, paymentClient, university, discrepancyRepo),
        inject: [
          ACCOUNT_CLIENT_PORT,
          PAYMENT_CLIENT_PORT,
          UNIVERSITY_TERMINAL_EXPORT_PORT,
          DISCREPANCY_REPOSITORY_PORT,
        ],
      },
      {
        provide: RedriveWorkHandler,
        useFactory: (auditRepo: ReconciliationAuditRepositoryPort) =>
          new RedriveWorkHandler(auditRepo, uuidv7),
        inject: [RECONCILIATION_AUDIT_PORT],
      },
      {
        provide: ResolveDiscrepancyHandler,
        useFactory: (discrepancyRepo: DiscrepancyRepositoryPort) =>
          new ResolveDiscrepancyHandler(discrepancyRepo),
        inject: [DISCREPANCY_REPOSITORY_PORT],
      },
      {
        provide: GetReconciliationStatusHandler,
        useFactory: (
          auditRepo: ReconciliationAuditRepositoryPort,
          discrepancyRepo: DiscrepancyRepositoryPort,
        ) => new GetReconciliationStatusHandler(auditRepo, discrepancyRepo),
        inject: [RECONCILIATION_AUDIT_PORT, DISCREPANCY_REPOSITORY_PORT],
      },
      {
        provide: ListDiscrepanciesHandler,
        useFactory: (discrepancyRepo: DiscrepancyRepositoryPort) =>
          new ListDiscrepanciesHandler(discrepancyRepo),
        inject: [DISCREPANCY_REPOSITORY_PORT],
      },
      ...(options.enableScheduler !== false ? [ReconciliationRunner] : []),
    ];

    return {
      module: ReconciliationModule,
      controllers: [
        ReconciliationController,
        PaymentOutcomeRedriveController,
        ServiceHealthController,
      ],
      providers,
      exports: [
        RECONCILIATION_AUDIT_PORT,
        DISCREPANCY_REPOSITORY_PORT,
        ReconcileTerminalsHandler,
        AuditAccountingLagHandler,
        AuditOrphanHoldsHandler,
        RedriveWorkHandler,
        ResolveDiscrepancyHandler,
        GetReconciliationStatusHandler,
        ListDiscrepanciesHandler,
      ],
    };
  }
}
