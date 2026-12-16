// GPL-2.0. Windows Actions only: node desktop/smoke.cjs <absolute path to the packaged exe>.
'use strict';
const {randomBytes} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const origin = 'https://desktop.forkedg.invalid';
const host = 'node.example';
const name = '示例站点';
const address = '192.0.2.44:443#sample';
const password = randomBytes(24).toString('hex');
const screenshots = path.resolve(__dirname, '..', 'build', 'smoke');
const executablePath = process.argv[2];

let stage = 'validate packaged executable';
function step(next) {
  stage = next;
  console.log('[desktop smoke] ' + next);
}
function check(ok) {
  if (!ok) throw new Error('Unexpected application state');
}

// Keep credentials, generated links and local IP information out of CI artifacts.
async function capture(page, filename) {
  await page.screenshot({
    path: path.join(screenshots, filename + '.png'), animations: 'disabled', caret: 'hide',
    mask: [page.locator('input[type=password]:visible, #nodeUUID:visible, #LinkURL:visible, #uuid:visible, ' +
      '#qrcodeContainer:visible, .network-info-content:visible, .toast:visible')],
    maskColor: '#dce1e8',
  });
}

async function open(userData, run) {
  step('launch isolated Electron process');
  const app = await require('playwright-core')._electron.launch({
    executablePath,
    args: ['--user-data-dir=' + userData, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    timeout: 60000,
  });
  try {
    const page = await app.firstWindow({timeout: 45000});
    page.setDefaultTimeout(20000);
    step('verify isolated profile and block external data');
    const actual = await app.evaluate(({app, session}, local) => {
      const denyExternal = (details, callback) => callback({cancel: new URL(details.url).origin !== local});
      for (const s of [session.defaultSession, session.fromPartition('forkedg-window')]) {
        s.webRequest.onBeforeRequest({urls: ['https://*/*', 'http://*/*']}, denyExternal);
      }
      // Main-process fetch is separate from Chromium. All fixtures use local assets and KV.
      globalThis.fetch = async () => { throw new Error('Desktop smoke is offline'); };
      return app.getPath('userData');
    }, origin);
    check(path.resolve(actual).toLowerCase() === path.resolve(userData).toLowerCase());
    await page.waitForURL(origin + '/desktop');
    page.on('dialog', dialog => dialog.dismiss().catch(() => {}));
    const trace = [];
    const known = ['/login', '/admin', '/admin/config.json', '/desktop/state'];
    page.on('response', response => {
      const target = new URL(response.url());
      if (target.origin === origin && known.includes(target.pathname)) {
        trace.push([response.request().method(), target.pathname, response.status()]);
      }
    });
    page.on('pageerror', () => trace.push(['renderer exception']));
    try {
      await run(app, page);
    } catch (error) {
      console.error('[desktop smoke] recent local API status', JSON.stringify(trace.slice(-10)));
      throw error;
    }
  } finally {
    await app.close();
  }
}

async function login(page, firstRun) {
  step('sign in via the bundled login form');
  await page.waitForURL(origin + '/login');
  const input = page.locator('#password:enabled');
  await input.waitFor();
  // The login card animates on each launch. Wait for the same ready state with or without a screenshot.
  await page.evaluate(async () => {
    const motions = document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime));
    await Promise.allSettled(motions.map(a => a.finished));
  });
  if (firstRun) await capture(page, '02-login');
  await input.fill(password);
  step('submit the password and check the local response');
  const [result] = await Promise.all([
    page.waitForResponse(response => response.url() === origin + '/login' && response.request().method() === 'POST'),
    page.locator('#loginBtn').click(),
  ]);
  check(result.status() === 200 && result.headers()['content-type']?.includes('application/json'));
  step('wait for the administration document');
  await page.waitForURL(origin + '/admin', {waitUntil:'commit'});
  step('verify the original admin panel and site identity');
  await page.waitForFunction(() => Boolean(document.querySelector('#LinkURL')?.value &&
    document.querySelector('#nodeHost')?.value && document.querySelector('#nodeUUID')?.value), undefined, {polling:100});
  check(await page.evaluate(expected => {
    const link = new URL(document.querySelector('#LinkURL').value);
    return link.hostname === expected && document.querySelector('#nodeHost').value === expected &&
      Boolean(document.querySelector('#nodeUUID').value) && typeof window.L?.map === 'function' &&
      typeof window.QRCode === 'function';
  }, host));
}

