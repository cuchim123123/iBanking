import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDurabilityLabConfig, verifyBearerToken } from './config.mjs';
import { createDurabilityInspector } from './inspector.mjs';
import {
  crashBarrierBodySchema,
  DATASET_LABELS,
  DURABILITY_DATASETS,
  DURABILITY_SCENARIOS,
  fireRaceBodySchema,
  initiateRaceBodySchema,
  inspectQuerySchema,
  redriveBodySchema,
  replayCallbackBodySchema,
} from './scenarios.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function sendError(res, statusCode, code, message) {
  sendJson(res, statusCode, {
    error: {
      code,
      message,
      correlationId: randomUUID(),
    },
  });
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw Object.assign(new Error('Request body too large'), {
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
      });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON payload'), { status: 400, code: 'INVALID_JSON' });
  }
}

export function createDurabilityLabServer(config, inspector) {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = reqUrl.pathname;
    const method = req.method ?? 'GET';

    try {
      if (method === 'GET' && pathname === '/health/ready') {
        sendJson(res, 200, { status: 'ok', service: 'durability-lab' });
        return;
      }

      if (pathname.startsWith('/api/durability/')) {
        const auth = verifyBearerToken(req.headers.authorization, config.ADMIN_API_TOKEN);
        if (!auth.ok) {
          sendError(res, auth.status, auth.code, auth.message);
          return;
        }

        if (method === 'GET' && pathname === '/api/durability/scenarios') {
          sendJson(res, 200, {
            scenarios: DURABILITY_SCENARIOS,
            datasets: DURABILITY_DATASETS,
            datasetLabels: DATASET_LABELS,
          });
          return;
        }

        if (method === 'GET' && pathname === '/api/durability/inspect') {
          const parsed = inspectQuerySchema.safeParse({
            dataset: reqUrl.searchParams.get('dataset'),
            paymentId: reqUrl.searchParams.get('paymentId') || undefined,
          });
          if (!parsed.success) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid dataset or paymentId filter');
            return;
          }
          const result = await inspector.inspect(parsed.data.dataset, parsed.data.paymentId);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'GET' && pathname === '/api/durability/barrier') {
          sendJson(res, 200, inspector.getBarrierStatus());
          return;
        }

        if (method === 'POST' && pathname === '/api/durability/barrier') {
          const body = await readJsonBody(req);
          const parsed = crashBarrierBodySchema.safeParse(body);
          if (!parsed.success) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid crash barrier request');
            return;
          }
          const result =
            parsed.data.action === 'release'
              ? await inspector.releaseBarrier()
              : await inspector.holdBarrier(parsed.data.target, parsed.data.durationSeconds);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/durability/redrive') {
          const body = await readJsonBody(req);
          const parsed = redriveBodySchema.safeParse(body);
          if (!parsed.success) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid re-drive request');
            return;
          }
          const result = await inspector.redriveWork(
            parsed.data.kind,
            parsed.data.targetId,
            parsed.data.reason,
          );
          if (!result.rescheduled) {
            sendError(
              res,
              409,
              'WORK_NOT_ELIGIBLE',
              'Target saga or outbox item was absent or already terminal/published',
            );
            return;
          }
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/durability/replay-callback') {
          const body = await readJsonBody(req);
          const parsed = replayCallbackBodySchema.safeParse(body);
          if (!parsed.success) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid callback replay request');
            return;
          }
          const result = await inspector.replayCallback(parsed.data.paymentId, parsed.data.mode);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/durability/race/initiate') {
          const body = await readJsonBody(req);
          const parsed = initiateRaceBodySchema.safeParse(body);
          if (!parsed.success) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid concurrent race initiation request');
            return;
          }
          const result = await inspector.initiateConcurrentRace(parsed.data);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/durability/race/fire') {
          const body = await readJsonBody(req);
          const parsed = fireRaceBodySchema.safeParse(body);
          if (!parsed.success) {
            sendError(res, 400, 'VALIDATION_ERROR', 'Invalid concurrent race verify-otp request');
            return;
          }
          const result = await inspector.fireConcurrentRace(parsed.data);
          sendJson(res, 200, result);
          return;
        }

        sendError(res, 404, 'NOT_FOUND', 'Unknown durability lab endpoint');
        return;
      }

      if (method === 'GET') {
        const requested = pathname === '/' ? '/index.html' : pathname;
        const resolved = path.resolve(PUBLIC_DIR, `.${requested}`);
        if (
          !resolved.startsWith(PUBLIC_DIR + path.sep) &&
          resolved !== path.join(PUBLIC_DIR, 'index.html')
        ) {
          sendError(res, 404, 'NOT_FOUND', 'Asset not found');
          return;
        }
        const ext = path.extname(resolved);
        const contentType = MIME_TYPES[ext];
        if (!contentType) {
          sendError(res, 404, 'NOT_FOUND', 'Asset not found');
          return;
        }
        try {
          const content = await readFile(resolved);
          res.writeHead(200, {
            'content-type': contentType,
            'x-content-type-options': 'nosniff',
            'x-frame-options': 'DENY',
          });
          res.end(content);
          return;
        } catch {
          sendError(res, 404, 'NOT_FOUND', 'Asset not found');
          return;
        }
      }

      sendError(res, 404, 'NOT_FOUND', 'Route not found');
    } catch (err) {
      if (err && typeof err === 'object' && 'status' in err && 'code' in err) {
        sendError(res, Number(err.status), String(err.code), String(err.message));
        return;
      }
      console.error('[durability-lab] unhandled request error:', err);
      sendError(res, 500, 'INTERNAL_ERROR', 'Internal durability inspection failure');
    }
  });
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const config = loadDurabilityLabConfig(process.env);
  const inspector = createDurabilityInspector(config);
  const server = createDurabilityLabServer(config, inspector);

  server.listen(config.HTTP_PORT, '0.0.0.0', () => {
    console.info(`[durability-lab] listening on http://0.0.0.0:${config.HTTP_PORT}`);
  });

  const shutdown = async () => {
    console.info('[durability-lab] shutting down...');
    server.close();
    await inspector.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
