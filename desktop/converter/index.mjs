// Chengeeker, 2026-12-16. GPL-2.0. See ../../LICENSE.
import childProcess from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, readFile, writeFile, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {loadRules} from './rules.mjs';

// Deliberately omit executable scripts and remote providers from upstream example profiles.
const templates = new Map([
  ['clash', 'mixed-port: 7890\nallow-lan: false\nmode: Rule\nproxies: []\nproxy-groups: []\nrules: []'],
  ['singbox', JSON.stringify({inbounds: [{type: 'mixed', listen: '127.0.0.1', listen_port: 2080}], outbounds: [], route: {rules: []}})],
  ['surge', '[General]\nloglevel = notify\n[Proxy]\n[Proxy Group]\n[Rule]'],
  ['quanx', '[general]\n[dns]\n[policy]\n[server_local]\n[filter_local]'],
  ['loon', '[General]\nallow-wifi-access = false\n[Proxy]\n[Proxy Group]\n[Rule]'],
]);
const flags = ['emoji', 'list', 'scv', 'udp', 'xudp', 'tls13', 'append_type', 'sort'];
const errorResponse = (status, message) => new Response(message, {status, statusText: 'Local conversion failed'});

function preference(target, {groups, rules}) {
  return `[common]
api_mode=true
api_access_token=${randomBytes(24).toString('hex')}
enable_insert=false
enable_filter=false
${target}_rule_base=template.txt
proxy_subscription=NONE
proxy_ruleset=NONE
proxy_config=NONE
[node_pref]
clash_use_new_field_name=true
filter_deprecated_nodes=false
[managed_config]
write_managed_config=false
[surge_external_proxy]
resolve_hostname=false
[emojis]
rule=!!import:emoji.txt
[rulesets]
enabled=true
overwrite_original_rules=true
${rules.join('\n')}
[proxy_groups]
${groups.join('\n')}
[template]
template_path=.
[server]
listen=127.0.0.1
[advanced]
log_level=error
script_clean_context=true
max_allowed_download_size=16777216
enable_cache=false
`;
}

function run(binaryDir, cwd, signal) {
  signal.throwIfAborted();
  return new Promise((ok, fail) => {
    // --gen exits before the web server starts. Relative argv[0] keeps the CLI in our writable job directory.
    const child = childProcess.spawn(join(binaryDir, 'subconverter.exe'), ['--gen', '-f', 'pref.ini'], {
      argv0: 'subconverter.exe', cwd, windowsHide: true, stdio: 'ignore', shell: false,
      env: {SystemRoot: process.env.SystemRoot, TEMP: cwd, TMP: cwd, NO_PROXY: '*'},
    });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, {once: true});
    let failed = false;
    child.once('error', () => { failed = true; });
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (code !== 0 || failed || signal.aborted) fail(new Error('Local conversion failed'));
      else ok();
    });
  });
}

async function convertOnce(binaryDir, requestURL, mixedURL, signal) {
  signal.throwIfAborted();
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-f0-9]{32}$/.test(String(mixedURL)))
    return errorResponse(400, '本地订阅源地址无效。');
  const local = new URL(mixedURL);
  const params = new URL(requestURL).searchParams;
  const target = params.get('target');
  if (!templates.has(target)) return errorResponse(400, '不支持的本地订阅格式。');
  const lines = ['[desktop]', 'path=result.txt', 'target=' + target, 'url=' + local.href];
  if (target === 'surge') {
    const ver = params.get('ver') || '4';
    if (!/^[2-5]$/.test(ver)) return errorResponse(400, 'Surge 版本无效。');
    lines.push('ver=' + ver);
  }
  for (const flag of flags) {
    if (!params.has(flag)) continue;
    const value = params.get(flag);
    if (!/^(?:true|false|0|1)$/.test(value)) return errorResponse(400, '转换参数无效。');
    lines.push(flag + '=' + value);
  }
  // --gen always expands rules. Never forward the remote API URL, credentials, or arbitrary converter parameters.
  const list = ['1', 'true'].includes(params.get('list'));
  const rules = await loadRules(list ? null : params.get('config'), signal);
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'forkedg-convert-'));
  try {
    await writeFile(join(dir, 'pref.ini'), preference(target, rules), {mode: 0o600});
    await writeFile(join(dir, 'generate.ini'), lines.join('\n') + '\n', {mode: 0o600});
    await writeFile(join(dir, 'template.txt'), templates.get(target) + '\n');
    await copyFile(join(binaryDir, 'emoji.txt'), join(dir, 'emoji.txt'));
    for (const [index, data] of rules.files.entries()) await writeFile(join(dir, 'rule-' + index + '.list'), data);
    await run(binaryDir, dir, signal);
    const output = await readFile(join(dir, 'result.txt'), {encoding: 'utf8', signal});
    if (!output.trim() || output.includes(local.pathname.slice(1))) throw new Error('Invalid converter output');
    // The panel replaces the first line with its managed subscription header for Surge.
    return new Response(target === 'surge' && !list ? '# Local subscription\n' + output : output, {
      headers: {'Cache-Control': 'no-store', 'X-Local-Rules': rules.fallback ? 'fallback' : 'configured'},
    });
  } finally {
    await rm(dir, {recursive: true, force: true, maxRetries: 3});
  }
}

export function createLocalConverter({binaryDir}) {
  const dir = resolve(binaryDir);
  const shutdown = new AbortController();
  const jobs = new Set();
  return {
    convert(requestURL, mixedURL, {signal} = {}) {
      if (shutdown.signal.aborted) return Promise.resolve(errorResponse(503, '本地转换器已关闭。'));
      const task = AbortSignal.any([shutdown.signal, AbortSignal.timeout(45000), ...(signal ? [signal] : [])]);
      const job = convertOnce(dir, requestURL, mixedURL, task)
        .catch(() => errorResponse(task.aborted ? 504 : 502, '本地转换失败，请检查规则、节点和本地转换器。'))
        .finally(() => jobs.delete(job));
      jobs.add(job);
      return job;
    },
    async close() {
      shutdown.abort();
      await Promise.allSettled([...jobs]);
    },
  };
}
