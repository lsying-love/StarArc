// Run with node scripts/tauri-smoke.mjs [path/to/StarArc.exe] [--live].
// The CDP port, WebView2 profile, native state and downloads belong to this run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const live = args.includes('--live');
const exe = path.resolve(args.find(a => /\.exe$/i.test(a)) || path.join(root, 'src-tauri/target/release/StarArc.exe'));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const { version } = read('src-tauri/tauri.conf.json');
const catalog = read('data/store.json');
const { homepage } = read('package.json');
const output = path.join(root, '.tmp/tauri-smoke');
fs.mkdirSync(output, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(output, 'run-'));
const fixture = args.find(a => /^--fixture=migration-test-[A-Za-z0-9]+$/.test(a));
if (fixture) {
  const from = path.join(root, '.tmp', fixture.slice(10), 'Local Storage');
  fs.cpSync(from, path.join(sandbox, 'legacy/Local Storage'), { recursive:true });
}
const profile = path.join(sandbox, 'webview');
const appID = 'localsend/localsend';
const trackedVersion = '1.18.0';
const errors = [];
let child, browser, page, exited;
const locate = selector => page.locator(selector);
const click = selector => locate(selector).first().click();
const closeSheet = () => click('dialog[open] .close');
const search = value => locate('input[type=search]').fill(value);
const manager = () => locate('.manager-row:has(.manager-icon[data-key="' + appID + '"])');
const safe = message => String(message)
  .replace(/(?:https?|wss?):\/\/[^\s'"<>]+/gi, '[url]')
  .replace(/(?:github_pat_|gh[pousr]_)\S+/gi, '[token]')
  .split('\n')[0].slice(0, 240);

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function launch() {
  const port = await unusedPort();
  const endpoint = 'http://127.0.0.1:' + port;
  child = spawn(exe, ['--stararc-smoke-test'], {
    cwd: path.dirname(exe), stdio: 'ignore', windowsHide: true,
    env: {
      ...process.env,
      STARARC_TEST_ROOT: sandbox,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port + ' --remote-debugging-address=127.0.0.1'
    }
  });
  let failed;
  exited = new Promise(resolve => {
    child.once('error', err => { failed = err; resolve(); });
    child.once('exit', code => { failed = new Error('StarArc 进程已退出，退出码 ' + code); resolve(); });
  });
  const until = Date.now() + 35000;
  while (Date.now() < until) {
    if (failed) throw failed;
    if (!browser) {
      const ready = await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(800) })
        .then(r => r.ok).catch(() => false);
      if (ready) browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 });
    }
    page = browser?.contexts().flatMap(c => c.pages()).find(p => /^https?:\/\/tauri\.localhost\//.test(p.url()));
    if (page) break;
    await delay(150);
  }
  assert.ok(page, '未连接到 StarArc 的本地 WebView2 页面。请确认未运行另一实例。');
  page.setDefaultTimeout(12000);
  page.on('pageerror', err => errors.push(safe(err.message)));
  page.on('console', event => {
    if (event.type() === 'error' && !/Failed to load resource|net::ERR_/.test(event.text())) {
      errors.push(safe(event.text()));
    }
  });
  await locate('.hero').waitFor();
  const snapshot = await page.evaluate(async () => {
    const { version, smokeTest, boards, apps } = await window.stararc.snapshot();
    return { version, smokeTest, boards: boards.length, apps: apps.length };
  });
  assert.equal(snapshot.smokeTest, true, '未进入后端隔离测试模式，终止操作');
  assert.ok(fs.existsSync(profile) && fs.readdirSync(profile).length, 'WebView2 未使用隔离目录');
  assert.equal(snapshot.version, version);
  assert.equal(snapshot.boards, 4);
  assert.equal(snapshot.apps, catalog.length);
  assert.equal(await locate('.hero [data-do=open]').first().getAttribute('data-url'), homepage);
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  console.log('已连接 StarArc v' + version + ' 隔离 WebView2');
}

