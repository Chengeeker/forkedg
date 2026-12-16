// GPL-2.0. Windows runtime adapters for the existing authenticated management API.
import {randomBytes, createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {connect} from 'node:net';
import {connect as connectTLS} from 'node:tls';
import {Readable, Writable} from 'node:stream';
import {注册桌面摘要} from '../shared/runtime.mjs';

注册桌面摘要(data => createHash('md5').update(data).digest());

// This adapter is used only by the existing /admin/check diagnostics.
export function connectForCheck({hostname, port}, options) {
  const secure = options?.secureTransport === 'on';
  const address = {host: hostname.replace(/^\[|\]$/g, ''), port};
  const socket = secure ? connectTLS(address) : connect(address);
  socket.setTimeout(15000, () => socket.destroy(new Error('连接检查超时')));
  const opened = once(socket, secure ? 'secureConnect' : 'connect');
  opened.catch(() => {});
  const closed = new Promise(resolve => socket.once('close', resolve));
  return {
    readable: Readable.toWeb(socket), writable: Writable.toWeb(socket),
    opened, closed, close() { socket.destroy(); return closed; },
  };
}

// Only the short-lived converter process needs HTTP. No login or management API is exposed.
export async function convertLocal(converter, requestURL, loadMixed) {
  if (!converter) throw new Error('本地转换组件不可用，请重新解压完整应用。');
  const parsed = new URL(requestURL);
  const callback = new URL(parsed.searchParams.get('url'));
  if (callback.pathname !== '/sub' || callback.searchParams.get('target') !== 'mixed') {
    throw new Error('订阅转换请求无效。');
  }
  const result = await loadMixed(callback);
  if (!result.ok) throw new Error('无法生成本地节点列表。');
  const mixed = Buffer.from(await result.arrayBuffer());
  if (!mixed.length) throw new Error('节点列表为空。');
  const path = '/' + randomBytes(16).toString('hex');
  const server = createServer((req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.url !== path ||
        !['GET', 'HEAD'].includes(req.method) || req.headers.origin) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {'Content-Type': 'text/plain', 'Content-Length': mixed.length, 'Cache-Control': 'no-store'});
    res.end(req.method === 'GET' ? mixed : undefined);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const source = 'http://127.0.0.1:' + server.address().port + path;
    // Discard the configured cloud backend and callback token before starting the converter.
    const options = new URL('http://127.0.0.1/sub');
    options.search = parsed.search;
    options.searchParams.set('url', source);
    return await converter.convert(options.href, source, {signal: AbortSignal.timeout(90000)});
  } finally {
    server.close();
    server.closeAllConnections();
    mixed.fill(0);
  }
}
