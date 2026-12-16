'use strict';
const byId = id => document.getElementById(id);
const setup = byId('setup');
let mode, state;
const fields = setup.elements;
const notice = text => {
  byId('notice').textContent = text;
  byId('notice').hidden = !text;
};

async function send(route, data) {
  const response = await fetch('/desktop/' + route, data ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  } : {});
  if (!response.ok) {
    const message = await response.json().catch(() => null);
    throw new Error(message?.error || '请求未完成，请重试。');
  }
  return response;
}
function chooseMode(next) {
  mode = next;
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.classList.toggle('selected', button.dataset.mode === next);
    button.setAttribute('aria-pressed', String(button.dataset.mode === next));
  }
  byId('welcome').hidden = false;
  byId('detail').hidden = true;
  byId('file').hidden = next === 'create';
  byId('fileHelp').hidden = next === 'create';
  byId('fileTitle').textContent = next === 'import' ? '选择 config.json 或 KV 导出文件' : '选择 .fkg 加密备份';
  byId('fileHelp').textContent = next === 'import'
    ? '从可信文件读取域名和 UUID，保留现有配置。导入后请重新填写已脱敏的通知和用量凭据。'
    : '恢复为单独的配置，登录时使用备份内的原管理密码。';
  byId('identity').hidden = next !== 'create';
  fields.host.disabled = next !== 'create';
  fields.source.disabled = next === 'create';
  fields.source.required = !fields.source.disabled;
  fields.source.accept = next === 'import' ? '.json' : '.fkg';
  fields.source.value = fields.secret.value = '';
  byId('pwdLabel').textContent = next === 'restore' ? '备份口令' : '本地管理密码';
  byId('save').textContent = ({create:'创建并前往登录', import:'导入并前往登录', restore:'恢复并前往登录'})[next];
  byId('cancel').hidden = !state?.selected;
  updateIdentity();
  notice('');
}
function updateIdentity() {
  fields.uuid.disabled = mode !== 'create' || fields.generate.checked;
  fields.uuid.required = !fields.uuid.disabled;
  byId('provided').hidden = fields.uuid.disabled;
  byId('next').textContent = fields.generate.checked
    ? '创建后登录管理面板，在桌面管理中复制 UUID，设置为转发 Worker 的同名密钥。'
    : '填写与云端完全一致的 UUID，避免已有节点失效。';
}
function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function bind(form, handler) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!event.submitter || event.submitter.disabled) return;
    const submit = event.submitter;
    const label = submit.textContent;
    notice('');
    submit.disabled = true;
    submit.textContent = '处理中…';
    try { await handler(form.elements); }
    catch (e) { notice(e.message); }
    finally { submit.disabled = false; submit.textContent = label; }
  });
}
async function load() {
  state = await (await send('state')).json();
  const chosen = state.profiles.find(p => p.id === state.selected);
  for (const p of state.profiles) {
    const button = document.createElement('button');
    button.textContent = p.name;
    button.classList.toggle('active', p.id === state.selected);
    button.onclick = async () => {
      try {
        if (p.id !== state.selected) await send('select', {id:p.id});
        location.replace('/desktop');
      } catch (e) { notice(e.message); }
    };
    byId('profiles').append(button);
  }
  if (!chosen) return chooseMode('create');
  byId('panel').hidden = false;
  byId('panel').href = state.unlocked ? '/admin' : '/login';
  byId('title').textContent = chosen.name;
  byId('badge').textContent = state.unlocked ? '当前配置 · 已登录' : '当前配置 · 待登录';
  byId('detail').hidden = false;
  byId('locked').hidden = state.unlocked;
  byId('unlocked').hidden = !state.unlocked;
  if (!state.unlocked) return;
  byId('phoneSharing').hidden = !state.sharing;
  byId('host').textContent = state.host;
  byId('uuid').textContent = state.uuid.replace(/^(.{8}).*(.{4})$/, '$1-••••-••••-••••-••••••••$2');
  byId('update').elements.name.value = chosen.name;
}
for (const button of document.querySelectorAll('[data-mode]')) button.onclick = () => chooseMode(button.dataset.mode);
byId('add').onclick = () => { setup.reset(); chooseMode('create'); fields.name.focus(); };
byId('cancel').onclick = () => location.replace('/desktop');
fields.generate.onchange = updateIdentity;
byId('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(state.uuid); notice('UUID 已复制，请妥善保管。'); }
  catch { notice('无法访问剪贴板，请在管理面板中查看 UUID。'); }
};
bind(setup, async f => {
  const input = {name:f.name.value, admin:f.secret.value};
  const action = mode;
  if (mode === 'create') {
    input.host = f.host.value.trim();
    input.generate = f.generate.checked;
    input.uuid = input.generate ? '' : f.uuid.value.trim();
  } else {
    const source = f.source.files[0];
    if (source.size > 16 * 1024 * 1024) throw new Error('导入文件最大为 16 MB。');
    if (mode === 'import') input.text = await source.text();
    else {
      input.password = input.admin;
      delete input.admin;
      input.bytes = new Uint8Array(await source.arrayBuffer()).toBase64();
    }
  }
  await send(action,input);
  location.replace('/login');
});
bind(byId('backup'), async f => {
  const response = await send('backup',{id:state.selected, password:f.password.value});
  download(await response.blob(), 'forkedg-' + new Date().toISOString().slice(0,10) + '.fkg');
  f.password.value = '';
});
bind(byId('update'), async f => {
  await send('update',{id:state.selected, name:f.name.value, admin:f.admin.value});
  location.replace('/desktop');
});
bind(byId('export'), async f => {
  const format = f.format.value;
  const config = await fetch('/admin/config.json',{redirect:'error'}).then(r => r.json());
  if (config.UUID !== state.uuid) throw new Error('配置已变更，请重新打开当前页面。');
  const query = ['home','mixed'].includes(format) ? 'target=' + format : format;
  const result = await fetch('/sub?token=' + encodeURIComponent(config.优选订阅生成.TOKEN) + '&' + query, {redirect:'error'});
  if (!result.ok) throw new Error(result.status === 401 ? '请重新登录。' : '生成失败，请检查节点、格式和转换规则。');
  const content = await result.blob();
  if (!content.size) throw new Error('生成的文件为空，请检查配置。');
  const extension = ({sb:'json', clash:'yaml', home:'yaml', mixed:'txt', b64:'txt'})[format] || 'conf';
  download(content, 'forkedg-' + format + '.' + extension);
});
load().catch(e => notice(e.message));
