/** An app's records, files, users and sessions, all in one SQLite database. */
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 12;
const KEEP_SNAPSHOTS = 14;

export class BadRequest extends Error {}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expire_at INTEGER) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expire_at INTEGER NOT NULL) STRICT;
`;

const seconds = () => Math.floor(Date.now() / 1000);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function checkKey(key) {
  if (typeof key !== 'string' || !key || key.length > 1024) throw new BadRequest('Invalid key');
  return key;
}

function checkPath(path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || /[\u0000-\u001f]/.test(path)) throw new BadRequest('Invalid file path');
  return path;
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new BadRequest(`Use a password of at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 32, SCRYPT)).toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return timingSafeEqual(hash, await scryptAsync(password, salt, 32, SCRYPT));
}

/** `name` names the database file and its snapshots, e.g. accounting.db and backups/accounting-<date>.db. */
export function openStore(dataDir, { name = 'accounting' } = {}) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Invalid store name: ${name}`);
  mkdirSync(dataDir, { recursive: true });
  const snapshotDir = join(dataDir, 'backups');
  const db = new DatabaseSync(join(dataDir, `${name}.db`), { timeout: 5000 });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Names this copy of the books. A restore changes it, so that browsers drop
  // the copy they made of the books before the restore.
  db.prepare('INSERT OR IGNORE INTO meta VALUES (?, ?)').run('books', randomUUID());

  const q = {
    get: db.prepare('SELECT value FROM kv WHERE key = ? AND (expire_at IS NULL OR expire_at > ?)'),
    set: db.prepare('INSERT INTO kv VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expire_at = excluded.expire_at'),
    del: db.prepare('DELETE FROM kv WHERE key = ?'),
    list: db.prepare('SELECT key, value FROM kv WHERE key > ? AND key >= ? AND substr(key, 1, length(?)) = ? AND (expire_at IS NULL OR expire_at > ?) ORDER BY key LIMIT ?'),
    expire: db.prepare('DELETE FROM kv WHERE expire_at <= ?'),
    fileExists: db.prepare('SELECT 1 FROM files WHERE path = ?'),
    fileWrite: db.prepare('INSERT INTO files VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET type = excluded.type, size = excluded.size, data = excluded.data'),
    fileRead: db.prepare('SELECT type, data FROM files WHERE path = ?'),
    fileDelete: db.prepare('DELETE FROM files WHERE path = ?'),
    fileList: db.prepare('SELECT path, size FROM files WHERE substr(path, 1, length(?)) = ? ORDER BY path'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userBySession: db.prepare('SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expire_at > ?'),
  };

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const setOne = ({ key, value, expireAt = null } = {}) => {
    checkKey(key);
    if (value === undefined) throw new BadRequest('Missing value');
    if (expireAt !== null && !Number.isSafeInteger(expireAt)) throw new BadRequest('Invalid expiry');
    q.set.run(key, JSON.stringify(value), expireAt);
  };

  const kv = {
    get(key) {
      const row = q.get.get(checkKey(key), seconds());
      return row ? JSON.parse(row.value) : null;
    },
    /** All items are stored, or none. */
    set(items) {
      if (!Array.isArray(items) || items.length > 1000) throw new BadRequest('Expected up to 1000 items');
      transaction(() => items.forEach(setOne));
      return true;
    },
    del(keys) {
      if (!Array.isArray(keys) || keys.length > 1000) throw new BadRequest('Expected up to 1000 keys');
      transaction(() => keys.forEach((k) => q.del.run(checkKey(k))));
      return true;
    },
    incr(key, amount = 1) {
      if (!Number.isSafeInteger(amount)) throw new BadRequest('Invalid amount');
      return transaction(() => {
        const current = kv.get(key);
        const next = (typeof current === 'number' ? current : 0) + amount;
        q.set.run(key, JSON.stringify(next), null);
        return next;
      });
    },
    /** One page of the entries whose key starts with `prefix`; `cursor` is the last key of the page before. */
    list({ prefix = '', limit = 1000, cursor = '' } = {}) {
      if (typeof prefix !== 'string' || typeof cursor !== 'string' || !Number.isInteger(limit) || limit < 1) throw new BadRequest('Invalid list request');
      const size = Math.min(limit, 1000);
      const rows = q.list.all(cursor, prefix, prefix, prefix, seconds(), size + 1);
      const items = rows.slice(0, size).map((r) => ({ key: r.key, value: JSON.parse(r.value) }));
      return { items, cursor: rows.length > size ? items.at(-1).key : null };
    },
  };

  const files = {
    /** With `dedupe`, a taken name becomes "name (1).ext" instead of being replaced. */
    write(path, type, data, { dedupe = false } = {}) {
      checkPath(path);
      return transaction(() => {
        let target = path;
        if (dedupe) {
          const [, stem, ext] = path.match(/^(.*?)(\.[^./]*)?$/s);
          for (let n = 1; q.fileExists.get(target); n++) target = `${stem} (${n})${ext || ''}`;
        }
        q.fileWrite.run(target, type, data.length, data);
        return { path: target, name: target.split('/').pop(), size: data.length };
      });
    },
    read: (path) => q.fileRead.get(checkPath(path)) || null,
    delete: (path) => { q.fileDelete.run(checkPath(path)); return true; },
    /** The files directly inside the folder `dir` (subfolders are not listed). */
    list(dir) {
      const prefix = `${checkPath(dir).replace(/\/+$/, '')}/`;
      return q.fileList.all(prefix, prefix)
        .filter((f) => !f.path.slice(prefix.length).includes('/'))
        .map((f) => ({ path: f.path, name: f.path.slice(prefix.length), size: f.size, is_dir: false }));
    },
  };

  const describe = (u) => ({ username: u.username, uuid: `${db.prepare("SELECT value FROM meta WHERE key = 'books'").get().value}:${u.id}` });
  // The server also needs the id, to keep each person's records apart where the app wants that.
  const withId = (u) => Object.defineProperty(describe(u), 'id', { value: u.id });
  // Compared against when the username is unknown, so both cases take as long.
  const decoy = hashPassword(randomBytes(16).toString('hex'));

  const users = {
    list: () => db.prepare('SELECT username FROM users ORDER BY username').all().map((u) => u.username),
    async add(username, password) {
      if (typeof username !== 'string' || !/^[\w.@-]{1,64}$/.test(username)) throw new BadRequest('Use letters, digits, and . _ - @ in the username');
      if (q.userByName.get(username)) throw new BadRequest(`${username} already exists`);
      db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(randomUUID(), username, await hashPassword(password));
    },
    /** Also signs the user out everywhere. */
    async setPassword(username, password) {
      const user = q.userByName.get(username);
      if (!user) throw new BadRequest(`No user named ${username}`);
      const hash = await hashPassword(password);
      transaction(() => {
        db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, user.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      });
    },
    remove(username) {
      if (!db.prepare('DELETE FROM users WHERE username = ?').run(username).changes) throw new BadRequest(`No user named ${username}`);
    },
    async signIn(username, password) {
      const user = q.userByName.get(username);
      const ok = await passwordMatches(password, user?.password || await decoy);
      if (!user || !ok) return null;
      const token = randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha256(token), user.id, seconds() + SESSION_DAYS * 86400);
      return { token, user: describe(user) };
    },
    bySession(token) {
      const user = token && q.userBySession.get(sha256(token), seconds());
      return user ? withId(user) : null;
    },
    signOut: (token) => { db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token)); },
  };

  const snapshots = {
    dir: snapshotDir,
    list: () => (existsSync(snapshotDir) ? readdirSync(snapshotDir).filter((f) => new RegExp(`^${name}-.*\\.db$`).test(f)).sort() : []),
    /** Write a consistent copy of the whole database and check that it can be read. */
    create(label) {
      mkdirSync(snapshotDir, { recursive: true });
      const target = join(snapshotDir, `${name}-${label}.db`);
      const partial = `${target}.partial`;
      rmSync(partial, { force: true });
      db.prepare('VACUUM INTO ?').run(partial);
      const copy = new DatabaseSync(partial, { readOnly: true });
      try {
        const result = copy.prepare('PRAGMA integrity_check').get().integrity_check;
        if (result !== 'ok') throw new Error(`Snapshot failed its check: ${result}`);
      } finally {
        copy.close();
      }
      renameSync(partial, target);
      return target;
    },
    /** One snapshot a day; the newest dated ones are kept, and any made by hand or before a restore. */
    daily() {
      db.prepare('DELETE FROM sessions WHERE expire_at <= ?').run(seconds());
      q.expire.run(seconds());
      const today = new Date().toISOString().slice(0, 10);
      if (snapshots.list().includes(`${name}-${today}.db`)) return null;
      const made = snapshots.create(today);
      const dated = snapshots.list().filter((f) => new RegExp(`^${name}-\\d{4}-\\d\\d-\\d\\d\\.db$`).test(f));
      for (const old of dated.slice(0, -KEEP_SNAPSHOTS)) rmSync(join(snapshotDir, old));
      return made;
    },
    /** Replace the records and files with a snapshot's. Users stay as they are; everyone has to sign in again. */
    restore(file) {
      if (!existsSync(file)) throw new BadRequest(`No such file: ${file}`);
      const before = snapshots.create(`before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      db.prepare('ATTACH ? AS snap').run(file);
      try {
        transaction(() => {
          db.exec(`DELETE FROM main.kv; INSERT INTO main.kv SELECT * FROM snap.kv;
                   DELETE FROM main.files; INSERT INTO main.files SELECT * FROM snap.files;
                   DELETE FROM main.sessions;`);
          db.prepare("UPDATE main.meta SET value = ? WHERE key = 'books'").run(randomUUID());
        });
      } finally {
        db.exec('DETACH snap');
      }
      return before;
    },
  };

  return { kv, files, users, snapshots, close: () => db.close() };
}
