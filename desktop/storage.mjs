// GPL-2.0, see ../LICENSE. The desktop main process supplies OS-backed encryption.
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {domainToASCII} from 'node:url';

function workerHost(input) {
  const match = typeof input === 'string' && /^(?:https:\/\/)?([^:/\\?#@%\s\x00-\x1f\x7f]+)\/?$/i.exec(input.trim());
  const host = match ? domainToASCII(match[1]).toLowerCase().replace(/\.$/, '') : '';
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1)) ||
      /\.(?:local|localhost|lan|internal|invalid|onion|arpa)$/.test(host)) {
    throw new Error('请输入有效的 Worker 域名，不要包含端口、路径或查询参数。');
  }
  return host;
}

function profile(input, previous) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('配置格式错误。');
  const value = field => Object.hasOwn(input, field) ? input[field] : previous?.[field];
  const text = (field, fallback) => {
    const raw = value(field);
    if (!previous && (raw == null || raw === '') && fallback) return fallback();
    if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) throw new Error('配置字段无效：' + field);
    return raw;
  };
  const id = text('id', randomUUID);
  if (previous && previous.id !== id) throw new Error('不能修改配置 ID。');
  const uuid = text('uuid', randomUUID).trim().toLowerCase();
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(uuid)) {
    throw new Error('请输入有效的 UUID v4。');
  }
  const secret = () => randomBytes(32).toString('base64url');
  return {id, name: text('name').trim(), host: workerHost(value('host')), uuid, admin: text('admin', secret), key: text('key', secret)};
}

// A caller-supplied ID may itself be private. Only its digest is needed for joins.
function reference(id) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('配置 ID 无效。');
  return createHash('sha256').update(id, 'utf8').digest();
}
const sameName = (a, b) => a.normalize().toLowerCase() === b.normalize().toLowerCase();

export function openStore(filename, {encrypt, decrypt}) {
  if (typeof encrypt !== 'function' || typeof decrypt !== 'function') throw new Error('本机加密服务不可用。');
  const seal = text => {
    if (typeof text !== 'string') throw new Error('KV 值必须是字符串。');
    const blob = encrypt(text);
    if (!Buffer.isBuffer(blob) || !blob.length) throw new Error('本机加密失败。');
    return blob;
  };
  const unseal = blob => decrypt(Buffer.from(blob));
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    db.exec([
      'CREATE TABLE IF NOT EXISTS profiles (ref BLOB PRIMARY KEY, data BLOB NOT NULL, active INTEGER NOT NULL DEFAULT 0) STRICT',
      'CREATE UNIQUE INDEX IF NOT EXISTS active_profile ON profiles(active) WHERE active = 1',
      'CREATE TABLE IF NOT EXISTS app_preferences (id INTEGER PRIMARY KEY CHECK(id = 1), preview INTEGER NOT NULL CHECK(preview IN (0,1))) STRICT',
      'CREATE TABLE IF NOT EXISTS kv (ref BLOB NOT NULL REFERENCES profiles(ref), key TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(ref, key)) STRICT',
    ].join(';'));
  } catch (error) {
    db.close();
    throw error;
  }

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const read = row => row ? JSON.parse(unseal(row.data)) : null;
  const list = () => db.prepare('SELECT data FROM profiles ORDER BY rowid').all().map(row => {
    const {id, name} = read(row);
    return {id, name};
  });
  function get(id) {
    if (id === null) return null;
    return read(id === undefined
      ? db.prepare('SELECT data FROM profiles WHERE active = 1').get()
      : db.prepare('SELECT data FROM profiles WHERE ref = ?').get(reference(id)));
  }
  function required(id, allowCurrent = false) {
    if (!allowCurrent && id === undefined) throw new Error('请指定配置 ID。');
    const item = get(id);
    if (!item) throw new Error('未找到配置。');
    return item;
  }
  function activate(id) {
    db.prepare('UPDATE profiles SET active = 0 WHERE active = 1').run();
    db.prepare('UPDATE profiles SET active = 1 WHERE ref = ?').run(reference(id));
  }

  const find = db.prepare('SELECT data FROM kv WHERE ref = ? AND key = ?');
  const write = db.prepare('INSERT INTO kv(ref, key, data) VALUES(?, ?, ?) ON CONFLICT(ref, key) DO UPDATE SET data = excluded.data');
  function keyOf(key) {
    if (typeof key !== 'string' || !key || key.includes('\0')) throw new Error('KV 键无效。');
    return key;
  }
  function importValues(ref, values, overwrite) {
    if (!values || typeof values !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(values))) {
      throw new Error('KV 数据格式错误。');
    }
    for (const [key, text] of Object.entries(values)) {
      keyOf(key);
      if (!overwrite && find.get(ref, key)) throw new Error('KV 中已存在同名键，未导入任何数据。');
      write.run(ref, key, seal(text));
    }
  }

  return {
    list, get,
    releasePreview: () => db.prepare('SELECT preview FROM app_preferences WHERE id=1').get()?.preview === 1,
    setReleasePreview(preview) {
      db.prepare('INSERT OR REPLACE INTO app_preferences (id,preview) VALUES (1,?)').run(preview ? 1 : 0);
    },
    // A read-only SQLite connection can pass both SELECT and BEGIN IMMEDIATE.
    // Compile and run a real write statement without matching any stored record.
    checkWritable() { db.exec('UPDATE profiles SET active = active WHERE 0'); },
    currentId: () => get()?.id ?? null,
    create(input, values = {}) {
      const item = profile(input);
      return transaction(() => {
        if (list().some(p => p.id === item.id || sameName(p.name, item.name))) throw new Error('配置名称或 ID 已存在。');
        const ref = reference(item.id);
        db.prepare('INSERT INTO profiles(ref, data) VALUES(?, ?)').run(ref, seal(JSON.stringify(item)));
        importValues(ref, values, false);
        activate(item.id);
        return item;
      });
    },
    update(id, patch) {
      return transaction(() => {
        const item = profile(patch, required(id));
        if (list().some(p => p.id !== item.id && sameName(p.name, item.name))) throw new Error('配置名称已存在。');
        db.prepare('UPDATE profiles SET data = ? WHERE ref = ?').run(seal(JSON.stringify(item)), reference(item.id));
        return item;
      });
    },
    select(id) {
      return transaction(() => {
        const item = required(id);
        activate(item.id);
        return item;
      });
    },
    kv(id) {
      // Bind once so asynchronous panel work cannot follow a later profile switch.
      const ref = reference(required(id, true).id);
      return {
        get(key) {
          const row = find.get(ref, keyOf(key));
          return row ? unseal(row.data) : null;
        },
        put(key, text) { write.run(ref, keyOf(key), seal(text)); },
      };
    },
    exportKV(id) {
      const rows = db.prepare('SELECT key, data FROM kv WHERE ref = ? ORDER BY key').all(reference(required(id, true).id));
      return Object.fromEntries(rows.map(row => [row.key, unseal(row.data)]));
    },
    importKV(id, values, {overwrite = false} = {}) {
      transaction(() => importValues(reference(required(id).id), values, overwrite === true));
    },
    close() { db.close(); },
  };
}
