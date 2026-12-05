/**
 * Serves one built app from HeyPuter/everything and the storage it uses in
 * place of Puter's cloud.
 *
 * Every API call is a POST: the app's service worker answers repeated GETs on
 * this origin from its cache, which would show old books.
 */
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { BadRequest, SESSION_DAYS, openStore } from './store.mjs';

const MAX_JSON = 8 * 1024 * 1024;
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60 * 1000;
const MAX_CONCURRENT_SIGN_INS = 4;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
// The app opens attachments as pages of this site, so anything that could run
// a script there (HTML, SVG) is handed over as a plain download instead.
const VIEWABLE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv']);

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function loadApp(dir) {
  const app = new Map();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const body = readFileSync(file);
    const type = TYPES[extname(file)] || 'application/octet-stream';
    app.set(`/${relative(dir, file)}`, { body, type, gzip: /text|json|svg/.test(type) ? gzipSync(body) : null });
  }
  if (!app.has('/index.html')) throw new Error(`No index.html in ${dir}`);
  app.set('/', app.get('/index.html'));
  return app;
}

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'Too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  let body;
  try {
    body = JSON.parse(await readBody(req, MAX_JSON));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new BadRequest('Expected JSON');
  }
  if (!body || typeof body !== 'object') throw new BadRequest('Expected a JSON object');
  return body;
}

/**
 * `name` names the database and the session cookie. With `perUser`, each
 * person has records and files of their own; without it, everyone who signs
 * in shares them.
 */
