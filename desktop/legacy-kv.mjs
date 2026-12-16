// GPL-2.0. One-time, read-only import from the original Pages namespace.
const id = /^[a-f\d]{32}$/i;

// Return only the KV mapping expected by importLegacy. Never pass API errors,
// account details, request headers or the temporary read token to the store.
export async function readLegacyKV({accountId, namespaceId, token, host, uuid}) {
  if (typeof accountId !== 'string' || !id.test(accountId) ||
      typeof namespaceId !== 'string' || !id.test(namespaceId)) {
    throw new Error('账户 ID 和旧 KV 命名空间 ID 应各为 32 位十六进制字符。');
  }
  if (typeof token !== 'string' || !/^[!-~]{1,1024}$/.test(token)) {
    throw new Error('请输入有效的 Cloudflare 只读 API 令牌。');
  }
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId +
    '/storage/kv/namespaces/' + namespaceId + '/values/';
  const signal = AbortSignal.timeout(30000);
  let remaining = 16 * 1024 * 1024;
  async function get(key) {
    let response;
    try {
      response = await fetch(base + key, {
        method:'GET', redirect:'error', headers:{Authorization:'Bearer ' + token},
        cache:'no-store', credentials:'omit', signal,
      });
    } catch {
      throw new Error('无法连接 Cloudflare API，请检查网络后重试。');
    }
    if (response.status !== 200 || response.redirected) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 404 && key === 'ADD.txt') return null;
      if (response.status === 404) throw new Error('未找到旧 config.json，请检查账户 ID、旧 KV 命名空间和数据是否仍在。');
      if ([401,403].includes(response.status)) throw new Error('读取被拒绝，请检查令牌及该账户的 Workers KV Storage Read 权限。');
      if (response.status === 429) throw new Error('Cloudflare 请求过于频繁，请稍后重试。');
      throw new Error('无法读取旧 KV，请核对账户 ID 和命名空间 ID。');
    }
    const decoder = new TextDecoder('utf-8', {fatal:true});
    let text = '';
    try {
      for await (const chunk of response.body) {
        remaining -= chunk.byteLength;
        if (remaining < 0) break;
        text += decoder.decode(chunk, {stream:true});
      }
      if (remaining >= 0) return text + decoder.decode();
    } catch {
      throw new Error('旧 KV 读取中断或内容不是有效的 UTF-8 文本。');
    }
    throw new Error('旧配置和节点合计不能超过 16 MB。');
  }

  const source = await get('config.json');
  let config;
  try { config = JSON.parse(source); }
  catch { throw new Error('旧 KV 中的 config.json 格式无效。'); }
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      !['HOST','UUID','优选订阅生成','订阅转换配置'].some(key => Object.hasOwn(config, key))) {
    throw new Error('此命名空间中没有可识别的旧配置。');
  }
  if (!host && !config.HOST) throw new Error('旧配置缺少域名，请填写你的 Pages 域名。');
  if (!uuid && !config.UUID) throw new Error('旧配置缺少 UUID，请填写原站点的 UUID。');
  config.HOST ??= '';
  config.UUID ??= '';
  // Some old panel exports embedded credentials in config.json as well.
  delete config.CF;
  delete config.TG;
  const values = {'config.json': JSON.stringify(config)};
  const addresses = await get('ADD.txt');
  if (addresses !== null) values['ADD.txt'] = addresses;
  return {text: JSON.stringify(values)};
}
