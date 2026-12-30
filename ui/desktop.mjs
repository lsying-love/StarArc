// The WebView only dispatches typed commands. URLs and file identities are
// rechecked in Rust, never opened by an unrestricted shell plugin.
const native = window.__TAURI__;
const $ = selector => document.querySelector(selector);

async function call(command, args) {
  try { return await native.core.invoke(command, args); }
  catch (error) { throw error instanceof Error ? error : new Error(String(error)); }
}

async function importLegacy() {
  const marker = 'stararc-import-v1';
  if (localStorage.getItem(marker)) return;
  const data = await call('legacy_data');
  for (const key of ['saved', 'recent', 'prefs', 'translations']) {
    if (Object.hasOwn(data, key) && localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify(data[key]));
    }
  }
  await call('finish_migration');
  localStorage.setItem(marker, 'done');
}

function windowButtons() {
  const win = native.window.getCurrentWindow();
  const bar = document.createElement('div');
  bar.id = 'caption';
  for (const [key, label, icon] of [
    ['minimize', '最小化', 'M3 8h10'],
    ['maximize', '最大化', 'M3.5 3.5h9v9h-9z'],
    ['close', '关闭窗口', 'M3 3l10 10M3 13L13 3']
  ]) {
    const btn = document.createElement('button');
    btn.dataset.window = key;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path stroke="currentColor" fill="none" d="' + icon + '"/></svg>';
    btn.onclick = () => (key === 'maximize' ? win.toggleMaximize() : win[key]());
    bar.append(btn);
  }
  document.body.append(bar);
  async function caption() {
    const max = await win.isMaximized();
    const btn = $('[data-window=maximize]');
    btn.title = max ? '还原' : '最大化';
    btn.setAttribute('aria-label', btn.title);
    btn.querySelector('path').setAttribute('d', max ? 'M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8z' : 'M3.5 3.5h9v9h-9z');
  }
  window.addEventListener('resize', caption);
  caption();
  document.addEventListener('mousedown', e => {
    if (e.button !== 0 || !e.target.closest('.brand,#toolbar') || e.target.closest('button,input,form,select')) return;
    e.preventDefault();
    if (e.detail === 2) win.toggleMaximize();
    else win.startDragging();
  });
}

if (native && !window.stararc) {
  windowButtons();
  let onProgress = () => {};
  const ready = native.event.listen('download-progress', event => onProgress(event.payload));
  window.stararc = Object.freeze({
    snapshot: () => call('snapshot'),
    refresh: id => call('refresh', { id }),
    search: (query, page = 1) => call('search', { query, page }),
    release: name => call('release', { name }),
    translate: text => call('translate', { text }),
    open: url => call('open', { url }),
    theme: choice => call('theme', { choice }),
    downloads: async () => { await ready; return call('downloads'); },
    download: (name, tag, file) => call('download', { name, tag, file }),
    cancelDownload: id => call('cancel_download', { id }),
    revealDownload: id => call('reveal_download', { id }),
    installed: () => call('installed'),
    checkUpdates: name => call('check_updates', { name: name || null }),
    trackVersion: (name, local) => call('track_version', { name, local }),
    untrackVersion: name => call('untrack_version', { name }),
    onDownload: callback => {
      onProgress = callback;
      return () => { if (callback === onProgress) onProgress = () => {}; };
    },
    networkConfig: () => call('network_config'),
    saveNetwork: settings => call('save_network', { settings }),
    diagnose: settings => call('diagnose', { settings }),
    connectGithub: token => call('connect_github', { token }),
    logoutGithub: () => call('logout_github')
  });
  try { await importLegacy(); }
  catch { window.migrationWarning = '部分旧版数据未能导入，原记录已保留。'; }
}
