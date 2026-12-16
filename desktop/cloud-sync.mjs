// GPL-2.0. Only an explicit action in an unlocked desktop session can publish.
import {createHash, randomBytes} from 'node:crypto';
import {readToken, sealSnapshot, uploadProof} from '../shared/cloud-subscription.mjs';

// The local record is encrypted by the profile store and included in .fkg backups.
const record = 'desktop.cloud.v1';
function readState(kv) {
  let state;
  try { state = JSON.parse(kv.get(record)); } catch {}
  return typeof state?.secret === 'string' && /^[0-9a-f]{64}$/.test(state.secret) ? state : null;
}

export function copyCloudKey(kv) {
  const state = readState(kv);
  if (state) return state.secret;
  const secret = randomBytes(32).toString('hex');
  kv.put(record, JSON.stringify({secret}));
  return secret;
}

function fingerprint(kv) {
  return createHash('sha256').update(kv.get('config.json') || '').update('\0')
    .update(kv.get('ADD.txt') || '').digest('hex');
}

export async function cloudStatus({host, uuid}, kv) {
  const state = readState(kv);
  if (!state?.syncedAt || state.host !== host || state.uuid !== uuid) {
    return {host, base:null, syncedAt:null, dirty:false, home:false};
  }
  const token = await readToken(state.secret, host, uuid);
  return {host, base:'https://' + host + '/sub?token=' + token, syncedAt:state.syncedAt,
    dirty:state.fingerprint !== fingerprint(kv), home:state.home === true};
}

const failures = {
  400:'副本验证失败，请确认应用与 Pages 包版本一致，并校准电脑时间。',
  401:'同步验证失败，请核对 UUID、SUB_KEY、域名和电脑时间。',
  403:'域名拒绝同步，请检查站点访问限制。',
  404:'未找到同步接口，请检查域名并重新部署新版 Pages ZIP。',
  405:'此站点不支持同步，请重新部署新版 Pages ZIP。',
  413:'订阅副本过大，请减少节点或规则。',
  502:'云端保存失败，请检查 KV 写入额度，稍后重试。',
  503:'请在 Pages 生产环境配置 UUID、SUB_KEY 和 SUB_KV，保存后重新部署。',
};

async function publish(host, packet, proof, token, signal) {
  let response;
  try {
    response = await fetch('https://' + host + '/sub', {
      method:'PUT', body:packet, redirect:'error', credentials:'omit', cache:'no-store',
      headers:{'Content-Type':'application/octet-stream', 'X-Subscription-Proof':proof},
      signal:AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    });
  } catch {
    throw new Error('同步未确认，请检查 HTTPS 域名、网络和登录状态。');
  }
  if (response.status !== 200 || !/^application\/json\b/i.test(response.headers.get('Content-Type'))) {
    await response.body?.cancel().catch(() => {});
    throw new Error(failures[response.status] || '站点响应异常，请核对域名和新版 Pages 部署。');
  }
  // Do not persist a "synced" flag based on an unrelated website's 200 response.
  try {
    const reader = response.body.getReader();
    const parts = [];
    let length = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if ((length += value.byteLength) > 2048) { await reader.cancel(); throw new Error(); }
      parts.push(value);
    }
    const result = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (result.ok === true && result.token === token) return;
  } catch {}
  throw new Error('未收到当前站点的同步确认，请核对域名和 Pages 包版本。');
}

export async function syncCloud(profile, kv, generate, isCurrent, signal) {
  const {host, uuid} = profile;
  const secret = readState(kv)?.secret;
  if (!secret) throw new Error('请先复制 SUB_KEY，在 Pages 中配置并重新部署。');
  const original = fingerprint(kv);
  const ensureCurrent = () => {
    if (!isCurrent() || signal.aborted) throw new Error('会话已结束，请重新登录后同步。');
    if (original !== fingerprint(kv)) throw new Error('配置在生成期间发生变化，请重新同步。');
  };
  const files = {};
  async function render(format, name) {
    ensureCurrent();
    try {
      const result = await generate(format);
      if (result.status !== 200 || result.redirected) throw new Error();
      const value = await result.text();
      if (format === 'b64') {
        if (!Buffer.from(value, 'base64').toString().includes('://')) throw new Error();
      } else if (format === 'sb') {
        const {outbounds} = JSON.parse(value);
        if (!Array.isArray(outbounds) || !outbounds.length) throw new Error();
      } else if (!/^proxies:\s*\S/m.test(value)) throw new Error();
      return value;
    } catch {
      throw new Error(name + ' 生成失败，请检查已保存的节点、规则和本地转换器。云端副本未更改。');
    }
  }
  files.b64 = await render('b64', '节点列表');
  files.clash = await render('clash', 'Clash');
  files.sb = await render('sb', 'sing-box');
  if (JSON.parse(kv.get('config.json') || '{}').订阅转换配置?.免费家宽 === true) {
    files.home = await render('target=home', '家宽订阅');
  }
  const packet = await sealSnapshot(secret, host, uuid, files);
  const proof = await uploadProof(secret, host, uuid);
  const token = await readToken(secret, host, uuid);
  ensureCurrent();
  await publish(host, packet, proof, token, signal);
  if (!isCurrent() || signal.aborted) throw new Error('会话已结束，请重新登录后确认同步状态。');
  kv.put(record, JSON.stringify({secret, host, uuid, syncedAt:Date.now(), fingerprint:original, home:!!files.home}));
  return cloudStatus(profile, kv);
}