async function stop(strict = true) {
  if (!child) return;
  try {
    if (page && !page.isClosed()) {
      await locate('[data-window=close]').first().click({ timeout: 3000 }).catch(() => {});
    }
    const clean = await Promise.race([exited.then(() => true), delay(5500, false, { ref: false })]);
    if (!clean && child.pid) {
      child.kill();
      await exited;
    }
    if (strict) assert.ok(clean && child.exitCode === 0, '窗口未正常关闭');
  } finally {
    await browser?.close().catch(() => {});
    child = browser = page = undefined;
  }
}

async function shot(name) {
  await locate('#notice').waitFor({ state: 'hidden' });
  await page.mouse.move(4, 8);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  assert.ok(await page.evaluate(() => {
    const scroll = document.querySelector('#scroll');
    return document.body.scrollWidth <= innerWidth + 1 && scroll.scrollWidth <= scroll.clientWidth + 1;
  }), name + ' 页面横向溢出');
}

async function rail(selector) {
  if (!await locate('#rail').isVisible()) await click('button.menu-btn');
  await click('#rail ' + selector);
}
const nav = view => rail('nav [data-view="' + view + '"]');

async function theme(value) {
  await rail('[data-do=settings]');
  await locate('[data-pref=sync]').uncheck();
  await locate('[data-pref=theme]').selectOption(value);
  await closeSheet();
  await page.waitForFunction(v => document.documentElement.dataset.theme === v, value);
}

async function networkSettings() {
  const open = async () => {
    await rail('[data-do=settings]');
    await click('dialog [data-do=network]');
    await locate('#net-mode').waitFor();
  };
  await open();
  await locate('#net-mode').selectOption('custom');
  await locate('#net-proxy').fill('http://127.0.0.1:7890');
  await locate('#net-mode').selectOption('system');
  await click('dialog #site-routes summary');
  await locate('[data-direct=community]').check();
  if (args.includes('--split')) {
    await locate('#net-mode').selectOption('split');
  }
  if (live) {
    await click('[data-do=diagnose]');
    await locate('.probe').first().waitFor({timeout: 16000});
    assert.equal(await locate('.probe').count(), 5);
  }
  await shot('network');
  await click('[data-do=save-network]');
  await locate('#net-mode').waitFor({ state: 'hidden' });
  if (await locate('dialog[open]').count()) await closeSheet();
  await open();
  assert.equal(await locate('#net-mode').inputValue(), args.includes('--split') ? 'split' : 'system');
  assert.equal(await locate('[data-direct=community]').isChecked(), true);
  await closeSheet();
  if (await locate('dialog[open]').count()) await closeSheet();
  console.log('通过代理模式切换和系统代理设置保存');
}

async function discovery() {
  await theme('light');
  await networkSettings();
  assert.equal(await locate('.compact').count(), 6);
  await shot('discover');
  for (const id of ['weekly', 'monthly']) {
    await click('[data-key=' + id + ']');
    assert.equal(await locate('[data-key=' + id + ']').first().getAttribute('aria-pressed'), 'true');
  }
  const first = locate('.ranking .compact').first();
  const saved = await first.locator('.inspect').getAttribute('data-key');
  await first.locator('.save').click();
  assert.equal(await first.locator('.save').getAttribute('aria-pressed'), 'true');
  await nav('rank');
  await click('[data-key=top]');
  assert.equal(await locate('.project').count(), 200);
  await locate('[data-field=language]').selectOption('Python');
  assert.ok(await locate('.project').count() > 1);
  assert.ok((await locate('.meta').allTextContents()).every(t => t.includes('Python')));
  await locate('[data-field=group]').selectOption('ai');
  await locate('[data-field=sort]').selectOption('stars');
  await shot('rank');
  await nav('groups');
  assert.equal(await locate('.group').count(), 8);
  await click('.group[data-key=dev]');
  assert.ok(await locate('.project').count() > 0);
  await search('无结果的关键词01234');
  await locate('.empty').first().waitFor();
  await search('窗口管理');
  await locate('button.inspect[data-key="microsoft/powertoys"]').first().waitFor();
  console.log('通过首页、收藏、四榜、语言筛选、分类、排序和中文搜索');
  return saved;
}

