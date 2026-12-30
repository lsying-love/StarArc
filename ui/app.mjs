import './desktop.mjs';
import { networkActions } from './network.mjs';
import { categories, periods, keyOf, filterItems, groupIds, mergeProjects, shortNumber } from './catalog.mjs';
import { marketViews, createMarket, storeApps } from './market.mjs';
import { glyphs, avatars, icons } from './assets/icons.mjs';
import { defaultProfile, profileLogin, profileUrl } from './profile.mjs';

const api = window.stararc;
const $ = s => document.querySelector(s);
const input = $('#search input');
const scroll = $('#scroll');
const page = $('#page');
const dialog = $('#sheet');
const rail = $('#rail');
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = str => String(str ?? '').replace(/[&<>"']/g, ch => escapeMap[ch]);
const svg = (name, size = 19, css = '') => `<svg class="ico ${css}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${glyphs[name]}</svg>`;
const button = (action, text, css = '', label = '', attrs = '') =>
  `<button type="button" class="${css}" data-do="${action}" ${label ? `aria-label="${esc(label)}" title="${esc(label)}"` : ''} ${attrs}>${text}</button>`;
const ext = (url, text, css = 'link') => button('open', text, css, '', `data-url="${esc(url)}"`);
const go = (name, text, css = 'link') => button('go', text, css, '', `data-view="${name}"`);
const busy = () => svg('LoaderCircle', 17, 'spin');
const href = item => 'https://github.com/' + item.fullName;
const time = value => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
function read(name, fallback) {
  try { return JSON.parse(localStorage.getItem(name)) ?? fallback; } catch { return fallback; }
}
function save(name, value) {
  try { localStorage.setItem(name, JSON.stringify(value)); }
  catch { notify('本地存储空间不足，更改仅在本次使用期间有效。'); }
}
let noticeTimer;
function notify(message) {
  clearTimeout(noticeTimer);
  const toast = $('#notice');
  toast.textContent = message;
  if (toast.matches(':popover-open')) toast.hidePopover();
  toast.showPopover();
  noticeTimer = setTimeout(() => toast.hidePopover(), 2600);
}
const prefs = { theme: 'system', chinese: true, sync: true, profile: defaultProfile, ...read('prefs', {}) };
prefs.profile = profileLogin(prefs.profile);
let saved = new Map(read('saved', []));
let recent = new Map(read('recent', []));
const translated = new Map(read('translations', []));
const releases = new Map();
const pending = new Set();
const failures = new Map();
const attempted = new Set();
let boards, picks, homepage, version, catalog, market, apps, arch, visible = new Map();
let storeByKey = new Map();
let detail = null, mode = '';
let period = 'daily', pointer = 0;
const state = (view, overrides = {}) => ({
  view, q: '', group: '', language: '', sort: '', y: 0, remote: null, ...overrides
});
const stack = [state('home')];
const current = () => stack[pointer];
const board = () => boards.find(b => b.id === period);
const boardName = id => id === 'top' ? periods[id] : periods[id] + '榜';
const names = { home: '发现', rank: '排行榜', groups: '分类浏览', saved: '我的收藏', recent: '最近浏览', picks: 'Windows 精选', search: '搜索结果',
  store: '应用商店', alternatives: '开源平替', updates: '更新中心', downloads: '下载管理' };
const nav = { home: 'Compass', store: 'ShoppingBag', alternatives: 'ArrowLeftRight', rank: 'ChartNoAxesColumn', groups: 'LayoutGrid',
  updates: 'CircleFadingArrowUp', downloads: 'CircleArrowDown', saved: 'Bookmark', recent: 'History' };
const scoped = () => ['store', 'alternatives'].includes(current().view);
function rebuildCatalog() {
  catalog = mergeProjects(boards, picks);
  for (const app of apps) {
    const key = keyOf(app), existing = catalog.get(key);
    catalog.set(key, existing ? { ...existing, aliases: [...(existing.aliases || []), ...app.aliases, app.zh] } : app);
  }
}

function navigate(next, replace = false) {
  current().y = scroll.scrollTop;
  if (!replace) pointer++;
  stack.splice(pointer, Infinity, next);
  if (stack.length > 60) { stack.shift(); pointer--; }
  changeView();
}
function move(delta) {
  if (!stack[pointer + delta]) return;
  current().y = scroll.scrollTop;
  pointer += delta;
  changeView();
}
function changeView() {
  document.body.classList.remove('menu');
  input.value = current().q;
  render();
  scroll.scrollTop = current().y;
  if (current().view === 'updates') market.scan();
  autoSync();
}
function theme() {
  document.documentElement.dataset.theme = prefs.theme;
  api.theme(prefs.theme).catch(e => notify(e.message));
}
function toolbar() {
  const view = current().view;
  const placeholder = view === 'alternatives' ? '搜索软件名或使用场景' : view === 'store' ? '搜索商店应用或功能' : '搜索项目、作者或关键词';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  $('#navbuttons').innerHTML =
    button('menu', svg('PanelLeft'), 'icon menu-btn', '显示侧栏') +
    button('back', svg('ChevronLeft', 21), 'icon', '后退 (Alt + ←)', pointer ? '' : 'disabled') +
    button('forward', svg('ChevronRight', 21), 'icon next', '前进 (Alt + →)', stack[pointer + 1] ? '' : 'disabled');
  $('#actions').innerHTML =
    button('chinese', svg('Languages', 19) + '<span>中文</span>', 'icon toggle-cn' + (prefs.chinese ? ' on' : ''),
      prefs.chinese ? '已优先显示中文简介，点击查看原文' : '点击优先显示中文简介', `aria-pressed="${prefs.chinese}"`) +
    (marketViews.includes(view) ?
      button('go', svg('FolderDown', 19), 'icon', '下载管理', 'data-view="downloads"') :
      button('refresh', svg('RefreshCw', 17, pending.has(period) ? 'spin' : ''), 'icon refresh',
        '刷新' + boardName(period) + ' (Ctrl + R)', pending.has(period) ? 'disabled' : ''));
  $('#search').classList.toggle('filled', !!input.value);
}

function sidebar() {
  const old = rail.querySelector('nav')?.scrollTop ?? 0;
  const { view, group } = current();
  const main = Object.keys(nav).map(id => {
    const active = view === id && !(id === 'groups' && group);
    const n = id === 'saved' ? saved.size : market.count(id);
    return (id === 'updates' ? '<div class="section-label">资料库</div>' : '') +
      go(id, svg(nav[id], 20) + names[id] + (n ? `<small>${n}</small>` : ''), 'side' + (active ? ' active' : ''));
  });
  const cats = categories.slice(0, 6).map(([id, name, icon, color]) =>
    button('category', `<span style="color:${color}">${svg(icon, 19)}</span>${name}`,
      'side category' + (view === 'groups' && group === id ? ' active' : ''), '', `data-key="${id}"`));
  rail.innerHTML = `<div class="brand"><img src="./assets/mark.svg" alt="">StarArc</div>
    <nav>${main.join('')}<div class="section-label">热门分类</div>${cats.join('')}</nav>
    <div class="rail-foot">${button('settings', svg('Settings') + '设置', 'side')}
    </div>`;
  rail.querySelector('nav').scrollTop = old;
}

const colors = { Python: '#397bae', JavaScript: '#e7bd18', TypeScript: '#3178c6', Go: '#00aaca',
  'C++': '#ed527f', Rust: '#d28057', Kotlin: '#9748ff', HTML: '#e45d31', Java: '#b27619',
  CSS: '#673fa4', C: '#686873', Dart: '#00b4ab', 'C#': '#27933e', Swift: '#f05138',
  Vue: '#41b883', Ruby: '#cb342c', PHP: '#7078ae', Shell: '#75b240', Markdown: '#667b93' };

function art(item, eager = false) {
  const [owner, repo] = keyOf(item).split('/');
  const local = storeByKey.get(keyOf(item))?.icon || (item.icon === 'assets/mark.svg' ? item.icon : '');
  const file = icons[keyOf(item)];
  const source = local ? './' + local : file ? './assets/apps/' + file : avatars[owner] ? './assets/avatars/' + avatars[owner] :
    'https://avatars.githubusercontent.com/' + (item.ownerId ? 'u/' + item.ownerId + '?s=128' : owner + '?size=128');
  return `<span class="avatar ${file || local ? 'app-logo' : ''}" aria-hidden="true">
    <span>${esc(repo[0].toUpperCase())}</span>
    <img src="${esc(source)}" loading="${eager ? 'eager' : 'lazy'}" alt="" draggable="false">
  </span>`;
}
function zhFor(item) {
  const cached = translated.get(keyOf(item));
  if (cached?.original === item.description) return cached.zh;
  return item.zh || '';
}
function summary(item) {
  const text = (prefs.chinese && zhFor(item)) || item.description || item.zh;
  return text ? text.replace(/^:\w+:\s*/, '') : '暂无项目简介';
}
function meta(item) {
  const lang = item.language;
  return `<span class="meta">${Number.isFinite(item.stars) ? `<span title="${item.stars.toLocaleString()} Stars">${svg('Star', 13)}${shortNumber(item.stars)}</span>` : '<span>应用商店</span>'}
    ${lang ? `<span><i style="background:${colors[lang] ?? '#8c91a1'}"></i>${esc(lang)}</span>` : ''}
    ${['home', 'rank'].includes(current().view) && Number.isFinite(item.gain) ? `<span class="gain" title="${periods[period]}新增星标">+${item.gain.toLocaleString()}</span>` : ''}</span>`;
}
function bookmark(item, css = '') {
  const marked = saved.has(keyOf(item));
  return button('bookmark', svg('Bookmark', 18), 'icon save ' + css + (marked ? ' marked' : ''),
    marked ? '取消收藏' : '收藏项目', `data-key="${keyOf(item)}" aria-pressed="${marked}"`);
}

function row(item, rank = 0, kind = '') {
  const key = keyOf(item);
  visible.set(key, item);
  const [owner, name] = item.fullName.split('/');
  const compact = kind === 'compact';
  return `<article class="project ${kind}">
    <button type="button" class="inspect" data-do="detail" data-key="${key}" aria-label="查看 ${esc(item.fullName)}">
      ${rank ? `<span class="rank">${rank}</span>` : ''}
      ${art(item, compact)}
      <span class="info">
        <span class="repo-title" title="${esc(item.fullName)}"><b>${esc(name)}</b>${compact ? '' : `<small>${esc(owner)}</small>`}</span>
        <span class="intro" title="${esc(summary(item))}">${esc(summary(item))}</span>
        ${meta(item)}
      </span>
    </button>
    ${bookmark(item)}
  </article>`;
}
function segment(includeTop = true) {
  return `<div class="segment" role="group" aria-label="榜单周期">${Object.entries(periods)
    .filter(([id]) => includeTop || id !== 'top').map(([id, label]) =>
      button('period', label, id === period ? 'selected' : '', '', `data-key="${id}" aria-pressed="${id === period}"`)).join('')}</div>`;
}
function sourceInfo(b) {
  const info = b.origin === 'bundle' ? '内置快照' : b.origin === 'cache' ? '上次同步' : '已更新';
  return `<div class="source">${ext(b.url, esc(b.source) + svg('ArrowUpRight', 13))}<span>${info} · ${time(b.fetchedAt)}</span></div>`;
}
function syncError(b) {
  return failures.has(b.id) ? `<div class="warning">${svg('CloudOff', 16)} ${esc(failures.get(b.id))}，正在显示 ${time(b.fetchedAt)} 的数据。${button('refresh', '重试', 'link')}</div>` : '';
}
function pickGrid(items) {
  return `<div class="pick-grid">${items.map(item => {
    visible.set(keyOf(item), item);
    const name = { vscode: 'Visual Studio Code', localsend: 'LocalSend', terminal: 'Windows Terminal', 'komi-store': 'Komi Store', 'cherry-studio': 'Cherry Studio', 'rustdesk': 'RustDesk', 'ollama': 'Ollama', 'upscayl': 'Upscayl' };
    const repo = item.fullName.split('/')[1];
    return button('detail', art(item) + `<span class="info"><b>${esc(name[repo] || repo)}</b>
      <span class="intro">${esc(summary(item))}</span></span>${svg('ChevronRight', 16)}`,
      'pick', '', `data-key="${keyOf(item)}"`);
  }).join('')}</div>`;
}
function home() {
  const b = board();
  return `<section class="hero">
      <div class="feature">
        <span class="eyebrow">${svg('Sparkles', 16)}项目精选</span>
        <h1>StarArc</h1>
        <p>在 Windows 上发现、收藏和下载 GitHub 开源项目。</p>
        <div class="hero-buttons">
          ${ext(homepage, '查看源码' + svg('ArrowUpRight', 16), 'pill')}
        </div>
      </div>
    </section>
    <section class="block">
      <div class="section-head"><h2>热门排行</h2>${segment(false)}
        ${go('rank', '查看全部' + svg('ChevronRight', 16), 'link more')}</div>
      ${syncError(b)}
      <div class="ranking">${b.items.slice(0, 6).map((item, i) => row(item, i + 1, 'compact')).join('')}</div>
    </section>
    <section class="block picks-block">
      <div class="section-head"><h2>Windows 精选</h2>${go('store', '应用商店' + svg('ChevronRight', 16), 'link more')}</div>
      ${pickGrid(picks.slice(1, 7))}
    </section>${sourceInfo(b)}`;
}

function picker(field, options, label) {
  const currentValue = current()[field];
  return `<label class="picker"><select data-field="${field}" aria-label="${label}">
    ${options.map(([key, text]) => `<option value="${esc(key)}" ${key === currentValue ? 'selected' : ''}>${esc(text)}</option>`).join('')}
    </select>${svg('ChevronDown', 14)}</label>`;
}
function filters(items, count, withGroup) {
  const languages = [...new Set(items.map(item => item.language).filter(Boolean))].sort();
  return `<div class="filters">
    ${withGroup ? picker('group', [['', '全部分类'], ...categories], '项目分类') : ''}
    ${picker('language', [['', '全部语言'], ...languages.map(v => [v, v])], '编程语言')}
    ${picker('sort', [['', current().view === 'rank' ? '榜单顺序' : '默认排序'], ['stars', '星标最多'], ['name', '名称排序']], '排序')}
    <small>${count} 个项目</small>
  </div>`;
}
function empty(icon, title, hint, action = '') {
  return `<div class="empty">${svg(icon, 35)}<h3>${esc(title)}</h3><p>${esc(hint)}</p>${action}</div>`;
}
function groups() {
  const items = Array.from(catalog.values());
  return `<div class="groups">${categories.map(([id, label, icon, color]) => {
    const count = items.filter(item => groupIds(item).includes(id)).length;
    return button('category', `<span class="tile-icon" style="color:${color}">${svg(icon, 25)}</span>
      <span><b>${label}</b><small>${count} 个项目</small></span>${svg('ChevronRight', 17)}`,
      'group', '', `data-key="${id}"`);
  }).join('')}</div>`;
}
function listing() {
  const s = current();
  const b = board();
  const rank = s.view === 'rank';
  const search = s.view === 'search';
  const remote = s.remote;
  const groupView = s.view === 'groups';
  const title = groupView && s.group ? categories.find(([id]) => id === s.group)[1] : names[s.view];
  let head = `<div class="page-head"><h1>${title}</h1>
    ${rank ? segment() : ''}
    ${groupView && s.group ? go('groups', '全部分类' + svg('ChevronRight', 15), 'link more') : ''}
    ${s.view === 'recent' && recent.size ? button('clear-recent', '清空记录', 'link more') : ''}
    </div>`;
  if (groupView && !s.group) return head + groups();
  if (s.view === 'picks') return head + pickGrid(picks.slice(1));
  let items = Array.from(catalog.values(), item => {
    const zh = zhFor(item);
    return zh && zh !== item.zh ? { ...item, zh } : item;
  });
  if (rank) {
    head += sourceInfo(b) + syncError(b);
    items = b.items.map((item, i) => ({ ...item, rank: i + 1 }));
  }
  if (s.view === 'saved' || s.view === 'recent') {
    const isSaved = s.view === 'saved';
    items = Array.from(isSaved ? saved : recent, ([key, item]) => catalog.get(key) ?? item);
    if (!items.length) return head + empty(nav[s.view], isSaved ? '还没有收藏' : '还没有浏览记录',
      isSaved ? '点按项目旁的书签，即可保存在这台设备上。' : '打开过的项目会出现在这里。', go('home', '去发现', 'pill blue'));
  }
  if (search) {
    head += `<div class="search-options"><span>${esc(s.q)}</span>
      ${button('local', '本地项目', !remote ? 'tab selected' : 'tab')}
      ${button('remote', '搜索 GitHub' + svg('Search', 14), remote ? 'tab selected' : 'tab')}</div>`;
    if (remote) {
      items = remote.items;
      if (!items.length && remote.loading) return head + empty('Search', '正在搜索 GitHub…', '正在查询公开仓库');
      if (!items.length && remote.error) return head + empty('CloudOff', '暂时无法搜索', remote.error,
        button('remote', '重新搜索', 'pill blue'));
    } else {
      items = filterItems(items, { q: s.q });
    }
    if (!items.length) return head + empty('Search', '未找到匹配项目', remote ? '试试仓库名或其他关键词。' : '本地榜单没有相关项目，可继续搜索 GitHub。',
      remote ? '' : button('remote', '搜索 GitHub', 'pill blue'));
  }
  const result = filterItems(items, { ...s, q: '' });
  head += filters(items, result.length, !groupView);
  if (!result.length) head += empty('ListFilter', '没有符合筛选条件的项目', '尝试切换分类或编程语言。',
    button('reset', '重置筛选', 'pill blue'));
  const list = `<div class="listing">${result.map(item => row(item, item.rank)).join('')}</div>`;
  const more = remote && remote.page * 30 < Math.min(1000, remote.total) ?
    `<div class="load">${remote.error ? esc(remote.error) : ''}${button('more', remote.loading ? busy() : '加载更多', 'pill soft', '', remote.loading ? 'disabled' : '')}</div>` : '';
  return head + list + more;
}
function render() {
  if (current().view === 'home' && period === 'top') period = 'daily';
  visible = new Map();
  toolbar();
  sidebar();
  page.innerHTML = marketViews.includes(current().view) ? market.render(current()) : current().view === 'home' ? home() : listing();
}
function resetFilters() {
  Object.assign(current(), { group: current().view === 'groups' ? current().group : '', language: '', sort: '' });
}
function localSearch() {
  if (scoped()) {
    Object.assign(current(), { q:input.value, target:'' });
    render();
    scroll.scrollTop = 0;
    return;
  }
  const query = input.value.trim();
  if (!query) {
    if (current().view === 'search') move(-1);
    input.value = '';
    $('#search').classList.remove('filled');
    return;
  }
  navigate(state('search', { q: input.value }), current().view === 'search');
}
async function githubSearch(more = false) {
  const s = current();
  if (s.view !== 'search' || !s.q.trim() || s.remote?.loading) return;
  if (!more) {
    s.remote = { items: [], page: 0, total: 0 };
    resetFilters();
  }
  const remote = s.remote;
  remote.loading = true;
  remote.error = '';
  render();
  try {
    const data = await api.search(s.q.trim(), remote.page + 1);
    remote.items = [...new Map([...remote.items, ...data.items].map(i => [keyOf(i), i])).values()];
    remote.total = data.total;
    remote.page++;
  } catch (error) { remote.error = error.message; }
  finally {
    remote.loading = false;
    if (current() === s && remote === s.remote) render();
  }
}
async function sync(id, manual = false) {
  if (pending.has(id)) return;
  pending.add(id);
  attempted.add(id);
  toolbar();
  try {
    const updated = await api.refresh(id);
    boards = boards.map(b => b.id === id ? updated : b);
    failures.delete(id);
    rebuildCatalog();
    if (updated.cacheWarning) notify('已更新，但本地缓存写入失败。');
    else if (manual) notify(`${boardName(id)}已更新，共 ${updated.items.length} 个项目`);
  } catch (error) {
    failures.set(id, error.message);
    if (manual) notify('刷新失败，已保留上次抓取的榜单。');
  } finally {
    pending.delete(id);
    render();
  }
}
function autoSync() {
  if (!prefs.sync) return;
  const ids = ['home', 'rank'].includes(current().view) ? [period] : ['groups', 'search'].includes(current().view) ? boards.map(b => b.id) : [];
  for (const id of ids) {
    const b = boards.find(b => b.id === id);
    if (!attempted.has(id) && (b.origin === 'bundle' || Date.now() - Date.parse(b.fetchedAt) > 30 * 60 * 1000)) sync(id);
  }
}
function toggleSaved(key) {
  const item = detail?.item && keyOf(detail.item) === key ? detail.item : visible.get(key);
  if (!item) return;
  if (saved.has(key)) saved.delete(key);
  else saved = new Map([[key, item], ...saved]);
  save('saved', Array.from(saved));
  if (mode === 'detail') {
    const slot = dialog.querySelector('.detail-save');
    slot.innerHTML = bookmark(item);
  }
  if (current().view === 'saved') render();
  else {
    for (const el of page.querySelectorAll('.save')) {
      if (el.dataset.key === key) el.outerHTML = bookmark(item);
    }
    sidebar();
  }
  notify(saved.has(key) ? '已加入我的收藏' : '已取消收藏');
}
function showSheet(type, html) {
  if (type !== 'detail' && type !== 'acquire') detail = null;
  mode = type;
  document.body.classList.remove('menu');
  dialog.className = type;
  dialog.innerHTML = button('close', svg('X', 17), 'icon close', '关闭') + html;
  dialog.setAttribute('aria-labelledby', 'sheet-title');
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function aboutText() {
  const { item, original, translating, error } = detail;
  const zh = zhFor(item);
  const hasText = !!item.description;
  const canTranslate = !zh && hasText && (/[\p{L}--\p{Script=Han}]/v.test(item.description));
  const text = !original && zh ? zh : item.description || zh || '暂无项目简介';
  const switcher = zh && hasText && zh !== item.description ?
    button('original', svg('Languages', 15) + (original ? '查看中文' : '查看原文'), 'link') :
    canTranslate ? button('translate', (translating ? busy() : svg('Languages', 15)) +
      (translating ? '翻译中…' : '翻译为中文'), 'link', '将此公开简介发送至 MyMemory 翻译', translating ? 'disabled' : '') : '';
  const machine = !original && translated.get(keyOf(item))?.original === item.description;
  $('#about').innerHTML = `<div class="section-head"><h3>项目简介</h3>${switcher}</div>
    <p>${esc(text)}</p>${machine ? '<small>MyMemory 机器翻译，技术术语请对照原文。</small>' : ''}
    ${error ? `<p class="translation-error">${esc(error)}</p>` : ''}`;
}
async function translateCurrent() {
  const d = detail;
  if (!d || d.translating) return;
  d.translating = true;
  d.error = '';
  aboutText();
  try {
    const text = await api.translate(d.item.description);
    translated.set(keyOf(d.item), { original: d.item.description, zh: text });
    save('translations', [...translated].slice(-500));
    d.original = false;
    render();
  } catch (error) { d.error = error.message; }
  finally {
    d.translating = false;
    if (detail === d) aboutText();
  }
}
async function release(force = false) {
  const d = detail;
  const key = keyOf(d.item);
  const slot = $('#release');
  slot.innerHTML = `<h3>最新发布</h3><p class="loading">${busy()}正在读取 GitHub 发布信息…</p>`;
  try {
    const cached = releases.get(key);
    const result = !force && cached && Date.now() - cached.time < 600000 ? cached.data : await api.release(d.item.fullName);
    releases.set(key, { time: Date.now(), data: result });
    if (detail !== d) return;
    slot.innerHTML = result ? market.files(result, d.item.fullName) :
      '<h3>最新发布</h3><p>该仓库暂无公开的正式发布版本。</p>' + ext(href(d.item) + '/releases', '查看发布页');
  } catch (error) {
    if (detail === d) slot.innerHTML = `<div class="section-head"><h3>最新发布</h3>${button('release', '重试', 'link')}</div>
      <p>${esc(error.message)} ${ext(href(d.item) + '/releases', '打开发布页' + svg('ArrowUpRight', 14))}</p>`;
  }
}
function openDetail(item, quick = false) {
  if (!item) return;
  const key = keyOf(item);
  recent.delete(key);
  recent = new Map([[key, item], ...Array.from(recent).slice(0, 99)]);
  save('recent', Array.from(recent));
  detail = { item, original: !prefs.chinese };
  const [owner, repo] = item.fullName.split('/');
  const app = storeByKey.get(key);
  if (quick) {
    showSheet('acquire', `<div class="detail-head">${art(item, true)}
      <div><small>${esc(item.fullName)}</small><h2 id="sheet-title">${esc(item.name || repo)}</h2></div></div>
      <section id="release"></section>`);
    release(true);
    return;
  }
  const metrics = app ? `<div class="metrics"><div><small>平台</small><b>Windows</b></div>
    <div><small>分类</small><b>${esc(app.category)}</b></div>
    <div><small>许可</small><b>${esc(app.license)}</b></div></div>` :
    `<div class="metrics"><div><small>星标</small><b>${item.stars?.toLocaleString() ?? '—'}</b></div>
      <div><small>Fork</small><b>${item.forks?.toLocaleString() ?? '—'}</b></div>
      <div><small>主要语言</small><b>${esc(item.language || '—')}</b></div>
      ${item.updatedAt ? `<div><small>最近更新</small><b>${new Date(item.updatedAt).toLocaleDateString('zh-CN')}</b></div>` : ''}</div>`;
  showSheet('detail', `<div class="detail-head">${art(item, true)}
    <div><small>${esc(owner)}</small><h2 id="sheet-title">${esc(app?.name || repo)}</h2>
    <div class="buttons">${ext(href(item), '在 GitHub 中打开' + svg('ArrowUpRight', 15), 'pill blue')}
      <div class="detail-save">${bookmark(item)}</div>
      ${button('copy', svg('Copy', 16), 'icon', '复制项目链接')}</div></div></div>
    ${metrics}
    <section id="about"></section>
    <div class="tags">${item.topics.slice(0, 6).map(topic => button('topic', esc(topic), 'tag', '', `data-key="${esc(topic)}"`)).join('')}</div>
    <section id="release"></section>`);
  aboutText();
  release();
}

function editProfile() {
  showSheet('profile-editor', `<h2 id="sheet-title">GitHub 个人主页</h2>
    <p>填写用户名或主页链接，在设置中点「打开」即可前往个人主页。留空时使用浏览器当前账号的 GitHub 工作台。</p>
    <label for="profile-input">用户名或主页链接</label>
    <input id="profile-input" value="${esc(prefs.profile)}" placeholder="https://github.com/用户名"
      autocomplete="off" spellcheck="false" maxlength="128" aria-describedby="profile-feedback">
    <small id="profile-feedback" role="status"></small>
    <div class="buttons">${button('close', '取消', 'pill soft')}${button('save-profile', '保存', 'pill blue')}</div>`);
  const field = $('#profile-input');
  const validate = () => {
    const raw = field.value.trim();
    const invalid = !!raw && !profileLogin(raw);
    field.setAttribute('aria-invalid', String(invalid));
    $('#profile-feedback').textContent = invalid ? '请输入 GitHub 用户名或个人主页链接，请勿填写仓库地址。' : profileUrl(raw);
    dialog.querySelector('[data-do=save-profile]').disabled = invalid;
  };
  field.addEventListener('input', validate);
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) saveProfile();
  });
  validate();
  field.focus();
  field.select();
}
function saveProfile() {
  const raw = $('#profile-input').value.trim();
  const login = profileLogin(raw);
  if (raw && !login) return;
  changePref('profile', login);
  dialog.close();
}

