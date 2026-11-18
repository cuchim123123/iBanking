import * as fs from 'node:fs';
import * as path from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

export { grpc, protoLoader };

export interface GrpcServiceConfig {
  protoPath: string;
  packageName: string;
  serviceName: string;
}

/**
 * Resolves the absolute path to a proto file located in `@ibanking/contracts/proto/`.
 */
export function resolveContractProtoPath(relativeProtoPath: string): string {
  const protoDirs = [
    path.resolve(process.cwd(), 'packages/contracts/proto'),
    path.resolve(__dirname, '../../contracts/proto'),
    path.resolve(__dirname, '../contracts/proto'),
    path.resolve(process.cwd(), 'proto'),
  ];

  for (const baseDir of protoDirs) {
    // 1. Direct path check
    const direct = path.resolve(baseDir, relativeProtoPath);
    if (fs.existsSync(direct)) return direct;

    // 2. Known module structure check (e.g. ibanking/<module>/v1/<filename>)
    const fileName = path.basename(relativeProtoPath);
    const candidates = [
      path.resolve(baseDir, 'ibanking/account/v1', fileName),
      path.resolve(baseDir, 'ibanking/verification/v1', fileName),
      path.resolve(baseDir, 'ibanking/payment/v1', fileName),
      path.resolve(baseDir, 'ibanking/ledger/v1', fileName),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }

  return path.resolve(protoDirs[0], relativeProtoPath);
}

/**
 * Loads a gRPC service client constructor from a .proto schema.
 */
export function loadGrpcClientConstructor(
  config: GrpcServiceConfig,
): grpc.ServiceClientConstructor {
  const packageDefinition = protoLoader.loadSync(config.protoPath, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  });

  const packageObject = grpc.loadPackageDefinition(packageDefinition);
  const parts = config.packageName.split('.');
  let current: Record<string, unknown> = packageObject as Record<string, unknown>;

  for (const part of parts) {
    if (!current || typeof current !== 'object') {
      throw new Error(`Could not resolve package part "${part}" in "${config.packageName}"`);
    }
    current = current[part] as Record<string, unknown>;
  }

  const ServiceConstructor = current[config.serviceName];
  if (!ServiceConstructor) {
    throw new Error(
      `Service "${config.serviceName}" not found in package "${config.packageName}" from "${config.protoPath}"`,
    );
  }

  return ServiceConstructor as grpc.ServiceClientConstructor;
}

/**
 * Creates a typed gRPC client instance with default insecure credentials and channel options.
 */
export function createGrpcClient<TClient extends grpc.Client = grpc.Client>(
  serverAddress: string,
  config: GrpcServiceConfig,
  channelOptions: grpc.ChannelOptions = {},
): TClient {
  const ServiceConstructor = loadGrpcClientConstructor(config);
  return new ServiceConstructor(serverAddress, grpc.credentials.createInsecure(), {
    'grpc.keepalive_time_ms': 10000,
    'grpc.keepalive_timeout_ms': 5000,
    'grpc.keepalive_permit_without_calls': 1,
    ...channelOptions,
  }) as unknown as TClient;
}

/**
 * Starts a gRPC server bound to the given host:port with insecure credentials.
 */
export async function startGrpcServer(
  server: grpc.Server,
  port: number,
  host = '0.0.0.0',
): Promise<{ boundPort: number; stop: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    server.bindAsync(
      `${host}:${port}`,
      grpc.ServerCredentials.createInsecure(),
      (error, boundPort) => {
        if (error) {
          reject(error);
          return;
        }

        const stop = async () => {
          return new Promise<void>((res) => {
            server.tryShutdown(() => res());
          });
        };

        resolve({ boundPort, stop });
      },
    );
  });
}
