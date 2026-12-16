// GPL-2.0. Web Crypto only: this wire format is shared by Electron and Pages.
export const snapshotLimit = 8 * 1024 * 1024;
const skew = 5 * 60 * 1000;
const encoder = new TextEncoder();
const hex = buffer => Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, '0')).join('');
const bytes = value => Uint8Array.from(value.match(/../g), pair => parseInt(pair, 16));
const label = (purpose, host, uuid) => encoder.encode(JSON.stringify([
  'forkedg-subscription-v1', purpose, host.toLowerCase(), uuid.toLowerCase(),
]));

async function hmacKey(secret) {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) throw new Error('SUB_KEY 格式无效。');
  return crypto.subtle.importKey('raw', bytes(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign','verify']);
}

async function derive(secret, host, uuid, purpose) {
  return crypto.subtle.sign('HMAC', await hmacKey(secret), label(purpose, host, uuid));
}

export async function readToken(secret, host, uuid) {
  return hex(await derive(secret, host, uuid, 'read'));
}

export async function checkReadToken(secret, host, uuid, token) {
  return /^[a-f0-9]{64}$/.test(token) &&
    crypto.subtle.verify('HMAC', await hmacKey(secret), bytes(token), label('read', host, uuid));
}

// Authenticate before accepting a body. The packet itself is separately authenticated by AES-GCM.
export async function uploadProof(secret, host, uuid) {
  const stamp = Date.now();
  return stamp + '.' + hex(await derive(secret, host, uuid, 'put:' + stamp));
}

export async function checkUploadProof(secret, host, uuid, proof) {
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(proof);
  return !!match && Math.abs(Date.now() - Number(match[1])) <= skew &&
    crypto.subtle.verify('HMAC', await hmacKey(secret), bytes(match[2]), label('put:' + match[1], host, uuid));
}

function checkFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files) ||
      !['clash','sb','b64'].every(name => Object.hasOwn(files, name)) ||
      Object.entries(files).some(([name, text]) => !['clash','sb','b64','home'].includes(name) ||
        typeof text !== 'string' || !text.trim() || /^\s*</.test(text))) {
    throw new Error('订阅副本缺少有效的配置文件。');
  }
}

async function cipherKey(secret, host, uuid) {
  const material = await derive(secret, host, uuid, 'encrypt');
  return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt','decrypt']);
}

export async function sealSnapshot(secret, host, uuid, files) {
  checkFiles(files);
  const body = encoder.encode(JSON.stringify({created: Date.now(), files}));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const length = body.length + iv.length + 16;
  if (length > snapshotLimit) throw new Error('订阅副本超过 8 MiB，请减少节点或规则。');
  const packet = new Uint8Array(length);
  const key = await cipherKey(secret, host, uuid);
  packet.set(iv);
  packet.set(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, body)), iv.length);
  return packet;
}

export async function openSnapshot(secret, host, uuid, buffer, {upload = false} = {}) {
  if (buffer.byteLength <= 28 || buffer.byteLength > snapshotLimit) throw new Error('订阅副本大小无效。');
  const packet = new Uint8Array(buffer);
  const key = await cipherKey(secret, host, uuid);
  const body = await crypto.subtle.decrypt({name:'AES-GCM', iv:packet.subarray(0,12)}, key, packet.subarray(12));
  const {created, files} = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(body));
  // Freshness applies only at publication. Offline clients can refresh an older stored snapshot.
  if (!Number.isSafeInteger(created) || (upload && Math.abs(Date.now() - created) > skew)) {
    throw new Error('订阅副本时间无效。');
  }
  checkFiles(files);
  return files;
}
