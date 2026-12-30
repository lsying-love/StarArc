'use strict';

// Run after building. Use the packaged app.asar with the matching developer
// Electron binary so the test can redirect downloads BEFORE main.cjs registers IPC.
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const catalog = require('../data/store.json');
const { homepage, version } = require('../package.json');
const root = path.resolve(__dirname, '..');
const tmp = path.join(root, '.tmp');
const archive = path.join(root, 'dist/release-v' + version + '/StarArc-win32-x64/resources/app.asar');
const runtime = path.join(root, 'node_modules/electron/dist/electron.exe');
assert.ok(fs.existsSync(archive), '请先构建 StarArc Windows 应用');
assert.ok(fs.existsSync(runtime), '找不到本机 Electron 运行时');
fs.mkdirSync(tmp, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(tmp, 'market-'));
const profile = path.join(sandbox, 'profile');
const downloads = path.join(sandbox, 'downloads');
const entry = path.join(sandbox, 'launch.cjs');
fs.mkdirSync(profile);
fs.mkdirSync(downloads);
const zipHex = '504b0506' + '00'.repeat(18); // Valid empty ZIP, no entries.
const appId = 'localsend/localsend';
const oldVersion = '1.18.0';
const latest = 'v1.19.1';

// Serialized into a test-only launcher. The packaged download service captures
// global fetch on startup. Never fall through to a real network request.
function bootstrap({ archive, profile, downloads, zipHex, appId, latest }) {
  const { app, session } = require('electron');
  const path = require('node:path');
  const { createHash } = require('node:crypto');
  app.setPath('userData', profile);
  app.setPath('downloads', downloads);
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
      (_details, done) => done({ cancel: true }));
  });
  const bytes = Buffer.from(zipHex, 'hex');
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const urls = new Set();
  const manifest = require(path.join(archive, 'package.json'));
  const self = new URL(manifest.homepage).pathname.slice(1).toLowerCase();
  const apps = require(path.join(archive, 'data/store.json'));
  const tags = new Map(apps.map(a => [a.fullName.toLowerCase(), a.releaseSource?.split('/').pop()]));
  tags.set(self, 'v' + manifest.version);
  tags.set(appId, latest);
  globalThis.fetch = async (input, options = {}) => {
    options.signal?.throwIfAborted();
    const url = String(input);
    const name = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/latest$/)?.[1];
    if (name) {
      const key = name.toLowerCase();
      const tag = tags.get(key);
      if (!tag) return new Response(null, { status: 404 });
      const base = 'https://github.com/' + name + '/releases/';
      const assets = key !== appId ? [] : ['x64', 'arm64', 'x86'].map(arch => {
        const filename = 'LocalSend-' + tag.slice(1) + '-windows-' + arch + '-portable.zip';
        const link = base + 'download/' + tag + '/' + filename;
        urls.add(link);
        return { name: filename, browser_download_url: link, size: bytes.length, state: 'uploaded', digest };
      });
      return Response.json({ tag_name: tag, html_url: base + 'tag/' + tag, assets });
    }
    if (urls.has(url)) {
      return new Response(bytes, { headers: { 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length) } });
    }
    throw new TypeError('Offline smoke test');
  };
  require(path.join(archive, 'main.cjs'));
}
const fixture = { archive, profile, downloads, zipHex, appId, latest };
fs.writeFileSync(entry, '(' + bootstrap.toString() + ')(' + JSON.stringify(fixture) + ');\n', { flag: 'wx' });

let app, page;
const errors = [];
const locate = selector => page.locator(selector);
const click = selector => locate(selector).click();
const nav = view => click('nav [data-view="' + view + '"]');
const close = () => click('dialog[open] .close');
const search = query => locate('input[type=search]').fill(query);
const appRow = () => locate('.manager-row:has(.manager-icon[data-key="' + appId + '"])');
const waitForScan = () => locate('[data-do=check-all]:enabled').waitFor({ timeout: 30000 });
async function resize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
  await page.waitForFunction(w => Math.abs(innerWidth - w) <= 1, width);
}
async function shot(name) {
  await locate('#notice').waitFor({ state: 'hidden' });
  await page.mouse.move(4, 8);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.screenshot({ path: path.join(tmp, name + '.png'), scale: 'css', animations: 'disabled' });
  assert.ok(await page.evaluate(() => {
    const scroll = document.querySelector('#scroll');
    return document.body.scrollWidth <= innerWidth && scroll.scrollWidth <= scroll.clientWidth + 1;
  }), name + ' 页面横向溢出');
}
async function launch() {
  app = await electron.launch({ executablePath: runtime, args: [entry, '--user-data-dir=' + profile, '--lang=zh-CN'] });
  const paths = await app.evaluate(({ app }) => [app.getPath('userData'), app.getPath('downloads')]);
  assert.equal(path.relative(profile, paths[0]), '', '测试用户目录未隔离');
  assert.equal(path.relative(downloads, paths[1]), '', '测试下载目录未隔离');
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(18000);
  await locate('nav [data-view=store]').waitFor();
  assert.equal(page.url(), pathToFileURL(path.join(archive, 'ui/index.html')).href);
  assert.equal(await page.evaluate(async () => (await window.stararc.snapshot()).version), version);
  await resize(1320, 880);
}
async function setTheme(theme) {
  await click('#rail [data-do=settings]');
  await locate('[data-pref=sync]').uncheck();
  await locate('[data-pref=theme]').selectOption(theme);
  await close();
  await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
}
async function verifyStore() {
  await setTheme('light');
  await nav('store');
  assert.equal(await locate('.shop-row').count(), catalog.length);
  assert.equal(await locate('.feature-tile').count(), 2);
  await shot('store');
  await resize(390, 800);
  await shot('store-narrow');
  await resize(1320, 880);
  await click('.catalog-filter [data-group="效率办公"]');
  assert.equal(await locate('.shop-row').count(), catalog.filter(app => app.category === '效率办公').length);
  await search('局域网');
  assert.equal(await locate('.shop-inspect[data-key="localsend/localsend"]').count(), 1);
  await search('没有此应用-0000');
  await click('[data-do=reset-market]');
  assert.equal(await locate('.shop-row').count(), catalog.length);
  await search('AirDrop');
  await click('.shop-inspect[data-key="localsend/localsend"]');
  assert.equal(await locate('#sheet-title').innerText(), 'LocalSend');
  assert.match(await locate('.metrics').innerText(), /Apache-2\.0/);
  await locate('.asset.recommended').waitFor();
  await close();
  await nav('alternatives');
  await click('.target[data-target="TeamViewer"]');
  assert.match(await locate('.choices h2').innerText(), /TeamViewer/);
  assert.ok(await locate('.choice-app[data-key="rustdesk/rustdesk"]').count());
  await click('.target[data-target="AirDrop"]');
  assert.match(await locate('.choices h2').innerText(), /AirDrop/);
  assert.ok(await locate('.tradeoff').first().innerText());
  await shot('alternatives');
  await click('.choice-app[data-key="localsend/localsend"]');
  assert.equal(await locate('#sheet-title').innerText(), 'LocalSend');
  await close();
  await search('WinRAR');
  assert.equal(await locate('.choice-app[data-key="ip7z/7zip"]').count(), 1);
  console.log('通过应用分类、中文和别名搜索、空状态恢复、平替切换与详细信息');
}

