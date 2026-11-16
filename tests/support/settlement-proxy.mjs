import { createServer } from 'node:http';

const rules = new Map();
const callback = '/internal/v1/university/tuition-outcomes';

async function bodyOf(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function reply(response, body) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function handle(request, response) {
  const { method, url: path } = request;
  const body = await bodyOf(request);
  if (path === '/__faults') {
    if (method === 'POST') {
      const { key, mode } = JSON.parse(body);
      if (
        !['drop-request', 'drop-response', 'drop-terminal', 'overloaded', 'forward'].includes(mode)
      ) {
        throw new Error('Invalid fault mode');
      }
      const rule = rules.get(key) ?? {
        received: 0,
        droppedRequests: 0,
        droppedResponses: 0,
        statuses: [],
      };
      rules.set(key, { ...rule, mode });
    }
    if (method === 'DELETE') rules.clear();
    reply(response, Object.fromEntries(rules));
    return;
  }
  const isCallback = path === callback;
  const target = isCallback
    ? process.env.BANKING_URL
    : (process.env.TUITION_URL ?? process.env.UNIVERSITY_URL);
  const key = method + ' ' + path + (isCallback ? '#' + JSON.parse(body).result.paymentId : '');
  const rule = rules.get(key);
  if (rule) rule.received++;
  if (rule?.mode === 'drop-request') {
    rule.droppedRequests++;
    response.destroy();
    return;
  }
  if (rule?.mode === 'overloaded') {
    response.writeHead(503, { 'retry-after': '5' });
    response.end();
    return;
  }
  const upstream = await fetch(new URL(path, target), {
    method,
    headers: {
      ...(request.headers.authorization && { authorization: request.headers.authorization }),
      ...(request.headers['content-type'] && { 'content-type': request.headers['content-type'] }),
    },
    ...(body.length && { body }),
    signal: AbortSignal.timeout(8000),
  });
  const payload = Buffer.from(await upstream.arrayBuffer());
  if (rule) rule.statuses.push(upstream.status);
  const terminal =
    rule?.mode === 'drop-terminal' && upstream.ok && JSON.parse(payload).outcome !== 'QUEUED';
  if (rule?.mode === 'drop-response' || terminal) {
    rule.droppedResponses++;
    response.destroy();
    return;
  }
  response.writeHead(
    upstream.status,
    Object.fromEntries(
      ['content-type', 'location', 'retry-after'].flatMap((name) => {
        const value = upstream.headers.get(name);
        return value ? [[name, value]] : [];
      }),
    ),
  );
  response.end(payload);
}

createServer((request, response) => {
  void handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
}).listen(Number(process.env.PORT), '0.0.0.0');
