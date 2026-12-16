// Chengeeker, 2026-12-16. GPL-2.0. See ../LICENSE.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const {EventEmitter, once} = require('node:events');
const fs = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {randomBytes} = require('node:crypto');
const {createServer} = require('node:http');
const source = 'http://127.0.0.1:45678/' + 'a'.repeat(32);
const request = 'https://converter.invalid/sub?url=https%3A%2F%2Fprivate.invalid%2Ftoken&target=clash';
const config = 'https://raw.githubusercontent.com/example/rules/main/config.ini';
const defaultConfig = 'https://raw.githubusercontent.com/cmliu/ACL4SSR/refs/heads/main/Clash/config/ACL4SSR_Online_Mini_MultiMode_CF.ini';

async function mockConverter(t, run, fetch = () => { throw Error('No external calls expected'); }) {
  const {createLocalConverter} = await import('../desktop/converter/index.mjs');
  const binaryDir = await fs.mkdtemp(join(tmpdir(), 'converter-test-'));
  await fs.writeFile(join(binaryDir, 'emoji.txt'), '');
  const jobs = [];
  t.mock.method(globalThis, 'fetch', fetch);
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    const child = new EventEmitter();
    child.kill = () => child.emit('close', null);
    jobs.push({file, args, options});
    run?.(child, options.cwd);
    return child;
  });
  const converter = createLocalConverter({binaryDir});
  t.after(async () => {
    await converter.close();
    await fs.rm(binaryDir, {recursive: true, force: true});
  });
  return {converter, jobs};
}

test('local generation whitelists flags, keeps URLs out of argv, cleans each work directory', async t => {
  const artifacts = [];
  const {converter, jobs} = await mockConverter(t, async (child, dir) => {
    const content = await fs.readFile(join(dir, 'generate.ini'), 'utf8');
    artifacts.push({content, pref: await fs.readFile(join(dir, 'pref.ini'), 'utf8')});
    await fs.writeFile(join(dir, 'result.txt'), 'fixture');
    child.emit('close', 0);
  });
  const options = '&scv=true&sort=false&upload=true&upload_path=secret&filter_script=private';
  const results = await Promise.all(['clash', 'surge&ver=4', 'singbox', 'quanx', 'loon']
    .map(tag => converter.convert(request.replace('clash', tag) + options, source)));
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200]);
  assert.equal(new Set(jobs.map(job => job.options.cwd)).size, 5);
  assert.equal(fetch.mock.callCount(), 0);
  assert(artifacts.some(({content}) => content.includes('ver=4')));
  for (const {content, pref} of artifacts) {
    assert(content.includes('url=' + source));
    assert.match(content, /scv=true\nsort=false/);
    assert.doesNotMatch(content + pref, /private|secret|upload|filter_script|converter\.invalid|0\.0\.0\.0/);
    assert.match(pref, /listen=127\.0\.0\.1/);
  }
  for (const {file, args, options} of jobs) {
    assert(file.endsWith('subconverter.exe'));
    assert.deepEqual(args, ['--gen', '-f', 'pref.ini']);
    assert.equal(options.windowsHide, true);
    assert.equal(options.stdio, 'ignore');
    assert.equal(options.shell, false);
    assert.equal(options.env.HTTPS_PROXY, undefined);
    await assert.rejects(fs.stat(options.cwd), {code: 'ENOENT'});
  }
});