async function verifyUpdates() {
  await nav('updates');
  await waitForScan();
  await click('.page-head [data-do=record]');
  await locate('#record-app').selectOption({ value: appId });
  await locate('#record-version').fill(oldVersion);
  await click('[data-do=save-version]');
  await locate('dialog').waitFor({ state: 'hidden' });
  assert.match(await appRow().innerText(), /手动记录/);
  await click('[data-do=check-all]');
  await waitForScan();
  await appRow().locator('.version-state.available').waitFor();
  assert.ok((await appRow().innerText()).includes(latest));
  const self = new URL(homepage).pathname.slice(1).toLowerCase();
  await locate('.manager-row:has(.manager-icon[data-key="' + self + '"]) .version-state.current').waitFor();
  await shot('updates');
  await appRow().locator('[data-do=get]').click();
  await locate('dialog.acquire .asset.recommended').waitFor();
  const arch = await page.evaluate(async () => (await window.stararc.snapshot()).arch);
  const filename = 'LocalSend-' + latest.slice(1) + '-windows-' + (arch === 'ia32' ? 'x86' : arch) + '-portable.zip';
  assert.ok((await locate('.asset.recommended').innerText()).includes(filename));
  assert.equal(await locate('dialog .asset').count(), 3);
  await shot('smart-download');
  await click('.asset.recommended [data-do=download]');
  await locate('.task-status.completed').waitFor();
  assert.match(await locate('.task-status').innerText(), /SHA-256 一致/);
  const folder = path.join(downloads, 'StarArc');
  assert.deepEqual(fs.readdirSync(folder), [filename]);
  assert.equal(fs.readFileSync(path.join(folder, filename)).toString('hex'), zipHex);
  await shot('downloads');
  console.log('通过当前版本、手动记录、模拟检查更新、架构推荐、隔离 ZIP 保存与 SHA-256 校验');
}

async function run() {
  await launch();
  await verifyStore();
  await verifyUpdates();
  await setTheme('dark');
  await nav('store');
  await shot('store-dark');
  await nav('alternatives');
  await resize(390, 800);
  for (const option of await locate('.targets select option').allTextContents()) {
    await locate('.targets select').selectOption({ label: option });
    assert.ok(await page.evaluate(() => {
      const scroll = document.querySelector('#scroll');
      const action = document.querySelector('.choice .get').getBoundingClientRect();
      return scroll.scrollWidth <= scroll.clientWidth + 1 && action.right <= innerWidth;
    }), '窄窗口内应能直接获取 ' + option + ' 的平替');
  }
  await locate('.targets select').selectOption({ label: 'AirDrop' });
  assert.match(await locate('.choices h2').innerText(), /AirDrop/);
  await shot('alternatives-narrow');
  await app.close();
  await launch();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await nav('downloads');
  await locate('.task-status.completed').waitFor();
  assert.match(await locate('.task-status').innerText(), /SHA-256 一致/);
  await nav('updates');
  await waitForScan();
  await appRow().locator('.version-state.available').waitFor();
  assert.ok((await appRow().innerText()).includes(oldVersion), '下载不能改变本机版本');
  await appRow().locator('[data-do=record]').click();
  await click('dialog [data-do=untrack]');
  await locate('dialog').waitFor({ state: 'hidden' });
  assert.equal(await appRow().filter({ hasText: '手动记录' }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('通过深色模式、窄屏布局、重启持久化、下载与安装状态分离、移除手动记录');
}
run().catch(async error => {
  console.error(error, errors);
  process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(tmp, 'market-failure.png'), scale: 'css' });
}).finally(async () => { await app?.close(); });
