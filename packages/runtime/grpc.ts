import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

export { grpc, protoLoader };

export const INTERNAL_GRPC_TOKEN_HEADER = 'x-internal-token';
export const INTERNAL_SERVICE_ID_HEADER = 'x-service-id';
export const DEFAULT_GRPC_DEADLINE_MS = 3_000;

export interface GrpcClientAuthOptions {
  serviceId?: string;
  token?: string;
  defaultDeadlineMs?: number;
}

export interface GrpcAuthPolicy {
  expectedToken?: string;
  /** Optional map of RPC method name -> allowed x-service-id callers. */
  allowedCallers?: Record<string, readonly string[]>;
  /** Enforce caller allowlist and x-internal-token when expectedToken is configured. */
  requireAuth?: boolean;
}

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
    enums: Number,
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

function buildClientAuthInterceptor(auth?: GrpcClientAuthOptions): grpc.Interceptor {
  const defaultDeadlineMs = auth?.defaultDeadlineMs ?? DEFAULT_GRPC_DEADLINE_MS;
  return (options, nextCall) => {
    const effectiveOptions =
      options.deadline !== undefined
        ? options
        : { ...options, deadline: new Date(Date.now() + defaultDeadlineMs) };
    const requester = new grpc.RequesterBuilder()
      .withStart((metadata, listener, next) => {
        if (auth?.serviceId && metadata.get(INTERNAL_SERVICE_ID_HEADER).length === 0) {
          metadata.set(INTERNAL_SERVICE_ID_HEADER, auth.serviceId);
        }
        if (auth?.token && metadata.get(INTERNAL_GRPC_TOKEN_HEADER).length === 0) {
          metadata.set(INTERNAL_GRPC_TOKEN_HEADER, auth.token);
        }
        next(metadata, listener);
      })
      .build();
    return new grpc.InterceptingCall(nextCall(effectiveOptions), requester);
  };
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function readMetadataHeader(metadata: grpc.Metadata, key: string): string | undefined {
  const values = metadata.get(key);
  if (values.length === 0) return undefined;
  const first = values[0];
  return typeof first === 'string' && first.trim().length > 0 ? first.trim() : undefined;
}

/**
 * Wraps unary gRPC service handlers with lightweight internal token + caller allowlist enforcement.
 * Security checks execute only when `expectedToken` is configured or `requireAuth` is true.
 */
export function wrapGrpcServiceHandlers<THandlers extends grpc.UntypedServiceImplementation>(
  handlers: THandlers,
  policy: GrpcAuthPolicy = {},
): THandlers {
  const expectedToken = policy.expectedToken?.trim();
  const enforce = Boolean(policy.requireAuth || expectedToken);
  if (!enforce) {
    return handlers;
  }

  const wrapped: grpc.UntypedServiceImplementation = {};
  for (const [methodName, handler] of Object.entries(handlers)) {
    wrapped[methodName] = ((
      call: grpc.ServerUnaryCall<unknown, unknown>,
      callback: grpc.sendUnaryData<unknown>,
    ) => {
      if (expectedToken) {
        const providedToken = readMetadataHeader(call.metadata, INTERNAL_GRPC_TOKEN_HEADER);
        if (!providedToken || !timingSafeTokenMatch(providedToken, expectedToken)) {
          callback({
            code: grpc.status.UNAUTHENTICATED,
            message: 'Missing or invalid internal gRPC authentication token',
          });
          return;
        }
      }

      const allowed = policy.allowedCallers?.[methodName];
      if (allowed && allowed.length > 0) {
        const callerId = readMetadataHeader(call.metadata, INTERNAL_SERVICE_ID_HEADER);
        if (!callerId || !allowed.includes(callerId)) {
          callback({
            code: grpc.status.PERMISSION_DENIED,
            message: `Caller service "${callerId ?? 'unknown'}" is not permitted to invoke ${methodName}`,
          });
          return;
        }
      }

      (handler as grpc.handleUnaryCall<unknown, unknown>)(call, callback);
    }) as grpc.UntypedHandleCall;
  }

  return wrapped as THandlers;
}

/**
 * Creates a typed gRPC client instance with default insecure credentials, mandatory default deadline,
 * and optional internal service identity + token metadata injection.
 */
export function createGrpcClient<TClient extends grpc.Client = grpc.Client>(
  serverAddress: string,
  config: GrpcServiceConfig,
  channelOptions: grpc.ChannelOptions = {},
  authOptions?: GrpcClientAuthOptions,
): TClient {
  const ServiceConstructor = loadGrpcClientConstructor(config);
  const existingInterceptors = Array.isArray(channelOptions.interceptors)
    ? channelOptions.interceptors
    : [];
  return new ServiceConstructor(serverAddress, grpc.credentials.createInsecure(), {
    'grpc.keepalive_time_ms': 10000,
    'grpc.keepalive_timeout_ms': 5000,
    'grpc.keepalive_permit_without_calls': 1,
    ...channelOptions,
    interceptors: [buildClientAuthInterceptor(authOptions), ...existingInterceptors],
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