async function store() {
  await nav('store');
  assert.equal(await locate('.shop-row').count(), catalog.length);
  assert.equal(await locate('.feature-tile').count(), 2);
  await shot('store');
  await click('.catalog-filter [data-group="效率办公"]');
  assert.equal(await locate('.shop-row').count(), catalog.filter(app => app.category === '效率办公').length);
  await search('局域网');
  assert.equal(await locate('.shop-inspect[data-key="localsend/localsend"]').count(), 1);
  await search('没有此应用-0000');
  await click('[data-do=reset-market]');
  assert.equal(await locate('.shop-row').count(), catalog.length);
  await search('AirDrop');
  assert.ok(await locate('.shop-inspect[data-key="localsend/localsend"]').count());
  await nav('alternatives');
  for (const [name, repo] of [['TeamViewer', 'rustdesk/rustdesk'], ['AirDrop', appID]]) {
    const menu = locate('.targets select');
    if (await menu.isVisible()) await menu.selectOption({ label: name });
    else await click('.target[data-target="' + name + '"]');
    assert.ok((await locate('.choices h2').innerText()).includes(name));
    assert.ok(await locate('.choice-app[data-key="' + repo + '"]').count());
    assert.ok(await locate('.tradeoff').first().innerText());
  }
  await shot('alternatives');
  await search('WinRAR');
  assert.equal(await locate('.choice-app[data-key="ip7z/7zip"]').count(), 1);
  await nav('downloads');
  await locate('.empty').first().waitFor();
  assert.equal(await locate('.task-status').count(), 0);
  console.log('通过应用商店分类、别名搜索、开源平替与空下载列表');
}

async function updates(remove) {
  await nav('updates');
  await locate('[data-do=check-all]:enabled').waitFor({ timeout: 30000 });
  const self = new URL(homepage).pathname.slice(1).toLowerCase();
  const own = locate('.manager-row:has(.manager-icon[data-key="' + self + '"])');
  assert.ok((await own.innerText()).includes(version));
  if (!remove) {
    await click('.page-head [data-do=record]');
    await locate('#record-app').selectOption({ value: appID });
    await locate('#record-version').fill(trackedVersion);
    await click('[data-do=save-version]');
    await locate('dialog').waitFor({ state: 'hidden' });
  }
  assert.match(await manager().innerText(), /手动记录/);
  assert.ok((await manager().innerText()).includes(trackedVersion));
  if (remove) {
    await manager().locator('[data-do=record]').click();
    await click('dialog [data-do=untrack]');
    await locate('dialog').waitFor({ state: 'hidden' });
    assert.equal(await manager().filter({ hasText: '手动记录' }).count(), 0);
  }
  const state = JSON.parse(fs.readFileSync(path.join(sandbox, 'updates.json'), 'utf8'));
  assert.equal(state.manual.some(item => item.fullName.toLowerCase() === appID && item.version === trackedVersion), !remove);
}

async function liveProbes() {
  // Return short measurements only. Never output upstream URLs, tokens, or response bodies.
  const results = await page.evaluate(async () => {
    const api = window.stararc;
    const measure = async (name, run) => {
      const start = performance.now();
      let timer;
      try {
        const value = await Promise.race([run(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('超时')), 65000);
        })]);
        return { name, value, ms: Math.round(performance.now() - start) };
      } catch (error) {
        const reason = /超时|限额|限制|额度已用完|未返回中文|无法连接|网络|不可用|TLS|HTTP \d{3}/.exec(String(error))?.[0] || '未通过';
        return { name, failed: reason };
      } finally { clearTimeout(timer); }
    };
    return Promise.all([
      measure('今日榜', async () => { const b = await api.refresh('daily'); return { source:b.source, count:b.items.length }; }),
      measure('周榜项目', async () => (await api.refresh('weekly')).items.length),
      measure('7-Zip 发布文件', async () => (await api.release('ip7z/7zip')).assets.length),
      measure('GitHub 搜索', async () => (await api.search('localsend', 1)).items.length),
      measure('翻译', async () => /\p{Script=Han}/u.test(await api.translate('An open source text editor.'))),
      measure('分站诊断', async () => (await api.diagnose(await api.networkConfig()))
        .map(({ name, ok, ms, message }) => ({ name, ok, ms, message })))
    ]);
  });
  for (const row of results) {
    const failed = row.failed || !row.value || (Array.isArray(row.value) && row.value.some(item => !item.ok));
    console.log(failed ? '联网未通过' : '联网通过', JSON.stringify(row));
  }
}