test('rejects non-loopback, additional sources, injected options, and private templates', async t => {
  const {converter, jobs} = await mockConverter(t);
  for (const value of ['https://remote.invalid', source + '|x', source + '?extra', source + '\nurl=other',
    source.replace('127.0.0.1', '127.0.0.1@evil.invalid')]) {
    assert.equal((await converter.convert(request, value)).ok, false);
  }
  for (const extra of ['&udp=false%0Aupload=true', '&config=http://localhost/file', '&config=' + config + '?token=private']) {
    assert.equal((await converter.convert(request + extra, source)).ok, false);
  }
  assert.equal(jobs.length, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('only public rule files are fetched, localized, and isolated from private input', async t => {
  const rule = 'https://raw.githubusercontent.com/example/rules/main/first.list';
  let pref, text;
  const {converter} = await mockConverter(t, async (child, dir) => {
    pref = await fs.readFile(join(dir, 'pref.ini'), 'utf8');
    text = await fs.readFile(join(dir, 'rule-0.list'), 'utf8');
    await fs.writeFile(join(dir, 'result.txt'), 'fixture');
    child.emit('close', 0);
  }, async url => new Response(url === rule ? 'DOMAIN,example.org' :
    '[custom]\nruleset=Sample,' + rule + '\nruleset=Sample,[]FINAL\ncustom_proxy_group=Sample`select`.*'));
  assert.equal((await converter.convert(request + '&config=' + config, source)).status, 200);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [config, rule]);
  for (const call of fetch.mock.calls) assert.equal(call.arguments[1].redirect, 'error');
  assert.match(pref, /ruleset=Sample,rule-0\.list/);
  assert.equal(text, 'DOMAIN,example.org');
  assert.doesNotMatch(pref, /https:|private/);
});

test('failure never falls back to cloud, and default rules have a local fallback', async t => {
  const {converter} = await mockConverter(t, async (child, dir) => {
    await fs.writeFile(join(dir, 'result.txt'), 'fixture');
    child.emit('close', 0);
  });
  const result = await converter.convert(request + '&config=' + defaultConfig, source);
  assert.equal(result.headers.get('X-Local-Rules'), 'fallback');
  assert.equal((await converter.convert(request + '&config=' + config, source)).ok, false);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [defaultConfig, config]);
});

test('rejects script, include and private-network references in public templates', async t => {
  const templates = [
    'custom_proxy_group=Group`select`!!script:untrusted',
    'ruleset=Group,!!import:private.txt',
    'ruleset=Group,http://127.0.0.1:3333/private',
    'ruleset=Group,https://private.invalid/list',
    'ruleset=Group,https://raw.githubusercontent.com/example/rules/main/list?token=secret',
  ];
  let template;
  const {converter, jobs} = await mockConverter(t, null, async () => new Response(
    '[custom]\nruleset=Group,[]FINAL\ncustom_proxy_group=Group`select`.*\n' + template));
  for (template of templates) {
    assert.equal((await converter.convert(request + '&config=' + config, source)).status, 502);
  }
  assert.equal(jobs.length, 0);
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), Array(templates.length).fill(config));
});

test('cancelled work never starts, and results containing a local source token are discarded', async t => {
  const {converter, jobs} = await mockConverter(t, async (child, dir) => {
    await fs.writeFile(join(dir, 'result.txt'), source);
    child.emit('close', 0);
  });
  const cancelled = await converter.convert(request + '&config=' + config, source, {signal: AbortSignal.abort()});
  assert.equal(cancelled.status, 504);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(jobs.length, 0);
  const failure = await converter.convert(request, source);
  assert.equal(failure.status, 502);
  assert(!(await failure.text()).includes(source));
  await assert.rejects(fs.stat(jobs[0].options.cwd), {code: 'ENOENT'});
});

test('CLI error is generic, shutdown stops pending jobs and rejects later calls', async t => {
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  let first = true;
  const {converter, jobs} = await mockConverter(t, child => {
    if (first) { first = false; queueMicrotask(() => child.emit('close', 1)); }
    else notify();
  });
  const result = await converter.convert(request, source);
  assert.equal(result.status, 502);
  assert.doesNotMatch(await result.text(), /private|127\.0\.0\.1|token/);
  const pending = converter.convert(request, source);
  await started;
  await converter.close();
  assert.equal((await pending).ok, false);
  assert.equal((await converter.convert(request, source)).status, 503);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(jobs.length, 2);
});

test('Windows archive converts a synthetic loopback-only subscription', {skip: !process.env.SUBCONVERTER_DIR}, async t => {
  const {createLocalConverter} = await import('../desktop/converter/index.mjs');
  const converter = createLocalConverter({binaryDir: process.env.SUBCONVERTER_DIR});
  const key = '/' + randomBytes(16).toString('hex');
  const fixture = 'ss://' + Buffer.from('aes-128-gcm:fixture').toString('base64url') + '@example.invalid:443#Fixture';
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.url !== key) return res.writeHead(404).end();
    requests++;
    res.end(Buffer.from(fixture).toString('base64'));
  });
  t.after(async () => {
    await converter.close();
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + key;
  for (const tag of ['clash', 'singbox', 'surge&ver=4']) {
    const response = await converter.convert(request.replace('clash', tag), url);
    assert.equal(response.status, 200, tag);
    const output = await response.text();
    assert.match(output, /example\.invalid/, tag);
    assert(!output.includes(key));
    if (tag === 'clash') assert.match(output, /proxies:/);
    if (tag === 'singbox') assert(Array.isArray(JSON.parse(output).outbounds));
    if (tag.startsWith('surge')) assert.match(output, /\[Proxy\]/);
  }
  assert(requests >= 3);
});
