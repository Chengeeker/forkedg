// GPL-2.0. Only pass transport settings into the existing single-file Worker.
import {desktopFetch} from '../core/desktop-router.mjs';

export function install(worker) {
  const forward = worker.fetch.bind(worker);
  worker.fetch = desktopFetch((request, url, env, uuid, transport, ctx) => {
    const network = {UUID:uuid};
    for (const name of ['GO2SOCKS5','PROXYIP','PRELOAD_RACE_DIAL','PROXY_CONCURRENT_DIAL','TCP_CONCURRENT_DIAL','DEBUG']) {
      if (env[name] !== undefined) network[name] = env[name];
    }
    return forward(request, network, ctx);
  });
}
