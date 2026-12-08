// Public entry point for the tunnel. It forwards ONLY `POST /webhooks/n8n` and
// `POST /webhooks/zapier` to the monitor on 127.0.0.1. Everything else (the dashboard,
// /api, /health) answers 404, so the tunnel never exposes the unauthenticated dashboard.
import http from 'node:http';

const LISTEN_PORT = Number(process.env.WEBHOOK_PROXY_PORT || 3001);
const MONITOR_PORT = Number(process.env.PORT || 3000);
const MAX_BODY_BYTES = 1024 * 1024;
const ALLOWED = new Set(['/webhooks/n8n', '/webhooks/zapier']);

function reply(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

http
  .createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    if (req.method !== 'POST' || !ALLOWED.has(path)) {
      return reply(res, 404, { error: 'not found' });
    }
    if (Number(req.headers['content-length'] || 0) > MAX_BODY_BYTES) {
      return reply(res, 413, { error: 'payload too large' });
    }

    // Forward only the headers the webhook needs; never forward cookies or proxy headers.
    const headers = { 'content-type': req.headers['content-type'] || 'application/json' };
    if (req.headers['x-webhook-secret']) headers['x-webhook-secret'] = req.headers['x-webhook-secret'];
    if (req.headers.authorization) headers.authorization = req.headers.authorization;

    const upstream = http.request(
      { host: '127.0.0.1', port: MONITOR_PORT, path, method: 'POST', headers },
      (r) => {
        res.writeHead(r.statusCode || 502, { 'content-type': r.headers['content-type'] || 'application/json' });
        r.pipe(res);
      }
    );
    upstream.on('error', () => reply(res, 502, { error: 'monitor offline' }));

    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        upstream.destroy();
        reply(res, 413, { error: 'payload too large' });
        req.destroy();
      }
    });
    req.pipe(upstream);
  })
  .listen(LISTEN_PORT, '127.0.0.1', () => {
    console.log(`Webhook proxy listening on 127.0.0.1:${LISTEN_PORT} (webhooks only)`);
  });
