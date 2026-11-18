import { describe, it, expect, afterEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import {
  resolveContractProtoPath,
  loadGrpcClientConstructor,
  createGrpcClient,
  startGrpcServer,
} from './grpc';

describe('gRPC Transport Infrastructure', () => {
  let activeServer: { boundPort: number; stop: () => Promise<void> } | null = null;

  afterEach(async () => {
    if (activeServer) {
      await activeServer.stop();
      activeServer = null;
    }
  });

  it('resolves proto file paths for all three services', () => {
    const accountProto = resolveContractProtoPath('ibanking/account/v1/account_service.proto');
    const verifProto = resolveContractProtoPath(
      'ibanking/verification/v1/verification_service.proto',
    );
    const ledgerProto = resolveContractProtoPath('ibanking/ledger/v1/ledger_service.proto');

    expect(accountProto).toContain('account_service.proto');
    expect(verifProto).toContain('verification_service.proto');
    expect(ledgerProto).toContain('ledger_service.proto');
  });

  it('loads client constructors for Account, Verification, and Ledger services', () => {
    const AccountClient = loadGrpcClientConstructor({
      protoPath: resolveContractProtoPath('ibanking/account/v1/account_service.proto'),
      packageName: 'ibanking.account.v1',
      serviceName: 'AccountService',
    });
    expect(AccountClient).toBeDefined();

    const VerificationClient = loadGrpcClientConstructor({
      protoPath: resolveContractProtoPath('ibanking/verification/v1/verification_service.proto'),
      packageName: 'ibanking.verification.v1',
      serviceName: 'VerificationService',
    });
    expect(VerificationClient).toBeDefined();

    const LedgerClient = loadGrpcClientConstructor({
      protoPath: resolveContractProtoPath('ibanking/ledger/v1/ledger_service.proto'),
      packageName: 'ibanking.ledger.v1',
      serviceName: 'LedgerService',
    });
    expect(LedgerClient).toBeDefined();
  });

  it('executes an end-to-end gRPC call between server and client', async () => {
    const protoPath = resolveContractProtoPath('ibanking/account/v1/account_service.proto');
    const config = {
      protoPath,
      packageName: 'ibanking.account.v1',
      serviceName: 'AccountService',
    };

    const server = new grpc.Server();
    const AccountClientConstructor = loadGrpcClientConstructor(config);
    const serviceDefinition = AccountClientConstructor.service;

    interface WalletResponse {
      account_id: string;
      posted_balance_vnd: string;
      reserved_vnd: string;
      available_balance_vnd: string;
      customer_email: string;
      customer_full_name: string;
    }

    // Register test implementation for GetWallet
    server.addService(serviceDefinition, {
      GetWallet: (
        call: grpc.ServerUnaryCall<{ payer_id: string }, WalletResponse>,
        callback: grpc.sendUnaryData<WalletResponse>,
      ) => {
        expect(call.request.payer_id).toBe('payer-456');
        callback(null, {
          account_id: 'acc-123',
          posted_balance_vnd: '5000000',
          reserved_vnd: '1000000',
          available_balance_vnd: '4000000',
          customer_email: 'test@example.com',
          customer_full_name: 'Nguyen Van A',
        });
      },
    });

    // Start server on dynamic port (0)
    activeServer = await startGrpcServer(server, 0, '127.0.0.1');
    const boundPort = activeServer.boundPort;
    expect(boundPort).toBeGreaterThan(0);

    // Create client
    interface TestAccountClient extends grpc.Client {
      GetWallet: (
        req: { payer_id: string },
        cb: (err: grpc.ServiceError | null, res: WalletResponse) => void,
      ) => void;
    }

    const client = createGrpcClient<TestAccountClient>(`127.0.0.1:${boundPort}`, config);

    // Invoke RPC
    const response = await new Promise<WalletResponse>((resolve, reject) => {
      client.GetWallet({ payer_id: 'payer-456' }, (err, res) => {
        if (err) reject(err);
        else resolve(res);
      });
    });

    expect(response.account_id).toBe('acc-123');
    expect(response.available_balance_vnd).toBe('4000000');
    expect(response.customer_email).toBe('test@example.com');
  });
});