export function createApp({ dataDir, appDir, name = 'accounting', perUser = false }) {
  const store = openStore(dataDir, { name });
  const COOKIE = `__Host-${name}`;
  const app = loadApp(appDir);
  const failures = new Map(); // username -> times of recent failed sign-ins
  let signingIn = 0;

  const sessionToken = (req) => (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

  async function signIn(req) {
    const { username, password } = await readJson(req);
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 64 || password.length > 1024) throw new BadRequest('Enter a username and password');
    const name = username.trim().toLowerCase();
    const now = Date.now();
    for (const [k, times] of failures) if (times.at(-1) < now - FAILURE_WINDOW) failures.delete(k);
    const recent = (failures.get(name) || []).filter((t) => t > now - FAILURE_WINDOW);
    if (recent.length >= MAX_FAILURES) throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.');
    if (signingIn >= MAX_CONCURRENT_SIGN_INS) throw new HttpError(429, 'The server is busy. Try again in a moment.');
    signingIn++;
    // Counted before the check, so attempts sent at the same time all count.
    failures.set(name, [...recent, now]);
    let result;
    try {
      result = await store.users.signIn(name, password);
    } finally {
      signingIn--;
    }
    if (!result) {
      console.log(`Failed sign-in for ${JSON.stringify(name)}`);
      throw new HttpError(403, 'The username or password is not right.');
    }
    failures.delete(name);
    return result;
  }

  async function api(req, res, path) {
    const json = (value, headers = {}) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    // Other sites cannot send this header, so they cannot act as a signed-in user.
    // (X-Accounting is what pages loaded before the server was shared send.)
    if (req.headers['x-app-storage'] !== '1' && req.headers['x-accounting'] !== '1') throw new HttpError(400, 'Missing header');

    if (path === '/api/sign-in') {
      const { token, user } = await signIn(req);
      return json(user, { 'Set-Cookie': cookie(token, SESSION_DAYS * 86400) });
    }
    const token = sessionToken(req);
    if (path === '/api/sign-out') {
      if (token) store.users.signOut(token);
      return json(true, { 'Set-Cookie': cookie('', 0) });
    }
    const user = store.users.bySession(token);
    if (!user) throw new HttpError(401, 'Sign in first');

    // Keys and file paths as stored: in perUser mode, inside the person's own space.
    const scope = perUser ? `u/${user.id}/` : '';
    const inScope = (v) => (typeof v === 'string' ? scope + v : v);
    const outOfScope = (v) => (typeof v === 'string' ? v.slice(scope.length) : v);
    const fileOut = (f) => ({ ...f, path: outOfScope(f.path) });

    switch (path) {
      case '/api/me': return json({ username: user.username, uuid: user.uuid });
      case '/api/kv/get': return json(store.kv.get(inScope((await readJson(req)).key)));
      case '/api/kv/set': {
        const { items } = await readJson(req);
        return json(store.kv.set(Array.isArray(items) ? items.map((i) => (i && typeof i === 'object' ? { ...i, key: inScope(i.key) } : i)) : items));
      }
      case '/api/kv/del': { const { keys } = await readJson(req); return json(store.kv.del(Array.isArray(keys) ? keys.map(inScope) : keys)); }
      case '/api/kv/incr': { const b = await readJson(req); return json(store.kv.incr(inScope(b.key), b.amount)); }
      case '/api/kv/list': {
        const { prefix = '', limit, cursor = '' } = await readJson(req);
        const page = store.kv.list({ prefix: inScope(prefix), limit, cursor: inScope(cursor || '') });
        return json({ items: page.items.map((i) => ({ ...i, key: outOfScope(i.key) })), cursor: page.cursor && outOfScope(page.cursor) });
      }
      case '/api/files/write': {
        let name;
        try { name = decodeURIComponent(req.headers['x-file-path'] || ''); } catch { throw new BadRequest('Invalid file path'); }
        if (!name) throw new BadRequest('Invalid file path');
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        return json(fileOut(store.files.write(inScope(name), VIEWABLE.has(type) ? type : 'application/octet-stream', await readBody(req, MAX_FILE), { dedupe: req.headers['x-file-dedupe'] === '1' })));
      }
      case '/api/files/read': {
        const file = store.files.read(inScope((await readJson(req)).path));
        if (!file) throw new HttpError(404, 'No such file');
        res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-store' });
        return res.end(file.data);
      }
      case '/api/files/delete': return json(store.files.delete(inScope((await readJson(req)).path)));
      case '/api/files/list': return json(store.files.list(inScope((await readJson(req)).path)).map(fileOut));
      default: throw new HttpError(404, 'Not found');
    }
  }

  function serveApp(req, res, path) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Use GET');
    const file = app.get(path);
    if (!file) throw new HttpError(404, 'Not found');
    const zipped = file.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const body = zipped ? file.gzip : file.body;
    res.writeHead(200, {
      'Content-Type': file.type,
      'Content-Length': body.length,
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      Vary: 'Accept-Encoding',
      ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    try {
      const path = req.url.split('?')[0];
      if (path === '/healthz') { store.kv.get('rev'); res.end('ok'); }
      else if (path.startsWith('/api/')) await api(req, res, path);
      else serveApp(req, res, path);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : err instanceof BadRequest ? 400 : 500;
      if (status === 500) console.error(err);
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(status === 413 ? { Connection: 'close' } : {}) });
      res.end(JSON.stringify({ error: status === 500 ? 'The server had a problem' : err.message }));
    }
  });
  return { server, store };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { DATA_DIR = '/data', APP_DIR = '/app/dist', PORT = '8080', APP_ID = 'accounting', PER_USER } = process.env;
  // ACCOUNTING_ADMIN_* are the names Accounting was first deployed with.
  const ADMIN_USER = process.env.ADMIN_USER || process.env.ACCOUNTING_ADMIN_USER;
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || process.env.ACCOUNTING_ADMIN_PASSWORD;
  const { server, store } = createApp({ dataDir: DATA_DIR, appDir: APP_DIR, name: APP_ID, perUser: PER_USER === '1' });
  if (!store.users.list().length) {
    if (ADMIN_USER && ADMIN_PASSWORD) {
      await store.users.add(ADMIN_USER, ADMIN_PASSWORD);
      console.log(`Created the first user, ${ADMIN_USER}`);
    } else {
      console.warn('Nobody can sign in yet: set ADMIN_USER and ADMIN_PASSWORD, or run "node cli.mjs add-user <name>".');
    }
  }
  const snapshot = () => {
    try {
      const made = store.snapshots.daily();
      if (made) console.log(`Saved snapshot ${made}`);
    } catch (err) { console.error('Could not save the daily snapshot:', err); }
  };
  snapshot();
  setInterval(snapshot, 60 * 60 * 1000);
  server.listen(Number(PORT), () => console.log(`${APP_ID} is listening on port ${PORT}${PER_USER === '1' ? ', with records kept apart per person' : ''}`));
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    server.close(() => { store.close(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