function settings() {
  const toggle = (id, label) => `<label class="setting">${label}<input type="checkbox" data-pref="${id}" ${prefs[id] ? 'checked' : ''}></label>`;
  showSheet('settings', `<h2 id="sheet-title">设置</h2>
    <div class="setting">我的 GitHub
      ${button('edit-profile', (prefs.profile ? '@' + esc(prefs.profile) : '当前账号工作台') + svg('ChevronRight', 14), 'link profile-setting')}
      ${button('profile', '打开' + svg('ArrowUpRight', 14), 'link', profileUrl(prefs.profile))}</div>
    <label class="setting">外观<select data-pref="theme" aria-label="外观">
      ${[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([id, name]) =>
        `<option value="${id}" ${prefs.theme === id ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
    ${toggle('chinese', '优先显示中文简介')}
    ${toggle('sync', '浏览时自动更新榜单')}
    ${api.networkConfig ? '<div class="setting">网络与账号' + button('network', '代理、诊断与 GitHub 登录' + svg('ChevronRight', 14), 'link') + '</div>' : ''}
    <p>商店和开源平替来自内置目录。进入更新中心时会在本机识别受支持的应用，主动检查时只向 GitHub 查询对应仓库的公开版本。不会自动安装应用。</p>
    <p>优先使用社区中文简介和内置译文。手动翻译时，仅将所选项目的公开简介发送至 MyMemory。译文、收藏和最近浏览记录保存在本机。</p>
    <h3>数据来源</h3>
    ${boards.map(b => `<div class="board-date"><b>${boardName(b.id)}</b>${sourceInfo(b)}</div>`).join('')}
    <p>今日榜优先读取 GitHub 中文社区。周榜、月榜来自 GitHub Trending 中文筛选，总榜按 GitHub 全球星标数取前 200 个项目。分类由项目标签和简介匹配，可同时属于多个分类。</p>
    <small>StarArc 星屿 ${esc(version)} · 独立开发的第三方客户端</small>`);
}
function changePref(name, value) {
  prefs[name] = value;
  save('prefs', prefs);
  if (name === 'theme') theme();
  if (name === 'sync') autoSync();
  render();
}
const actions = {
  menu: () => document.body.classList.toggle('menu'),
  back: () => move(-1), forward: () => move(1),
  go: btn => navigate(state(btn.dataset.view)),
  category: btn => navigate(state('groups', { group: btn.dataset.key })),
  period: btn => {
    period = btn.dataset.key;
    resetFilters();
    render();
    autoSync();
  },
  settings,
  profile: async () => {
    try { await api.open(profileUrl(prefs.profile)); }
    catch (error) { notify(error.message); }
  },
  'edit-profile': editProfile,
  'save-profile': saveProfile,
  'clear-recent': () => showSheet('confirm', `<h2 id="sheet-title">清空最近浏览？</h2><p>将从这台设备移除全部浏览记录，已收藏的项目会保留。</p>
    <div class="buttons">${button('close', '取消', 'pill soft')}${button('confirm-clear', '确认清空', 'pill blue')}</div>`),
  'confirm-clear': () => { recent.clear(); save('recent', []); dialog.close(); render(); },
  refresh: () => sync(period, true),
  chinese: () => {
    changePref('chinese', !prefs.chinese);
    notify(prefs.chinese ? '优先显示中文简介' : '已切换至原文');
  },
  detail: btn => openDetail(visible.get(btn.dataset.key)),
  close: () => dialog.close(),
  bookmark: btn => toggleSaved(btn.dataset.key),
  original: () => { detail.original = !detail.original; aboutText(); },
  translate: translateCurrent, release: () => release(true),
  copy: async () => {
    try { await navigator.clipboard.writeText(href(detail.item)); notify('项目链接已复制'); }
    catch { notify('复制失败，请检查剪贴板权限。'); }
  },
  open: async btn => { try { await api.open(btn.dataset.url); } catch (error) { notify(error.message); } },
  topic: btn => { dialog.close(); input.value = btn.dataset.key; localSearch(); },
  clear: () => { input.value = ''; localSearch(); input.focus(); },
  local: () => { current().remote = null; resetFilters(); render(); },
  remote: () => githubSearch(), more: () => githubSearch(true),
  reset: () => { resetFilters(); render(); }
};
document.addEventListener('click', async event => {
  const btn = event.target.closest('button[data-do]');
  if (btn) {
    try { await actions[btn.dataset.do]?.(btn); }
    catch (error) { notify(error.message); }
  }
  if (event.target === dialog) {
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  }
});
dialog.addEventListener('close', () => {
  detail = null;
  mode = '';
  if (current().view === 'recent') render();
});
document.addEventListener('change', event => {
  const { field, pref } = event.target.dataset;
  if (pref) changePref(pref, event.target.type === 'checkbox' ? event.target.checked : event.target.value);
  if (field) {
    current()[field] = event.target.value;
    render();
    scroll.scrollTop = 0;
  }
});
document.addEventListener('error', e => {
  if (e.target.matches?.('.avatar img')) e.target.remove();
}, true);
document.addEventListener('keydown', e => {
  if (e.isComposing || dialog.open) return;
  if (e.ctrlKey && ['k', 'f'].includes(e.key.toLowerCase())) { e.preventDefault(); input.select(); input.focus(); }
  if (e.ctrlKey && e.key.toLowerCase() === 'r') {
    e.preventDefault();
    if (current().view === 'updates') market.actions['check-all']();
    else if (!marketViews.includes(current().view)) sync(period, true);
  }
  if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
  if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); move(1); }
  if (e.key === 'Escape') {
    if (document.body.classList.contains('menu')) document.body.classList.remove('menu');
    else if (scoped() && current().q) { e.preventDefault(); input.value = ''; localSearch(); }
    else if (current().view === 'search') { e.preventDefault(); move(-1); input.blur(); }
    else input.blur();
  }
});
input.addEventListener('input', event => { if (!event.isComposing) localSearch(); });
input.addEventListener('compositionend', localSearch);
$('#search').addEventListener('submit', event => { event.preventDefault(); githubSearch(); });
$('#glass').innerHTML = svg('Search', 16);
$('#search button').innerHTML = svg('X', 14);
try {
  theme();
  ({ boards, picks, homepage, version, apps, arch } = await api.snapshot());
  apps = storeApps(apps, picks);
  storeByKey = new Map(apps.map(app => [keyOf(app), app]));
  market = createMarket({ api, apps, arch, homepage, esc, button, go, ext, svg, busy, empty, art, summary,
    notify, time, current, remember: item => visible.set(keyOf(item), item), openDetail, showSheet,
    navigateTo: (view, replace) => navigate(state(view), replace), render, sidebar,
    refreshDetail: key => { if (detail && key === keyOf(detail.item)) release(); }
  });
  Object.assign(actions, market.actions);
  Object.assign(actions, networkActions({ api, esc, svg, button, showSheet, settings, notify, busy, dialog }));
  rebuildCatalog();
  render();
  market.init().catch(e => notify(e.message));
  if (window.migrationWarning) notify(window.migrationWarning);
  autoSync();
} catch (error) {
  page.innerHTML = empty('CircleAlert', '无法打开项目库', error.message);
  console.error(error);
}
