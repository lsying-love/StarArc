import { keyOf, readableSize } from './catalog.mjs';
import { describePackage, recommendAsset } from './packages.mjs';

export const marketViews = ['store', 'alternatives', 'updates', 'downloads'];
const groups = ['效率办公', '影音设计', '系统工具', '开发工具', '人工智能'];
const commonTargets = ['AirDrop', 'TeamViewer', 'Microsoft Office', 'WinRAR', 'Snagit', 'Evernote', '1Password'];
const keywords = {
  AirDrop: '隔空投送 传文件 传照片 局域网互传', TeamViewer: '远程控制 远程协助 远控',
  'Microsoft Office': '微软办公套件 Word Excel PowerPoint PPT 表格 文档', WinRAR: '解压缩 压缩文件',
  Evernote: '印象笔记', '1Password': '密码管理器', Snagit: '截图 截屏 录屏',
  'Adobe Premiere Pro': 'PR 剪辑', 'Visual Studio Code': 'VS Code VSCode 编辑器'
};
const chipArch = { x64: 'x64', arm64: 'ARM64', ia32: 'x86' };
const progress = t => t.total ? Math.min(100, Math.floor(t.received * 100 / t.total)) : 0;
const statusText = { current: '已是最新', ahead: '本机版本较新', available: '可更新', error: '检查失败', unknown: '未检查' };
const sourceText = { manual: '手动记录', self: '当前客户端', detected: '系统检测' };
const labels = { downloading: '下载中', failed: '失败', cancelled: '已取消', completed: '已完成' };
const match = (values, query) => {
  const haystack = values.join(' ').toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word => haystack.includes(word));
};

export function storeApps(apps, picks) {
  const originals = new Map(picks.map(item => [keyOf(item), item]));
  return apps.map(app => ({
    ...originals.get(keyOf(app)), ...app,
    aliases: [app.name, ...(app.aliases || []), ...app.alternatives.flatMap(a => [a.name, keywords[a.name] || '', a.scenario])]
  }));
}

export function alternativesFor(apps, query = '', group = '') {
  const byName = new Map();
  for (const app of apps) {
    if (group && app.category !== group) continue;
    for (const alt of app.alternatives) {
      if (!match([alt.name, keywords[alt.name], alt.scenario, alt.reason, app.name, app.category, app.zh, ...app.topics], query)) continue;
      const id = alt.name.toLowerCase();
      if (!byName.has(id)) byName.set(id, { name: alt.name, choices: [] });
      byName.get(id).choices.push({ app, ...alt });
    }
  }
  const order = v => commonTargets.indexOf(v.name) < 0 ? commonTargets.length : commonTargets.indexOf(v.name);
  return [...byName.values()].sort((a,b) => order(a) - order(b));
}

