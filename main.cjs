'use strict';

const { app, BrowserWindow, ipcMain, shell, nativeTheme, session, screen, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createLibrary, localize } = require('./lib/library.cjs');
const { latestRelease, searchRepos } = require('./lib/github.cjs');
const { translate } = require('./lib/translate.cjs');
const { canOpen } = require('./lib/links.cjs');
const { homepage, version } = require('./package.json');

const entry = path.join(__dirname, 'ui/index.html');
let win;
function overlay() {
  return { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f4f4f5' : '#49494f', height: 42 };
}

function handle(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.senderFrame !== win?.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(entry).href) {
      return { error: '不允许的请求来源。' };
    }
    try { return { data: await handler(...args) }; }
    catch (err) { return { error: err.message || '操作未完成，请稍后重试。' }; }
  });
}

function register() {
  const library = createLibrary(path.join(app.getPath('userData'), 'boards'));
  handle('snapshot', () => ({ ...library.snapshot(), homepage, version }));
  handle('refresh', id => library.refresh(id));
  handle('search', async (query, page) => {
    if (typeof query !== 'string' || query.length > 256) throw new Error('请输入 256 个字符以内的关键词。');
    const result = await searchRepos(query, page);
    return { total: result.total, items: result.items.map(localize) };
  });
  handle('release', latestRelease);
  handle('translate', translate);
  handle('open', async url => {
    if (!canOpen(url)) throw new Error('仅支持打开 GitHub 主页、项目、发布页和榜单来源。');
    await shell.openExternal(url);
  });
  handle('theme', theme => {
    if (['system', 'light', 'dark'].includes(theme)) nativeTheme.themeSource = theme;
  });
  nativeTheme.on('updated', () => {
    if (win && !win.isDestroyed()) win.setTitleBarOverlay(overlay());
  });
}

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    title: 'StarArc 星屿',
    width: Math.min(1320, width), height: Math.min(880, height),
    minWidth: 370, minHeight: 510, show: false,
    icon: path.join(__dirname, 'ui/assets/stararc.ico'),
    titleBarStyle: 'hidden', titleBarOverlay: overlay(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true,
      nodeIntegration: false, contextIsolation: true, webviewTag: false, spellcheck: false }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  win.loadFile(entry);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.stararc.desktop');
    Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    register();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
