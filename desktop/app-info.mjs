// SPDX-License-Identifier: GPL-2.0-only
import {readFile} from 'node:fs/promises';

const repo = 'Chengeeker/forkedg';
const releaseURL = 'https://api.github.com/repos/' + repo + '/releases';
const text = rel => readFile(new URL(rel, import.meta.url), 'utf8');
export const version = JSON.parse(await text('./package.json')).version;

const notices = new Map([
  ['project', ['forkedg', 'GPL-2.0-only', '../LICENSE']],
  ['electron', ['Electron', 'MIT', './ui/vendor/electron-LICENSE.txt']],
  ['chromium', ['Chromium 与运行时组件', '第三方声明', './ui/vendor/chromium-NOTICES.txt']],
  ['qr', ['qrcodejs-kx 1.0.2', 'MIT', './ui/vendor/qrcode-LICENSE.txt']],
  ['leaflet', ['Leaflet 1.9.4', 'BSD-2-Clause', './ui/vendor/leaflet-LICENSE.txt']],
  ['converter', ['subconverter 0.9.9', 'GPL-3.0', './converter/bin/LICENSE']],
  ['cfdata', ['CFData-WEB 1.8.5', 'GPL-3.0-or-later', './cfdata/LICENSE']],
]);
export function describe(preview) {
  return {version, preview, notices:[...notices].map(([id, [name, license]]) => ({id, name, license}))};
}
export async function documentText(id) {
  if (id === 'privacy') return text('./privacy.txt');
  const entry = notices.get(id);
  if (!entry) return null;
  return text(entry[2]);
}

function parse(input) {
  if (typeof input !== 'string' || input.length > 120) return null;
  const match = /^v?(\d+(?:\.\d+){1,3})(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?(?:\+[a-z0-9.-]+)?$/i.exec(input);
  if (!match) return null;
  const numbers = match[1].split('.').map(Number);
  if (!numbers.every(Number.isSafeInteger)) return null;
  const suffix = match[2]?.toLowerCase().match(/[a-z]+|\d+/g) || [];
  return {numbers, suffix};
}

function compare(a, b) {
  for (let i = 0; i < 4; i++) {
    const diff = (a.numbers[i] || 0) - (b.numbers[i] || 0);
    if (diff) return diff;
  }
  if (!a.suffix.length !== !b.suffix.length) return a.suffix.length ? -1 : 1;
  for (let i = 0; i < Math.min(a.suffix.length, b.suffix.length); i++) {
    const x = a.suffix[i], y = b.suffix[i];
    if (x === y) continue;
    const xn = /^\d/.test(x), yn = /^\d/.test(y);
    if (xn !== yn) return xn ? -1 : 1;
    if (xn && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return a.suffix.length - b.suffix.length;
}

export function select(releases, preview, installed = version) {
  const current = parse(installed);
  if (!current) throw new Error('无效版本');
  let best;
  for (const row of releases) {
    if (row?.draft !== false || row.prerelease !== preview || typeof row.tag_name !== 'string' ||
        !row.tag_name.startsWith('desktop-')) continue;
    const name = row.tag_name.slice('desktop-'.length);
    const parsed = parse(name);
    if (!parsed || (best && compare(parsed, best.parsed) <= 0)) continue;
    const version = name.replace(/^v/i, '');
    const names = ['forkedg-windows-x64.zip', 'forkedg-windows-x64-v' + version + '.zip'];
    const matches = (Array.isArray(row.assets) ? row.assets : []).filter(asset =>
      asset?.state === 'uploaded' && asset.size > 0 && names.includes(asset.name));
    best = {parsed, tag:row.tag_name, name:version, file:matches.length === 1 ? matches[0].name : null};
  }
  if (!best) return null;
  const root = 'https://github.com/' + repo + '/releases/';
  const tag = encodeURIComponent(best.tag);
  return {version:best.name, newer:compare(best.parsed, current) > 0, direct:Boolean(best.file),
    url:best.file ? root + 'download/' + tag + '/' + encodeURIComponent(best.file) : root + 'tag/' + tag};
}

export async function checkReleases(request = fetch) {
  const releases = [];
  const signal = AbortSignal.timeout(18000);
  for (let page = 1; ; page++) {
    const response = await request(releaseURL + '?per_page=100&page=' + page, {
      headers:{Accept:'application/vnd.github+json', 'User-Agent':'Chengeeker-App-Update'},
      redirect:'error', credentials:'omit', referrerPolicy:'no-referrer', signal,
    });
    if (response.status === 403 || response.status === 429) return {limited:true};
    if (!response.ok) throw new Error('检查失败');
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('检查失败');
    releases.push(...rows);
    if (rows.length < 100) break;
  }
  return {stable:select(releases, false), preview:select(releases, true)};
}
