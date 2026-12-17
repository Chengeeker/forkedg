// GPL-2.0. Runs in the packaged or installed Node runtime. No Electron windows are created.
import {spawn} from 'node:child_process';
import {createCipheriv, createDecipheriv, createSecretKey, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {access, mkdir} from 'node:fs/promises';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {listenBrowser} from './browser-server.mjs';
import {createLocalConverter} from './converter/index.mjs';
import {createDesktopService, origin} from './service.mjs';
import {openStore} from './storage.mjs';
import {listLanAddresses, listenSubscriptions} from './subscription-server.mjs';
import {listenInApp} from './browser-lan.mjs';

const resource = name => fileURLToPath(new URL(name, import.meta.url));
const data = join(process.env.APPDATA, 'forkedg');
const endpoint = 'http://127.0.0.1:13336/';
let tool, starting;

async function openOptimizer() {
  if (!tool) {
    const binary = resource('./cfdata/cfdata-windows-amd64.exe');
    await access(binary);
    const cwd = join(data,'cfdata');
    await mkdir(cwd,{recursive:true});
    const probe = createServer();
    probe.listen(13336,'127.0.0.1');
    await once(probe,'listening');
    await new Promise(resolve => probe.close(resolve));
    const proc = spawn(binary,['-host','127.0.0.1','-port','13336'],{cwd,windowsHide:true,stdio:'ignore'});
    tool = proc;
    proc.once('close', () => { if (tool === proc) tool = null; });
    await once(proc,'spawn');
  }
  for (let i = 0; tool && i < 50; i++) {
    try {
      const r = await fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(600)});
      await r.body?.cancel();
      if (r.ok && tool) return console.log('cfdata');
    } catch {}
    await delay(120);
  }
  throw new Error('未能启动本地优选工具。');
}

// Match the safeStorage format of this Windows package. Reject any other format.
// The launcher passes the app key through a private pipe, once per process.
async function openProfiles() {
  const path = join(data, 'profiles.sqlite');
  await access(path);
  const input = process.stdin;
  if (input.isTTY || process.stdout.isTTY) throw new Error();
  let bytes;
  while (!(bytes = input.read(32))) {
    if (input.readableEnded) throw new Error();
    await once(input, 'readable');
  }
  const key = createSecretKey(bytes);
  bytes.fill(0);
  const prefix = Buffer.from('v10');
  return openStore(path, {
    encrypt(text) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key,nonce);
      return Buffer.concat([prefix,nonce,cipher.update(text,'utf8'),cipher.final(),cipher.getAuthTag()]);
    },
    decrypt(blob) {
      if (blob.length < 31 || !blob.subarray(0,3).equals(prefix)) throw new Error();
      const cipher = createDecipheriv('aes-256-gcm',key,blob.subarray(3,15));
      cipher.setAuthTag(blob.subarray(-16));
      return Buffer.concat([cipher.update(blob.subarray(15,-16)),cipher.final()]).toString('utf8');
    },
  });
}

async function start() {
  const store = await openProfiles();
  store.checkWritable();
  store.list();
  const listen = options => process.versions.electron || options.address === '127.0.0.1'
    ? listenSubscriptions(options)
    : listenInApp(resource('../../../forkedg.exe'), options);
  const service = createDesktopService({
    store, converter:createLocalConverter({binaryDir:resource('./converter/bin/')}),
    subscriptions:{listen, addresses:listLanAddresses},
    launchCFData:() => starting ??= openOptimizer().finally(() => { starting = null; }),
  });
  const state = await service.fetch(new Request(origin + '/desktop/state'));
  if (!state.ok || !Array.isArray((await state.json()).profiles)) throw new Error();
  if (process.argv[2] === '--check') {
    await service.close();
    process.stdin.destroy();
    console.log('checked');
    return;
  }
  const server = await listenBrowser({
    service,
    onReady:() => console.log('loaded'),
    onClose:() => {
      tool?.kill();
      process.stdin.destroy();
      process.exit(0);
    },
  });
  process.stdin.on('end', () => { void server.close(); });
  process.stdin.on('data', chunk => {
    if (chunk.includes(1)) console.log(server.launch());
  });
  console.log(server.url);
}

start().catch(error => process.exit((error?.errcode & 255) === 8 ? 8 : 1));
