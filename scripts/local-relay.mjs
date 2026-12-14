// Local server: serves the dashboard AND relays its live requests to the ENTSO-E API,
// for networks where the Cloudflare relay (*.workers.dev) is blocked.
//
//   npm start            → open http://localhost:8787
//   PORT=9000 npm start  → another port
//
// The page and the relay share one origin, so there is no CORS or mixed-content problem and
// the relay URL in Setup fills itself in. The ENTSO-E token stays in your browser; it is only
// sent to this local process, which forwards it to ENTSO-E (same behaviour as worker/worker.js).
// Node 18+; no dependencies.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM = process.env.ENTSOE_URL || 'https://web-api.tp.entsoe.eu/api';
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1'; // only this computer can use it
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TIMEOUT_MS = 45_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.geojson': 'application/geo+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.gz': 'application/gzip', '.enc': 'application/octet-stream', '.md': 'text/plain; charset=utf-8',
};
// pages served by GitHub Pages may also call this relay (e.g. the public site with Relay URL http://localhost:8787)
const ALLOWED = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https:\/\/[a-z0-9-]+\.github\.io$/i;

function cors(origin) {
  if (!origin || !ALLOWED.test(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'X-Entsoe-Token',
    'Access-Control-Allow-Private-Network': 'true', // Chrome: public page → localhost
    'Access-Control-Expose-Headers': 'X-Relay-Cache, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}
const json = (res, status, obj, headers) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', ...headers });

async function relay(req, res, url, h) {
  const token = req.headers['x-entsoe-token'];
  if (!token) return json(res, 401, { error: 'Missing X-Entsoe-Token header' }, h);
  const params = new URLSearchParams(url.search);
  params.delete('securityToken');
  if (!params.get('documentType')) return json(res, 400, { error: 'documentType is required' }, h);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const up = await fetch(`${UPSTREAM}?${params}&securityToken=${encodeURIComponent(token)}`, {
      headers: { Accept: 'application/xml, application/zip' }, signal: ctrl.signal,
    });
    const body = Buffer.from(await up.arrayBuffer());
    send(res, up.status, body, { ...h, 'Content-Type': up.headers.get('content-type') || 'application/xml', 'X-Relay-Cache': 'MISS' });
  } catch (e) {
    const timedOut = e.name === 'AbortError';
    json(res, timedOut ? 504 : 502, { error: timedOut ? 'ENTSO-E did not answer within 45 seconds' : `ENTSO-E unreachable from this computer: ${e.cause?.code || e.message}` }, h);
  } finally {
    clearTimeout(timer);
  }
}

async function serveFile(res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(ROOT, rel));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) return send(res, 403, 'Forbidden');
  if (/(^|[\\/])\.(git|env)/.test(file.slice(ROOT.length))) return send(res, 404, 'Not found');
  try {
    if ((await stat(file)).isDirectory()) return serveFile(res, rel + '/');
    send(res, 200, await readFile(file), { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  } catch {
    send(res, 404, 'Not found');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const origin = req.headers.origin || '';
  const h = cors(origin);
  if (req.method === 'OPTIONS') return send(res, origin && !h['Access-Control-Allow-Origin'] ? 403 : 204, '', h);
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Only GET is supported' }, h);
  if (url.pathname === '/health') return json(res, 200, { ok: true, service: 'entsoe-relay', local: true }, h);
  if (url.pathname === '/api') return relay(req, res, url, h);
  return serveFile(res, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`Power Explorer running at http://localhost:${PORT}`);
  console.log('Live data goes from this computer straight to ENTSO-E (no Cloudflare). Press Ctrl+C to stop.');
});
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy: try PORT=8788 npm start` : e.message);
  process.exit(1);
});
