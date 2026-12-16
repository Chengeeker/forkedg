// GPL-2.0, see ../LICENSE. Backups are portable between OS accounts.
import {createCipheriv, createDecipheriv, randomBytes, scrypt} from 'node:crypto';
import {promisify} from 'node:util';

// v1: authenticated header, salt (16), nonce (12), ciphertext, GCM tag (16).
// Parameters belong to the format version and never come from untrusted files.
const header = Buffer.from('FKGDBK01');
const derive = promisify(scrypt);
function deriveKey(password, salt) {
  if (typeof password !== 'string' || password.length < 8 || !password.trim()) {
    throw new Error('备份口令至少需要 8 个字符。');
  }
  return derive(password, salt, 32, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function parse(text, field) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    // Native parse errors may include a snippet of an imported credential.
    throw new Error(field + ' 的 JSON 格式无效。');
  }
}
function checkKV(values) {
  if (!isObject(values) || !Object.values(values).every(value => typeof value === 'string')) {
    throw new Error('KV 格式无效，键值必须是原始字符串。');
  }
}

export async function exportBackup(store, id, password) {
  const profile = store.get(id);
  if (!profile) throw new Error('未找到要备份的配置。');
  const kv = store.exportKV(profile.id);
  const salt = randomBytes(16), nonce = randomBytes(12);
  const key = await deriveKey(password, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(header);
    const data = cipher.update(JSON.stringify({profile, kv}), 'utf8');
    return Buffer.concat([header, salt, nonce, data, cipher.final(), cipher.getAuthTag()]);
  } finally {
    key.fill(0);
  }
}

export async function restoreBackup(store, buffer, password, name) {
  if (!(buffer instanceof Uint8Array) || buffer.length <= 52 || !header.equals(buffer.subarray(0, 8))) {
    throw new Error('不支持的备份格式或版本，或备份文件不完整。');
  }
  const file = Buffer.from(buffer);
  const key = await deriveKey(password, file.subarray(8, 24));
  let plain, payload;
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, file.subarray(24, 36), {authTagLength: 16});
    cipher.setAAD(header);
    cipher.setAuthTag(file.subarray(-16));
    plain = cipher.update(file.subarray(36, -16));
    cipher.final(); // No plaintext is interpreted until the tag is verified.
    payload = parse(plain.toString('utf8'), '备份');
  } catch {
    throw new Error('备份口令错误或文件已损坏。');
  } finally {
    key.fill(0);
    plain?.fill(0);
  }
  const profile = payload?.profile;
  if (!isObject(profile) || !['host', 'uuid', 'admin', 'key'].every(k => typeof profile[k] === 'string' && profile[k])) {
    throw new Error('备份缺少必要配置。');
  }
  checkKV(payload.kv);
  const {host, uuid, admin, key: quickKey} = profile;
  return store.create({name, host, uuid, admin, key: quickKey}, payload.kv);
}

const credentialFields = {
  CF: ['Email', 'GlobalAPIKey', 'AccountID', 'APIToken', 'UsageAPI'],
  TG: ['BotToken', 'ChatID'],
};

function migrateCredentials(config, kv, group) {
  const filename = group.toLowerCase() + '.json';
  const embedded = config[group] ?? {};
  const raw = Object.hasOwn(kv, filename) ? parse(kv[filename], filename) : null;
  if (!isObject(embedded) || (Object.hasOwn(kv, filename) && !isObject(raw))) {
    throw new Error(filename + ' 格式无效。');
  }
  const fields = credentialFields[group];
  const original = JSON.stringify(raw);
  for (const item of raw ? [embedded, raw] : [embedded]) {
    for (const field of fields) {
      if (item[field] == null) continue;
      if (field === 'ChatID' && Number.isSafeInteger(item[field])) continue;
      if (typeof item[field] !== 'string') throw new Error(filename + ' 凭据格式无效。');
      if (/[*•…]/.test(item[field])) item[field] = null;
    }
  }
  // The admin export contains display values. Never replace an independent KV record with them.
  if (raw) {
    const cleaned = JSON.stringify(raw);
    if (cleaned !== original) kv[filename] = cleaned;
  }
  else if (fields.some(field => embedded[field])) {
    kv[filename] = JSON.stringify(Object.fromEntries(fields.map(field => [field, embedded[field] ?? null])));
  }
}

export function importLegacy(store, text, {name, admin, host, uuid}) {
  const source = parse(text, '旧配置');
  if (!isObject(source)) throw new Error('仅支持旧版 config.json 或包含 config.json 的 KV 字符串映射。');
  const mapped = Object.hasOwn(source, 'config.json');
  const kv = mapped ? source : {};
  checkKV(kv);
  // A legacy import must never supply the publishing key for a new desktop installation.
  delete kv['desktop.cloud.v1'];
  const config = mapped ? parse(kv['config.json'], 'config.json') : source;
  if (!isObject(config) || !Object.hasOwn(config, 'HOST') || !Object.hasOwn(config, 'UUID')) {
    throw new Error('仅支持包含 HOST 和 UUID 的旧版 config.json 或其 KV 字符串映射。');
  }
  const target = host || config.HOST;
  const identity = uuid || config.UUID;
  if (typeof target !== 'string' || !target.trim() || typeof identity !== 'string' || !identity.trim()) {
    throw new Error('旧配置必须包含可用的 HOST 和 UUID。');
  }
  if (config.PATH != null && typeof config.PATH !== 'string') throw new Error('旧配置 PATH 格式无效。');
  if (config.HOSTS != null && (!Array.isArray(config.HOSTS) || !config.HOSTS.every(value => typeof value === 'string'))) {
    throw new Error('旧配置 HOSTS 格式无效。');
  }
  for (const field of ['订阅转换配置', '反代', 'TG', '优选订阅生成']) {
    config[field] ??= {};
    if (!isObject(config[field])) throw new Error('旧配置字段格式无效：' + field);
  }
  config.反代.SOCKS5 ??= {};
  config.优选订阅生成.本地IP库 ??= {};
  if (!isObject(config.反代.SOCKS5) || !isObject(config.优选订阅生成.本地IP库)) throw new Error('旧配置字段格式无效。');
  for (const group of Object.keys(credentialFields)) migrateCredentials(config, kv, group);
  if (Object.hasOwn(kv, 'log.json') && !Array.isArray(parse(kv['log.json'], 'log.json'))) {
    throw new Error('log.json 必须是日志数组。');
  }
  const originalHost = config.HOST;
  config.HOST = new URL(/^https:\/\//i.test(target.trim()) ? target.trim() : 'https://' + target.trim()).hostname.replace(/\.$/, '');
  if (host && originalHost !== config.HOST) config.HOSTS = [config.HOST];
  config.UUID = identity.trim().toLowerCase();
  kv['config.json'] = JSON.stringify(config, null, 2);
  return store.create({name, host: target, uuid: config.UUID, admin}, kv);
}