async function offlineCache() {
  // A deliberately closed local port must fail without a background direct fallback.
  const ok = await page.evaluate(async () => {
    const api = window.stararc;
    const before = await api.snapshot();
    const preferred = await api.networkConfig();
    try {
      await api.saveNetwork({mode:'custom',proxy:'http://127.0.0.1:1'});
      let blocked = false;
      try { await api.refresh('weekly'); } catch { blocked = true; }
      const cached = await api.snapshot();
      return blocked && cached.boards.every((b,i) => b.items.length && b.fetchedAt === before.boards[i].fetchedAt);
    } finally { await api.saveNetwork(preferred); }
  });
  assert.equal(ok, true);
  console.log('通过断网保留四榜与代理失败时禁止静默直连');
}

async function verifyDownload() {
  const result = await page.evaluate(async () => {
    const api = window.stararc;
    const repo = 'ip7z/7zip';
    const release = await api.release(repo);
    const file = release.assets.find(a => /^7z\d+-x64\.exe$/i.test(a.name) && a.digest && a.size <= 5e6);
    if (!file) throw Error('没有合适的 7-Zip 校验样本');
    const task = await api.download(repo, release.tag, file.name);
    const end = Date.now() + 150000;
    while (Date.now() < end) {
      const row = (await api.downloads()).find(t => t.id === task.id);
      if (row?.status === 'completed') return { name:row.savedName, bytes:row.received, verified:row.verified, digest:file.digest };
      if (row?.status === 'failed') throw Error(row.error);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await api.cancelDownload(task.id);
    throw Error('发布文件样本下载超时');
  });
  assert.match(result.name, /^7z\d+-x64\.exe$/i);
  assert.equal(result.verified, true);
  const filename = path.join(sandbox, 'downloads', result.name);
  const bytes = fs.readFileSync(filename);
  assert.equal(bytes.length, result.bytes);
  assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), result.digest);
  assert.match(fs.readFileSync(filename + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
  console.log('已验证发布文件、SHA-256 和 Windows 下载来源标记', result.bytes, 'bytes');
}

async function run() {
  await launch();
  if (fixture) {
    const imported = await page.evaluate(() => {
      const get = key => JSON.parse(localStorage.getItem(key));
      const ok = get('prefs')?.profile === 'sample-user' && get('prefs')?.theme === 'dark'
        && get('saved')?.length === 1 && get('recent')?.length === 1 && get('translations')?.[0]?.[1]?.zh === '测试译文';
      if (ok) { localStorage.setItem('saved','[]'); localStorage.setItem('recent','[]'); }
      return ok;
    });
    assert.equal(imported, true, '旧版 Chromium LevelDB 未能完整导入');
    console.log('已验证旧版收藏、历史、译文与主题迁移');
    await stop();
    await launch();
  }
  const saved = await discovery();
  await store();
  await updates(false);
  await theme('dark');
  await nav('store');
  await shot('store-dark');
  assert.deepEqual(errors, []);
  await stop();
  await launch();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await nav('saved');
  assert.equal(await locate('.project').count(), 1);
  assert.equal(await locate('.project .inspect').getAttribute('data-key'), saved);
  await click('.project .save');
  await locate('.empty').first().waitFor();
  await updates(true);
  console.log('通过更新中心手动记录、重启、深色模式、收藏持久化和记录移除');
  if (live) await liveProbes();
  if (args.includes('--live-download')) await verifyDownload();
  await offlineCache();
  await stop();
  assert.deepEqual(errors, []);
  console.log('StarArc WebView2 界面测试通过');
}

run().catch(async error => {
  const frame = /tauri-smoke\.mjs:\d+:\d+/.exec(error.stack || '')?.[0] || '';
  console.error(frame, safe(error.message), errors);
  process.exitCode = 1;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(output, 'failure.png'), scale: 'css', timeout: 3500 }).catch(() => {});
  }
}).finally(() => stop(false));
