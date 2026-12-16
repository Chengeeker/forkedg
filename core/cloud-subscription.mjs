// GPL-2.0. Optional read-only client downloads and one authenticated desktop upload.
import {checkReadToken, checkUploadProof, openSnapshot, readToken, snapshotLimit} from '../shared/cloud-subscription.mjs';

function reply(status, text = null, type = 'text/plain') {
  return new Response(text, {status, headers:{
    'Cache-Control':'private, no-store', 'Content-Type':type + '; charset=utf-8',
    'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
  }});
}

function format(agent) {
  if (/clash|mihomo|\bmeta\b/i.test(agent)) return 'clash';
  if (/sing-?box|\bsf[aimt]\b/i.test(agent)) return 'sb';
  return 'b64';
}

// Read only after verifying the upload proof. Enforce the same limit on chunked requests.
async function readPacket(request) {
  const length = request.headers.get('content-length');
  if (!request.body || (length !== null && !/^\d+$/.test(length))) return reply(400);
  if (Number(length) > snapshotLimit) return reply(413);
  const packet = new Uint8Array(length === null ? snapshotLimit : Number(length));
  const reader = request.body.getReader();
  let used = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value.byteLength > packet.length - used) return reply(413);
      packet.set(value, used);
      used += value.byteLength;
    }
    if (length !== null && used !== packet.length) return reply(400);
    return used === packet.length ? packet.buffer : packet.buffer.slice(0, used);
  } finally {
    reader.releaseLock();
  }
}

export async function cloudSubscription(request, url, env, uuid) {
  const put = request.method === 'PUT';
  if ((!put && request.method !== 'GET' && request.method !== 'HEAD') || request.headers.has('Origin') ||
      request.headers.has('Upgrade') || url.protocol !== 'https:' || url.port || url.href !== request.url) return null;
  const host = url.hostname;
  const secret = env.SUB_KEY;
  if (!uuid || typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return put ? reply(503) : null;

  // One atomic replacement per host. Never read or overwrite legacy configuration keys.
  const key = 'forkedg:subscription:v1:' + host;
  if (put) {
    const kv = env.SUB_KV;
    if (typeof kv?.get !== 'function' || typeof kv.put !== 'function') return reply(503);
    if (url.search || request.headers.has('Content-Encoding')) return reply(400);
    if (request.headers.get('Content-Type') !== 'application/octet-stream') return reply(415);
    if (!await checkUploadProof(secret, host, uuid, request.headers.get('X-Subscription-Proof'))) return reply(401);
    let packet;
    try {
      packet = await readPacket(request);
      if (packet instanceof Response) return packet;
      await openSnapshot(secret, host, uuid, packet, {upload:true});
    } catch { return reply(400); }
    try {
      await kv.put(key, packet);
    } catch { return reply(502); }
    return reply(200, JSON.stringify({ok:true, token:await readToken(secret, host, uuid)}), 'application/json');
  }

  const match = /^\?token=([a-f0-9]{64})(?:&(clash|sb|b64)=?|&(target=home))?$/.exec(url.search);
  if (!match || !await checkReadToken(secret, host, uuid, match[1])) return null;
  const kv = env.SUB_KV;
  if (typeof kv?.get !== 'function') return null;
  const name = match[3] ? 'home' : match[2] || format(request.headers.get('User-Agent'));
  try {
    const packet = await kv.get(key, 'arrayBuffer');
    if (!packet) return reply(404);
    const files = await openSnapshot(secret, host, uuid, packet);
    if (!Object.hasOwn(files, name)) return reply(404);
    const type = name === 'sb' ? 'application/json' : name === 'b64' ? 'text/plain' : 'application/x-yaml';
    return reply(200, request.method === 'HEAD' ? null : files[name], type);
  } catch { return reply(502); }
}
