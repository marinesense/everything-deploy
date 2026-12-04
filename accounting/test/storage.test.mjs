import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createApp } from '../server.mjs';

const PASSWORD = 'a long test password';
let dir, app, base;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'accounting-'));
  mkdirSync(join(dir, 'dist/assets'), { recursive: true });
  writeFileSync(join(dir, 'dist/index.html'), '<!doctype html><title>Accounting</title>');
  writeFileSync(join(dir, 'dist/assets/a.js'), '1');
  app = createApp({ dataDir: join(dir, 'data'), appDir: join(dir, 'dist') });
  await app.store.users.add('ana', PASSWORD);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
afterEach(async () => {
  app.server.closeAllConnections();
  await new Promise((r) => app.server.close(r));
  app.store.close();
  rmSync(dir, { recursive: true });
});

const post = (path, { body = {}, headers = {}, cookie = '' } = {}) => fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'X-Accounting': '1', cookie, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const signIn = async (password = PASSWORD, username = 'ana') => {
  const res = await post('sign-in', { body: { username, password } });
  return { res, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
};

/** storage-client.js as a browser would run it, already holding `cookie`. */
async function browser(cookie) {
  const window = {};
  const storage = new Map();
  const context = {
    window, Blob, AbortSignal, TypeError, Error, setTimeout,
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
    fetch: (path, init) => fetch(base + path, { ...init, headers: { ...init.headers, cookie } }),
  };
  runInNewContext(readFileSync(new URL('../storage-client.js', import.meta.url), 'utf8'), context);
  for (let i = 0; i < 200 && !window.puter && !window.__puterFailed; i++) await new Promise((r) => setTimeout(r, 10));
  return window;
}

test('nothing is readable or writable without signing in', async () => {
  for (const path of ['me', 'kv/get', 'kv/set', 'kv/del', 'kv/incr', 'kv/list', 'files/write', 'files/read', 'files/delete', 'nope']) {
    assert.equal((await post(path)).status, 401, path);
    assert.equal((await post(path, { cookie: '__Host-accounting=made-up' })).status, 401, path);
  }
});

test('API calls need POST and the app header', async () => {
  const { cookie } = await signIn();
  assert.equal((await fetch(`${base}/api/me`, { headers: { cookie, 'X-Accounting': '1' } })).status, 405);
  assert.equal((await fetch(`${base}/api/me`, { method: 'POST', headers: { cookie } })).status, 400);
});

test('signing in and out', async () => {
  assert.equal((await signIn('wrong password here')).res.status, 403);
  assert.equal((await signIn(PASSWORD, 'nobody')).res.status, 403);
  const { res, cookie } = await signIn(PASSWORD, ' ANA ');
  assert.equal((await res.json()).username, 'ana');
  assert.match(res.headers.get('set-cookie'), /^__Host-accounting=[^;]+; Path=\/; .*HttpOnly; Secure; SameSite=Strict$/);
  assert.equal((await post('me', { cookie })).status, 200);
  await post('sign-out', { cookie });
  assert.equal((await post('me', { cookie })).status, 401);
});

test('repeated failures are stopped, even when sent together', async () => {
  const tries = await Promise.all(Array.from({ length: 30 }, () => signIn('wrong password here')));
  assert.ok(tries.filter(({ res }) => res.status === 403).length <= 10);
  for (let i = 0; i < 10; i++) await signIn('wrong password here');
  assert.equal((await signIn()).res.status, 429);
});

test('changing a password or removing a user ends their sessions', async () => {
  const first = (await signIn()).cookie;
  await app.store.users.setPassword('ana', 'another long password');
  assert.equal((await post('me', { cookie: first })).status, 401);
  const second = (await signIn('another long password')).cookie;
  app.store.users.remove('ana');
  assert.equal((await post('me', { cookie: second })).status, 401);
});

test('short passwords are refused', () => assert.rejects(app.store.users.add('ben', 'short'), /at least 12/));

test('the Puter stand-in keeps records as the app expects', async () => {
  const { puter } = await browser((await signIn()).cookie);
  const { kv } = puter;
  assert.equal(puter.auth.isSignedIn(), true);
  assert.equal(await kv.get('t:none'), null);
  await kv.set([{ key: 't:1', value: { n: 'é', a: [1, null] } }, { key: 't:2', value: 2 }, { key: 'tx:1', value: 3 }, { key: 'log:1', value: 4, expireAt: 1 }]);
  assert.deepEqual(await kv.get('t:1'), { n: 'é', a: [1, null] });
  assert.equal(await kv.get('log:1'), null, 'expired');
  assert.deepEqual((await kv.list({ pattern: 't:', returnValues: true, limit: 1000 })).items.map((i) => i.key), ['t:1', 't:2']);
  await kv.del('t:1');
  assert.equal(await kv.get('t:1'), null);
  assert.deepEqual((await Promise.all(Array.from({ length: 20 }, () => kv.incr('rev')))).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
});

test('long lists come in pages without gaps or repeats', async () => {
  const { kv } = (await browser((await signIn()).cookie)).puter;
  for (let n = 0; n < 3; n++) await kv.set(Array.from({ length: 900 }, (_, i) => ({ key: `t:${n}-${i}`, value: i })));
  const keys = [];
  let cursor;
  do {
    const page = await kv.list({ pattern: 't:', limit: 1000, cursor });
    keys.push(...page.items.map((i) => i.key));
    cursor = page.cursor;
  } while (cursor);
  assert.equal(keys.length, 2700);
  assert.equal(new Set(keys).size, 2700);
});

test('a batch is stored whole or not at all', async () => {
  const { kv } = (await browser((await signIn()).cookie)).puter;
  await assert.rejects(kv.set([{ key: 't:1', value: 1 }, { key: '', value: 2 }]), { code: 'http_400' });
  assert.equal(await kv.get('t:1'), null);
});

test('files keep their bytes, do not overwrite each other, and cannot run as pages', async () => {
  const { fs } = (await browser((await signIn()).cookie)).puter;
  const bytes = new Uint8Array([0, 255, 10, 13, 128]);
  const a = await fs.write('attachments/x/скан 1.pdf', new Blob([bytes], { type: 'application/pdf' }), { dedupeName: true });
  const b = await fs.write('attachments/x/скан 1.pdf', new Blob(['second'], { type: 'application/pdf' }), { dedupeName: true });
  assert.equal(a.name, 'скан 1.pdf');
  assert.equal(b.name, 'скан 1 (1).pdf');
  const read = await fs.read(a.path);
  assert.equal(read.type, 'application/pdf');
  assert.deepEqual(new Uint8Array(await read.arrayBuffer()), bytes);
  const page = await fs.write('attachments/x/a.html', new Blob(['<script>1</script>'], { type: 'text/html' }));
  assert.equal((await fs.read(page.path)).type, 'application/octet-stream');
  await fs.delete(a.path);
  await assert.rejects(fs.read(a.path), { code: 'http_404' });
  await assert.rejects(fs.write('big', new Blob([new Uint8Array(25 * 1024 * 1024 + 1)])));
});

test('snapshots can be restored, and browsers drop their old copy', async () => {
  const { cookie } = await signIn();
  const before = (await browser(cookie)).puter;
  await before.kv.set('t:1', 'kept');
  const snapshot = app.store.snapshots.create('test');
  await before.kv.set('t:1', 'changed');
  await before.kv.set('t:2', 'new');
  app.store.snapshots.restore(snapshot);
  assert.equal((await post('me', { cookie })).status, 401);
  const after = (await browser((await signIn()).cookie)).puter;
  assert.equal(await after.kv.get('t:1'), 'kept');
  assert.equal(await after.kv.get('t:2'), null);
  assert.notEqual((await after.auth.getUser()).uuid, (await before.auth.getUser()).uuid);
  assert.ok(app.store.snapshots.list().some((f) => f.includes('before-restore')));
});

test('one snapshot is made a day and old ones are dropped', () => {
  for (let d = 1; d <= 20; d++) app.store.snapshots.create(`2020-01-${String(d).padStart(2, '0')}`);
  assert.ok(app.store.snapshots.daily());
  assert.equal(app.store.snapshots.daily(), null);
  assert.equal(app.store.snapshots.list().length, 14);
});

test('only the built app is served', async () => {
  assert.match(await (await fetch(base)).text(), /Accounting/);
  assert.match((await fetch(`${base}/assets/a.js`)).headers.get('cache-control'), /immutable/);
  for (const path of ['/data/accounting.db', '/..%2fdata/accounting.db', '/%2e%2e/data/accounting.db', '/server.mjs']) assert.equal((await fetch(base + path)).status, 404, path);
});