export function createMarket(ctx) {
  const { api, apps, arch, homepage, esc, button, go, ext, svg, busy, empty, art, summary, notify,
    time, current, remember, openDetail, showSheet, navigateTo, render, sidebar, refreshDetail } = ctx;
  const byId = new Map(apps.map(app => [keyOf(app), app]));
  const self = { fullName: homepage.slice('https://github.com/'.length), name: 'StarArc', icon: 'assets/mark.svg',
    zh: '发现、收藏和下载 GitHub 开源项目。', description: 'Discover open source apps for Windows.', topics: [] };
  const tasks = new Map();
  let installed = [], checking = '', scanning = false, scanError = '', editor = null;
  let releaseFiles = [], selectedTag = '', selectedRepo = '';
  const repo = name => byId.get(name.toLowerCase()) || (name.toLowerCase() === keyOf(self) ? self :
    { fullName: name, name: name.split('/')[1], description: '', topics: [] });
  const attr = item => `data-key="${esc(keyOf(item))}"`;
  const count = name => name === 'updates' ? installed.filter(i => i.status === 'available').length :
    name === 'downloads' ? [...tasks.values()].filter(t => t.status === 'downloading').length : 0;
  const updatePage = () => {
    if (['updates', 'downloads'].includes(current().view)) render();
    else sidebar();
  };
  const findInstalled = name => installed.find(v => keyOf(v) === name.toLowerCase());
  const size = asset => asset.size ? readableSize(asset.size) : asset.approxSize || '大小未知';
  function acquire(app, text = '获取', style = 'get') {
    return button('get', text, style, text + ' ' + app.name, attr(app));
  }
  function categoryBar(list) {
    return `<div class="catalog-filter" role="group" aria-label="应用分类">${['', ...groups].filter(id => !id || list.some(a => a.category === id)).map(id =>
      button('catalog-filter', id || '全部', current().group === id ? 'tab selected' : 'tab', '',
        `data-group="${id}" aria-pressed="${current().group === id}"`)).join('')}</div>`;
  }
  function card(app) {
    remember(app);
    const entry = findInstalled(app.fullName);
    const action = entry?.status === 'available' ? '更新' : '获取';
    return `<article class="shop-row">
      ${button('detail', art(app) + `<span class="info"><b>${esc(app.name)}</b><span class="intro">${esc(summary(app))}</span>
        <span class="shop-meta">${esc(app.category)} · ${esc(app.license)}</span></span>`, 'shop-inspect', '查看 ' + app.name, attr(app))}
      ${acquire(app, action)}
    </article>`;
  }
  function feature(id, name, tagline, css, label) {
    const app = byId.get(id);
    if (!app) return '';
    remember(app);
    return `<article class="feature-tile ${css}">
      <div><span>${label}</span><h2>${name}</h2><p>${tagline}</p>
      ${button('detail', '查看应用' + svg('ChevronRight', 14), 'feature-link', '查看 ' + app.name, attr(app))}</div>
      <img src="./assets/${css}.svg" alt="" draggable="false">
    </article>`;
  }
  function shop(s) {
    const filtered = apps.filter(a => (!s.group || s.group === a.category) &&
      match([a.name, a.fullName, a.zh, a.category, a.description, a.license, ...a.aliases, ...a.topics], s.q));
    return `<div class="page-head"><h1>应用商店</h1>${go('alternatives', '寻找开源平替' + svg('ChevronRight', 15), 'link more')}</div>
      ${!s.q && !s.group ? `<section class="spotlights">
        ${feature('localsend/localsend', 'LocalSend', '手机电脑，轻松互传。', 'nearby', '编辑推荐')}
        ${feature('microsoft/powertoys', 'PowerToys', '给 Windows 多一点超能力。', 'tools', '效率之选')}
      </section>` : ''}
      ${categoryBar(apps)}
      <div class="section-head app-count"><h2>${s.q ? '匹配的应用' : s.group || '全部应用'}</h2><small>${filtered.length} 款</small></div>
      ${filtered.length ? `<div class="shop-grid">${filtered.map(card).join('')}</div>` :
        empty('ShoppingBag', '没有匹配的应用', '可搜索应用名、功能或你想替换的软件。', button('reset-market', '查看全部', 'pill soft'))}`;
  }
  function comparison({ app, scenario, reason, limit }) {
    remember(app);
    return `<article class="choice">
      <div class="choice-top">
        ${button('detail', art(app, true) + `<span><b>${esc(app.name)}</b><small>${esc(app.license)} · ${esc(app.category)}</small></span>`,
          'choice-app', '查看 ' + app.name, attr(app))}
        ${acquire(app)}
      </div>
      <h3>${esc(scenario)}</h3>
      <p>${esc(reason)}</p>
      <div class="tradeoff">${svg('Info', 16)}<span>${esc(limit)}</span></div>
      <div class="choice-actions">${button('detail', '查看详情' + svg('ChevronRight', 14), 'link', '', attr(app))}
      ${ext('https://github.com/' + app.fullName, '源代码' + svg('ArrowUpRight', 14))}</div>
    </article>`;
  }
  function alternatives(s) {
    const options = alternativesFor(apps, s.q, s.group);
    const selected = options.find(o => o.name === s.target) || options[0];
    const heading = `<div class="page-head"><h1>开源平替</h1>${go('store', '逛应用商店' + svg('ChevronRight', 15), 'link more')}</div>
      <p class="subhead">选一款正在用的软件，看看哪些功能可以用开源应用实现。</p>
      ${categoryBar(apps.filter(a => a.alternatives.length))}`;
    if (!selected) return heading + empty('ArrowLeftRight', '暂时没找到合适的平替', '试试软件英文名或使用场景。',
      button('reset-market', '查看全部', 'pill soft'));
    const type = selected.choices[0].app.category;
    const related = apps.filter(a => a.category === type && !selected.choices.some(c => c.app === a)).slice(0, 2);
    return heading + `<section class="alternatives">
      <div class="targets">
        <div class="target-heading">想替换的软件 <small>${options.length}</small></div>
        <div class="target-list">${options.map(o => button('compare', `<span>${esc(o.name)}</span>` + svg('ChevronRight', 15),
          o === selected ? 'target selected' : 'target', '', `data-target="${esc(o.name)}" aria-pressed="${o === selected}"`)).join('')}</div>
        <select aria-label="想替换的软件" data-field="target">${options.map(o =>
          `<option ${o === selected ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>
      </div>
      <div class="choices">
        <header><span class="swap-symbol">${svg('ArrowLeftRight', 22)}</span>
          <h2>${esc(selected.name)} 的开源替代</h2></header>
        ${selected.choices.map(comparison).join('')}
        ${related.length ? `<div class="related"><h3>更多${type}应用</h3>${related.map(card).join('')}</div>` : ''}
      </div>
    </section>`;
  }

  function appRow(app, content, controls) {
    remember(app);
    return `<article class="manager-row">
      ${button('detail', art(app), 'manager-icon', '查看 ' + app.name, attr(app))}
      <div class="row-content">${content}</div><div class="row-controls">${controls}</div>
    </article>`;
  }
  function installedRow(item) {
    const app = repo(item.fullName);
    const available = item.status === 'available';
    const checkBusy = checking && (checking === 'all' || checking === keyOf(item));
    const status = checkBusy ? '正在检查…' : item.status === 'unknown' && item.checkedAt ?
      (item.latest ? '请手动比较版本' : '暂无稳定版') : statusText[item.status];
    const latest = item.latest && item.status !== 'current' ?
      `<span class="latest">${svg('ArrowRight', 13)} ${esc(item.latest)}</span>` : '';
    const actions = (available ? acquire(app, '更新') : '') +
      button('check-one', checkBusy ? busy() : svg('RefreshCw', 16), 'icon', '检查 ' + app.name, attr(item) + (checking ? ' disabled' : '')) +
      (item.source === 'self' ? '' : button('record', svg('Pencil', 16), 'icon', '修改本机版本', attr(item)));
    return appRow(app, `<b>${esc(app.name)}</b>
      <div class="version-line">${esc(item.version)} ${latest}<span class="version-state ${item.status}">${status}</span></div>
      <small>${sourceText[item.source]}${item.checkedAt ? ' · ' + time(item.checkedAt) + ' 检查' : ''}</small>
      ${item.error && !checkBusy ? `<small class="error-note">${esc(item.error)}</small>` : ''}`, actions);
  }
  function updates() {
    const top = installed.filter(i => i.status === 'available');
    const other = installed.filter(i => i.status !== 'available');
    const failed = installed.filter(i => i.status === 'error').length;
    const heading = checking ? '正在检查版本' : scanning ? '正在识别应用' :
      top.length ? `${top.length} 款应用可更新` : failed ? `${failed} 款应用检查失败` :
      installed.length && installed.every(i => ['ahead', 'current'].includes(i.status)) ? '应用均已是最新版本' : '查看版本更新';
    const section = (title, rows) => rows.length ? `<section class="manager-group"><h2>${title}</h2>${rows.map(installedRow).join('')}</section>` : '';
    return `<div class="page-head"><h1>更新中心</h1>${button('record', svg('Plus', 16) + '添加应用', 'link more')}</div>
      <section class="update-summary">
        <div class="update-symbol">${svg('RefreshCw', 32, checking || scanning ? 'spin' : '')}</div>
        <div><h2>${heading}</h2><p>已记录 ${installed.length} 款应用，检查时与 GitHub 最新稳定版比较。</p></div>
        ${button('check-all', checking ? '检查中…' : '检查更新', 'pill blue', '', checking || scanning ? 'disabled' : '')}
      </section>
      ${scanError ? `<p class="warning">${esc(scanError)}</p>` : ''}
      ${section('可用更新', top)}${section('本机应用', other)}
      <p class="footnote">仅识别商店中受支持的 Windows 应用。便携版或未识别的应用可手动添加。更新只下载发布包，完成安装后请重新检查或修改本机版本。</p>`;
  }
  async function scan() {
    if (scanning || checking) return;
    scanning = true;
    scanError = '';
    if (current().view === 'updates') render();
    try { installed = await api.installed(); }
    catch (err) { scanError = err.message; }
    finally { scanning = false; updatePage(); }
  }
  async function check(key) {
    if (checking || scanning) return;
    checking = key || 'all';
    scanError = '';
    updatePage();
    try { installed = await api.checkUpdates(key ? repo(key).fullName : undefined); }
    catch (err) { scanError = err.message; }
    finally { checking = ''; updatePage(); }
  }
  function editVersion(key, preset) {
    const app = key && repo(key);
    const entry = key && findInstalled(key);
    editor = { key, entry };
    const selectable = [...apps].sort((a,b) => a.name.localeCompare(b.name));
    showSheet('version-editor', `<h2 id="sheet-title">${entry ? '修改本机版本' : '记录本机版本'}</h2>
      <p>填写已经安装或解压使用的版本。保存后可在更新中心检查新版本。</p>
      ${app ? `<div class="editing-app">${art(app)}<b>${esc(app.name)}</b></div>` :
        `<label>选择应用<select id="record-app"><option value="">其他 GitHub 仓库</option>${selectable.map(a =>
          `<option value="${esc(a.fullName)}">${esc(a.name)}</option>`).join('')}</select></label>
        <label id="repo-label">仓库名称<input id="record-repo" placeholder="owner/repo" maxlength="201" autocomplete="off"></label>`}
      <label>本机版本<input id="record-version" placeholder="例如 1.2.0" maxlength="80" autocomplete="off"
        value="${esc(preset || entry?.version || '')}"></label>
      <small id="record-error" role="alert"></small>
      <div class="buttons">${entry?.source === 'manual' ? button('untrack', '移除记录', 'link remove-record') : ''}
        ${button('close', '取消', 'pill soft')}${button('save-version', '保存', 'pill blue')}</div>`);
    const select = document.querySelector('#record-app');
    if (select) select.onchange = () => {
      document.querySelector('#repo-label').hidden = !!select.value;
      document.querySelector('#record-version').value = findInstalled(select.value)?.version || '';
    };
    const field = document.querySelector('#record-version');
    field.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) document.querySelector('[data-do=save-version]').click(); };
    (select || field).focus();
  }
  async function persistVersion(remove) {
    const session = editor;
    if (!session || session.busy) return;
    const name = session.key ? repo(session.key).fullName :
      document.querySelector('#record-app').value || document.querySelector('#record-repo').value.trim();
    const version = document.querySelector('#record-version').value.trim();
    const error = document.querySelector('#record-error');
    session.busy = true;
    try {
      installed = remove ? await api.untrackVersion(name) : await api.trackVersion(name, version);
      if (session !== editor || !error.isConnected) return;
      document.querySelector('#sheet').close();
      notify(remove ? '已移除本机版本记录' : '本机版本已保存');
      if (current().view !== 'updates') navigateTo('updates');
      else updatePage();
    } catch (err) { error.textContent = err.message; }
    finally { session.busy = false; }
  }

  // Downloads are registered by release identity, never by a renderer-supplied URL.
  function assetRow(a, index, best) {
    const pkg = describePackage(a.name, arch, selectedRepo);
    const task = [...tasks.values()].filter(t => keyOf(t) === selectedRepo.toLowerCase() && t.tag === selectedTag && t.name === a.name)
      .sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    const different = !pkg.compatible && pkg.arch !== 'unknown';
    const label = (best ? '推荐 · ' : '') + pkg.label + ' · ' + size(a);
    const verify = a.digest ? '可校验 SHA-256' : '无公开摘要';
    const controls = task?.status === 'downloading' ? button('see-tasks', '下载中', 'get') :
      task?.status === 'completed' ? button('see-tasks', '已下载', 'get') :
      different ? '<small>其他架构</small>' : !a.size && !a.digest ? '<small>请到发布页核对</small>' :
      button('download', '下载', best ? 'get blue' : 'get', '下载 ' + a.name, `data-index="${index}"`);
    return `<div class="asset${best ? ' recommended' : ''}" data-url="${esc(a.url)}">
      <div><b>${esc(label)}</b><span>${esc(a.name)}</span><small>${verify}</small></div>${controls}</div>`;
  }
  function files(result, fullName) {
    selectedTag = result.tag;
    selectedRepo = fullName;
    const best = recommendAsset(result.assets, arch);
    const describe = a => describePackage(a.name, arch, fullName);
    releaseFiles = result.assets.filter(describe).sort((a,b) => Number(describe(b).compatible) - Number(describe(a).compatible));
    const list = releaseFiles.map((asset,i) => asset === best ? '' : assetRow(asset, i, false)).join('');
    const date = Date.parse(result.publishedAt);
    return `<div class="section-head"><h3>智能下载</h3>${ext(result.url, 'GitHub 发布页' + svg('ArrowUpRight', 14))}</div>
      <p class="version">${esc(result.tag)} · Windows ${chipArch[arch] || esc(arch)}${Number.isFinite(date) ? ' · ' + new Date(date).toLocaleDateString('zh-CN') : ''}</p>
      ${best ? assetRow(best, releaseFiles.indexOf(best), true) : ''}
      ${!releaseFiles.length ? '<p>该版本没有可识别的 Windows 包，请查看发布页。</p>' :
        best && list ? `<details><summary>其他版本与架构（${releaseFiles.length - 1}）</summary>${list}</details>` :
        best ? '' : '<small>没有唯一匹配的推荐包，请核对架构和用途后手动选择。</small>' + list}
      ${releaseFiles.length ? '<small class="hint">保存到系统下载目录下的 StarArc 文件夹。请核对来源和签名，文件不会自动运行。</small>' : ''}`;
  }
  async function start(name, tag, file) {
    const requestSheet = document.querySelector('#sheet');
    const activePage = current();
    const content = requestSheet.open && requestSheet.querySelector('#release');
    const task = await api.download(name, tag, file);
    if (!tasks.has(task.id)) tasks.set(task.id, task);
    if (current() !== activePage || (content && !content.isConnected)) return;
    if (content && requestSheet.open) requestSheet.close();
    if (current().view !== 'downloads') navigateTo('downloads');
    else updatePage();
  }
  function taskRow(t) {
    const app = repo(t.fullName);
    const id = `data-id="${esc(t.id)}"`;
    const active = t.status === 'downloading', done = t.status === 'completed';
    let buttons = active ? button('stop-download', '取消', 'get', '取消下载', id) :
      done ? button('reveal', svg('FolderOpen', 15) + '显示文件', 'get', '在文件夹中显示', id) :
        button('retry-task', '重试', 'get', '', id);
    if (done && keyOf(t) !== keyOf(self)) buttons += button('record-download', '记录版本', 'link', '确认安装后再记录版本', id);
    if (done) buttons += button('retry-task', '重新下载', 'link', '', id);
    const info = active ? readableSize(t.received || 0) + (t.total ? ' / ' + readableSize(t.total) + ' · ' + progress(t) + '%' : '') :
      done ? readableSize(t.received || t.total || 0) + (t.verified ? ' · SHA-256 一致' : ' · 未比对 SHA-256') : t.error || '';
    return appRow(app, `<b>${esc(t.savedName || t.name)}</b><small>${esc(t.fullName)} · ${esc(t.tag)} · ${time(t.createdAt)}</small>
      ${active ? `<progress max="100" ${t.total ? 'value="' + progress(t) + '"' : ''} aria-label="下载进度"></progress>` : ''}
      <div class="task-status ${t.status}">${labels[t.status]} ${esc(info)}</div>`, buttons);
  }
  function downloads() {
    const rows = [...tasks.values()].sort((a,b) => Number(b.status === 'downloading') - Number(a.status === 'downloading') ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return `<div class="page-head"><h1>下载管理</h1>${go('store', '浏览商店' + svg('ChevronRight', 15), 'link more')}</div>
      ${rows.length ? `<p class="subhead">文件保存在系统下载目录下的 StarArc 文件夹。安装或解压后可记录本机版本。</p>
        <section class="manager-group">${rows.map(taskRow).join('')}</section>` :
      empty('FolderDown', '还没有下载记录', '在应用详情中选择适合本机的 Windows 发布包。', go('store', '前往应用商店', 'pill blue'))}`;
  }
  function receive(task) {
    const previous = tasks.get(task.id);
    tasks.set(task.id, task);
    if (previous?.status !== task.status) {
      updatePage();
      refreshDetail(keyOf(task));
      if (task.status === 'completed') notify('下载完成，已保存到 StarArc 文件夹');
      else if (task.status === 'failed' && current().view !== 'downloads') notify('下载失败，可在下载管理中重试');
    } else if (current().view === 'downloads') {
      // Only replace the progress text and meter; keep keyboard focus on controls.
      const btn = [...document.querySelectorAll('[data-do=stop-download]')].find(b => b.dataset.id === task.id);
      const row = btn?.closest('.manager-row');
      if (row && task.status === 'downloading') {
        if (task.total) row.querySelector('progress').value = progress(task);
        row.querySelector('.task-status').textContent = '下载中 ' + readableSize(task.received || 0) +
          (task.total ? ' / ' + readableSize(task.total) + ' · ' + progress(task) + '%' : '');
      }
    }
  }
  async function init() {
    api.onDownload(receive);
    const rows = await api.downloads();
    for (const t of rows) if (!tasks.has(t.id)) tasks.set(t.id, t);
    if (rows.length) updatePage();
  }
  return {
    init, files, count, scan,
    render: s => ({ store: shop, alternatives, updates, downloads })[s.view](s),
    actions: {
      'get': btn => openDetail(repo(btn.dataset.key), true),
      'catalog-filter': btn => { Object.assign(current(), {group:btn.dataset.group, target:''}); render(); },
      'reset-market': () => navigateTo(current().view, true),
      'compare': btn => {
        const top = btn.parentElement.scrollTop;
        current().target = btn.dataset.target;
        render();
        document.querySelector('.target-list').scrollTop = top;
        document.querySelector('.target.selected').focus({ preventScroll:true });
      },
      'check-all': () => check(), 'check-one': btn => check(btn.dataset.key),
      'record': btn => editVersion(btn.dataset.key),
      'save-version': () => persistVersion(false), untrack: () => persistVersion(true),
      'download': btn => start(selectedRepo, selectedTag, releaseFiles[Number(btn.dataset.index)].name),
      'stop-download': btn => api.cancelDownload(btn.dataset.id),
      'see-tasks': () => { document.querySelector('#sheet').close(); navigateTo('downloads'); },
      'reveal': btn => api.revealDownload(btn.dataset.id),
      'retry-task': btn => { const t = tasks.get(btn.dataset.id); return start(t.fullName, t.tag, t.name); },
      'record-download': btn => { const t = tasks.get(btn.dataset.id); editVersion(keyOf(t), t.tag); }
    }
  };
}
