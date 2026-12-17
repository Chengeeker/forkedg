// GPL-2.0. Keep the LAN socket in the packaged application even when the
// browser panel and the encrypted store use the machine's Node runtime.
import {fork} from 'node:child_process';
import {listenSubscriptions} from './subscription-server.mjs';

const formats = new Set(['b64','clash','sb','target=home','surge','quanx','loon']);

export async function listenInApp(executable, {address, token, generate, port = 13337}) {
  const child = fork(import.meta.filename, ['--subscriptions'], {
    execPath:executable, execArgv:[], windowsHide:true, stdio:['ignore','ignore','ignore','ipc'],
    env:{SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP, ELECTRON_RUN_AS_NODE:'1'},
  });
  const ready = Promise.withResolvers();
  const exited = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', () => { if (!child.pid) resolve(); });
  });
  const fail = () => ready.reject(new Error('无法启动局域网订阅。'));
  child.on('error',fail);
  child.once('exit',fail);
  child.once('disconnect',fail);
  let closing;
  function close() {
    return closing ??= (async () => {
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => child.kill(),3000);
      await exited;
      clearTimeout(timer);
    })();
  }
  child.on('message', async message => {
    if (closing) return;
    if (message.ready) return ready.resolve(message.base);
    const {id, query} = message;
    if (!Number.isSafeInteger(id) || !formats.has(query)) return;
    let reply = {id,status:502};
    try {
      const result = await generate(query);
      if (result.status === 200 && !result.redirected && !result.headers.has('location') &&
          !/html/i.test(result.headers.get('content-type') || '')) {
        reply = {id,status:200,text:await result.text()};
      } else {
        await result.body?.cancel();
        if ([401,403].includes(result.status)) reply.status = result.status;
      }
    } catch {}
    if (!closing && child.connected) child.send(reply, error => { if (error) void close(); });
  });
  const timer = setTimeout(fail,10000);
  try {
    child.send({address,token,port}, error => { if (error) fail(); });
    const base = await ready.promise;
    return {base,close,get closed() { return !child.connected; }};
  } catch (error) {
    await close();
    throw error;
  } finally { clearTimeout(timer); }
}

// The child has no access to the parent's profile key or management cookie.
if (process.send && process.argv[1] === import.meta.filename && process.argv[2] === '--subscriptions') {
  let next = 0;
  const pending = new Map();
  process.once('disconnect', () => process.exit(0));
  process.once('message', async ({address,token,port}) => {
    process.on('message', ({id,status,text}) => {
      const resolve = pending.get(id);
      if (!resolve) return;
      pending.delete(id);
      resolve(new Response(text,{status}));
    });
    try {
      const listener = await listenSubscriptions({address,token,port,generate(query) {
        return new Promise(resolve => {
          const id = ++next;
          pending.set(id,resolve);
          process.send({id,query});
        });
      }});
      process.send({ready:true,base:listener.base});
    } catch { process.exit(1); }
  });
}
