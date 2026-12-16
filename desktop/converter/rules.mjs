// Chengeeker, 2026-12-16. GPL-2.0. See ../../LICENSE.
// Only declarative rules are imported. Never give an external template access to the local source URL.
const defaultConfig = 'https://raw.githubusercontent.com/cmliu/ACL4SSR/refs/heads/main/Clash/config/ACL4SSR_Online_Mini_MultiMode_CF.ini';
const offline = {
  rules: ['ruleset=Select,[]FINAL'],
  groups: ['custom_proxy_group=Select`select`.*`[]DIRECT'],
  files: [],
};

async function publicFile(url, signal, limit) {
  if (!/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[\w./%-]+$/i.test(url))
    throw new Error('Expected a public rule file');
  const response = await fetch(url, {signal, redirect: 'error', credentials: 'omit'});
  if (!response.ok || !response.body) throw new Error('Rule download failed');
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > limit) throw new Error('Rule file too large');
    parts.push(part);
  }
  if (!size) throw new Error('Empty rule file');
  return Buffer.concat(parts);
}

export async function loadRules(url, signal) {
  if (!url) return offline;
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(12000)]);
  try {
    const config = (await publicFile(url, requestSignal, 128 * 1024)).toString('utf8');
    const groups = [], rules = [], sources = [];
    for (const line of config.split(/\r?\n/).map(v => v.trim())) {
      if (!line || line.startsWith(';') || line.startsWith('#') || line === '[custom]') continue;
      if (/^(?:enable_rule_generator|overwrite_original_rules)=true$/i.test(line)) continue;
      if (/[\x00-\x1f]|!!|script:|\{\{/i.test(line)) throw new Error('Unsupported rule directive');
      if (/^custom_proxy_group=[^`]+`(?:select|url-test|fallback|load-balance)`/.test(line)) {
        groups.push(line);
      } else if (/^ruleset=[^,]+,\[\]/.test(line)) {
        rules.push(line);
      } else {
        const request = /^(ruleset=[^,]+,(?:(?:surge|quanx|clash-domain|clash-ipcidr|clash-classic):)?)(https:\/\/[^,]+)(?:,\d+)?$/.exec(line);
        if (!request || sources.length >= 32) throw new Error('Unsupported rule format');
        rules.push(request[1] + 'rule-' + sources.length + '.list');
        sources.push(request[2]);
      }
    }
    if (!rules.length || !groups.length) throw new Error('Missing rules or groups');
    const files = await Promise.all(sources.map(source => publicFile(source, requestSignal, 1024 * 1024)));
    return {groups, rules, files};
  } catch (error) {
    if (url !== defaultConfig || signal.aborted) throw error;
    return {...offline, fallback: true};
  } finally {
    controller.abort();
  }
}