async function settings(page, save) {
  return page.evaluate(async ({save, host, address}) => {
    async function api(route, body) {
      const result = await fetch('/admin/' + route, {
        method: body ? 'POST' : 'GET', body, redirect: 'error', cache: 'no-store',
      });
      if (!result.ok) throw new Error('Local API failure');
      return result;
    }
    const config = await (await api('config.json')).json();
    if (config.HOST !== host || !config.UUID || !config.优选订阅生成?.TOKEN) throw new Error('Missing identity');
    if (save) {
      config.优选订阅生成.local = true;
      config.优选订阅生成.本地IP库.随机IP = false;
      config.优选订阅生成.SUBNAME = '离线示例';
      await api('ADD.txt', address);
      await api('config.json', JSON.stringify(config));
    }
    const current = await (await api('config.json')).json();
    if (current.优选订阅生成.SUBNAME !== '离线示例' || current.优选订阅生成.本地IP库.随机IP ||
        (await (await api('ADD.txt')).text()) !== address) throw new Error('Missing saved settings');
    const identity = current.UUID + '/' + current.优选订阅生成.TOKEN;
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)))).join('.');
  }, {save, host, address});
}

async function checkQR(page) {
  step('generate the single-node QR with the packaged library');
  await page.locator('button[onclick="showQRCode(\'LinkURL\')"]').click();
  await page.locator('#qrcodeModal.show').waitFor();
  check(await page.evaluate(() => {
    const canvas = document.querySelector('#qrcodeContainer canvas');
    if (!canvas || canvas.width < 100 || canvas.height < 100) return false;
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0, light = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (!pixels[i + 3]) continue;
      if (pixels[i] < 32) dark++;
      if (pixels[i] > 223) light++;
    }
    return Math.min(dark, light) > canvas.width * canvas.height * 0.1;
  }));
  await page.locator('#qrcodeModal .modal-close').click();
  await page.locator('#qrcodeModal').waitFor({state: 'hidden'});
}

async function download(app, button, filename) {
  // Listen on the same in-memory session as BrowserWindow, not Electron's default session.
  await app.evaluate(({session}, destination) => {
    const renderer = session.fromPartition('forkedg-window');
    globalThis.smokeDownload = new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 20000);
      renderer.once('will-download', (_event, item) => {
        item.setSavePath(destination);
        item.once('done', (_event, state) => {
          clearTimeout(timer);
          resolve(state === 'completed');
        });
      });
    });
  }, filename);
  await button.click();
  check(await app.evaluate(() => globalThis.smokeDownload));
  return fs.readFile(filename, 'utf8');
}

async function smoke(dir) {
  let fingerprint;
  await open(dir, async (app, page) => {
    step('create a new local site with a generated UUID');
    await page.locator('#setup').waitFor();
    await capture(page, '01-setup');
    await page.locator('#setup [name=name]').fill(name);
    await page.locator('#setup [name=host]').fill(host);
    await page.locator('#setup [name=generate]').check();
    await page.locator('#setup [name=secret]').fill(password);
    await page.locator('#save').click();
    await login(page, true);
    await capture(page, '03-panel');
    await checkQR(page);
    step('save a deterministic, offline subscription fixture');
    fingerprint = await settings(page, true);
    step('download the node list from the admin panel');
    const text = await download(app, page.locator('button[onclick*="nodes.txt"]'), path.join(dir, 'nodes.txt'));
    check(text.includes(host) && text.includes('192.0.2.44:443') && !text.includes('desktop.forkedg.invalid'));
    step('open desktop management and export the same content as Base64');
    await page.locator('a.desktop-manage').click();
    await page.waitForURL(origin + '/desktop');
    await page.locator('#unlocked').waitFor();
    check(await page.locator('#host').textContent() === host);
    await capture(page, '04-management');
    await page.locator('#export select').selectOption('b64');
    const b64 = await download(app, page.locator('#export button'), path.join(dir, 'base64.txt'));
    check(Buffer.from(b64, 'base64').toString() === text);
  });

  await open(dir, async (_app, page) => {
    step('verify a restart preserves the profile but requires a new login');
    await page.locator('#locked').waitFor();
    check(await page.locator('#title').textContent() === name);
    check(await page.locator('#panel').getAttribute('href') === '/login');
    await page.locator('#panel').click();
    await login(page, false);
    step('verify persistent identity, settings and saved addresses');
    check(await settings(page, false) === fingerprint);
  });
}

async function main() {
  check(process.platform === 'win32' && path.isAbsolute(executablePath) && (await fs.stat(executablePath)).isFile());
  await fs.mkdir(screenshots, {recursive: true});
  const root = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(root, 'forkedg-smoke-'));
  try {
    await smoke(dir);
  } finally {
    if (path.dirname(path.resolve(dir)) === root && path.basename(dir).startsWith('forkedg-smoke-')) {
      await fs.rm(dir, {recursive: true, force: true, maxRetries: 6, retryDelay: 300});
    }
  }
  step('passed');
}

main().catch(error => {
  // Playwright errors can contain typed values, URLs or page content. Print only the phase.
  console.error('[desktop smoke] ' + (error?.name === 'TimeoutError' ? 'Timed out' : 'Failed') + ' at ' + stage);
  process.exitCode = 1;
});
