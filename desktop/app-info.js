// SPDX-License-Identifier: GPL-2.0-only
'use strict';
(() => {
  const id = name => document.getElementById('app-' + name);
  const dialog = id('document'), body = id('body'), retry = id('again'), visit = id('visit');
  let active = 0, saving = Promise.resolve();
  const current = ticket => ticket === active && dialog.open;

  function element(tag, text, style) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (style) node.className = style;
    return node;
  }
  function start(title, wide = false, update = false) {
    active++;
    id('title').textContent = title;
    retry.hidden = visit.hidden = id('back').hidden = true;
    visit.removeAttribute('href');
    retry.onclick = null;
    retry.textContent = '重试';
    retry.disabled = false;
    body.replaceChildren();
    body.scrollTop = 0;
    dialog.classList.toggle('wide', wide);
    dialog.classList.toggle('update', update);
    dialog.classList.remove('has-update');
    const actions = dialog.querySelector('.app-actions');
    if (update) actions.append(visit, id('close'), retry);
    else actions.append(retry, visit, id('close'));
    if (!dialog.open) dialog.showModal();
    body.focus({preventScroll:true});
    return active;
  }
  async function local(route, data) {
    const response = await fetch('/desktop/' + route, {
      cache:'no-store', redirect:'error',
      ...(data ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)} : {}),
    });
    if (!response.ok) throw new Error('读取失败');
    return response;
  }
  const info = async () => {
    await saving;
    return (await local('app-info')).json();
  };

  async function readPage(title, wide, render) {
    const ticket = start(title, wide);
    try {
      await render(ticket);
    } catch {
      if (!current(ticket)) return;
      body.textContent = '读取失败，请稍后重试';
      retry.hidden = false;
      retry.onclick = () => readPage(title, wide, render);
    }
  }
  function license(item, scroll) {
    readPage(item.name, true, async ticket => {
      id('back').hidden = false;
      id('back').onclick = () => licenses(scroll, item.id);
      const text = await (await local('documents/' + item.id)).text();
      if (!current(ticket)) return;
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < lines.length; i += 160) {
        fragment.append(element('div', lines.slice(i, i + 160).join('\n') + '\n', 'app-text'));
      }
      body.append(fragment);
    });
  }
  function licenses(scroll = 0, previous = '') {
    readPage('开放源代码许可', true, async ticket => {
      const data = await info();
      if (!current(ticket)) return;
      for (const item of data.notices) {
        const entry = element('button', item.name, 'app-component');
        entry.append(element('small', item.license));
        entry.onclick = () => license(item, body.scrollTop);
        body.append(entry);
        if (item.id === previous) entry.focus({preventScroll:true});
      }
      body.scrollTop = scroll;
    });
  }
  function privacy() {
    readPage('隐私政策', true, async ticket => {
      const text = await (await local('documents/privacy')).text();
      if (!current(ticket)) return;
      body.append(element('h3', 'forkedg 桌面管理 隐私政策'));
      for (const paragraph of text.trim().replace(/\r\n/g, '\n').split('\n\n')) {
        body.append(element(/^\d+\. /.test(paragraph) ? 'h4' : 'p', paragraph));
      }
    });
  }
  function about() {
    readPage('关于应用', false, async ticket => {
      const data = await info();
      if (current(ticket)) body.append(element('strong', 'forkedg'), element('p', '版本 ' + data.version + '\nChengeeker'));
    });
  }
  async function updates() {
    const ticket = start('检查更新', false, true);
    const facts = element('dl', null, 'app-versions');
    const installed = element('dd', '…');
    const resultKey = element('dt', '检查结果');
    const hint = element('dd', '正在检查…');
    facts.append(element('dt', '当前版本'), installed, resultKey, hint);
    hint.setAttribute('role', 'status');
    const group = element('div', null, 'app-channels');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '更新通道');
    body.append(facts, group);
    let channel = 'stable', attempt = 0, unsaved = false;
    retry.textContent = '检查更新';
    retry.hidden = false;
    function render(message, candidate) {
      for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.channel === channel));
      visit.hidden = !candidate?.newer;
      resultKey.textContent = visit.hidden ? '检查结果' : '最新版本';
      dialog.classList.toggle('has-update', !visit.hidden);
      visit.removeAttribute('href');
      if (candidate?.newer) {
        visit.textContent = candidate.direct ? '下载更新' : '查看发行页';
        visit.dataset.action = candidate.direct ? 'download' : 'page';
        visit.href = candidate.url;
      }
      hint.textContent = message + (unsaved ? '（通道未保存）' : '');
    }
    async function check() {
      if (!current(ticket) || retry.disabled) return;
      const currentAttempt = ++attempt;
      retry.disabled = true;
      render('正在检查…');
      try {
        const result = await (await local('check-updates', {})).json();
        if (!current(ticket) || currentAttempt !== attempt) return;
        const candidate = result[channel];
        render(result.limited ? '请求过于频繁，请稍后重试' : !candidate ?
          (channel === 'preview' ? '暂无预发行版' : '暂无正式版') :
          candidate.newer ? candidate.version : '已是最新版本', candidate);
      } catch {
        if (current(ticket) && currentAttempt === attempt) render('检查失败');
      } finally {
        if (current(ticket) && currentAttempt === attempt) retry.disabled = false;
      }
    }
    retry.disabled = true;
    try {
      const data = await info();
      if (!current(ticket)) return;
      installed.textContent = data.version;
      channel = data.preview ? 'preview' : 'stable';
      for (const [value, title] of [['stable', '正式版'], ['preview', '预发行版']]) {
        const option = element('button', title);
        option.dataset.channel = value;
        option.onclick = () => {
          if (value === channel) return;
          channel = value;
          const generation = ++attempt;
          retry.disabled = false;
          unsaved = false;
          render('尚未检查');
          saving = saving.then(() => local('release-channel', {preview:value === 'preview'})).catch(() => {
            if (current(ticket) && channel === value) {
              unsaved = true;
              if (generation === attempt) render('尚未检查');
            }
          });
        };
        group.append(option);
      }
      retry.disabled = false;
      retry.onclick = check;
      await check();
    } catch {
      if (current(ticket)) {
        render('检查失败');
        retry.disabled = false;
        retry.onclick = updates;
      }
    }
  }
  id('about').onclick = about;
  id('privacy').onclick = privacy;
  id('licenses').onclick = () => licenses();
  id('check').onclick = updates;
  id('close').onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => {
    if (!id('back').hidden) { event.preventDefault(); id('back').click(); }
  });
  dialog.addEventListener('close', () => { if (!dialog.open) { active++; body.replaceChildren(); } });
})();
