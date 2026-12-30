'use strict';
// Smoke-test a built Windows app with a fresh, isolated profile.
// Add --live for requests to public GitHub, gitcn.org and MyMemory.
const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { homepage, version } = require('../package.json');
const live = process.argv.includes('--live');
const dir = path.resolve('.tmp');
fs.mkdirSync(dir, {recursive:true});
const profile = fs.mkdtempSync(path.join(dir, 'test-'));
const executablePath = path.resolve('dist/release-v' + version + '/StarArc-win32-x64/StarArc.exe');
const errors = [];
let app, page;
const size = async (w, h) => app.evaluate(({ BrowserWindow }, dims) =>
  BrowserWindow.getAllWindows()[0].setContentSize(...dims), [w, h]);
const click = async selector => page.locator(selector).first().click();
const shot = async name => {
  await page.mouse.move(5, 10);
  await page.waitForTimeout(300);
  await page.screenshot({path:path.join(dir, name + '.png'), scale:'css'});
};
const launch = async () => {
  app = await electron.launch({ executablePath, args:['--user-data-dir=' + profile, '--lang=zh-CN'] });
  // Fail before editing or clicking anything if this process is not isolated,
  // or if the Electron shell cannot be intercepted. Never call the original.
  const userData = await app.evaluate(({ app, shell }) => {
    const record = async url => { record.urls.push(url); };
    record.urls = [];
    shell.openExternal = record;
    if (shell.openExternal !== record) throw new Error('无法拦截外部链接，终止测试');
    return app.getPath('userData');
  });
  assert.equal(path.relative(profile, userData), '', '客户端没有使用隔离的测试目录');
  page = await app.firstWindow();
  page.setDefaultTimeout(8500);
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForSelector('.hero');
  await size(1320, 880);
};
async function verifyRepositoryClick(target, options) {
  await target.click(options);
  const urls = await app.evaluate(async ({ shell }) => {
    // Wait for the renderer-to-main IPC without sending another click.
    for (let i = 0; i < 40 && !shell.openExternal.urls.length; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return shell.openExternal.urls.splice(0);
  });
  assert.deepEqual(urls, [homepage]);
}
async function verifyRepository() {
  assert.match(homepage, /^https:\/\/github\.com\/[a-z\d-]+\/StarArc$/i);
  const hero = page.locator('.hero');
  const button = hero.locator('[data-do=open]');
  assert.equal(await hero.locator('h1').innerText(), 'StarArc');
  assert.equal(await button.getAttribute('data-url'), homepage);
  assert.deepEqual(await app.evaluate(({ shell }) => shell.openExternal.urls), []);
  await verifyRepositoryClick(hero, { position: { x: 45, y: 45 } });
  await verifyRepositoryClick(button);
}
async function run() {
  await launch();
  assert.equal(await page.locator('.compact').count(), 6);
  assert.equal(await page.evaluate(()=>typeof window.require), 'undefined');
  if (live) {
    await page.waitForSelector('.refresh:enabled', {timeout:26000});
    console.log('自动刷新', await page.locator('.source').innerText());
    assert.match(await page.locator('.source').innerText(), /已更新/);
    await click('.refresh');
    await page.waitForSelector('.refresh:enabled', {timeout:26000});
    assert.equal(await page.locator('.warning').count(), 0);
  }
  await page.locator('#notice').waitFor({ state:'hidden' });
  await shot('discover');
  await size(390,800);
  await shot('narrow');
  await size(1320,880);
  await verifyRepository();
  await click('[data-do=settings]');
  await page.locator('[data-pref=sync]').uncheck();
  await click('dialog .close');
  const firstRank = page.locator('.ranking .compact').first();
  const savedKey = await firstRank.locator('.inspect').getAttribute('data-key');
  await firstRank.locator('.save').click();
  assert.equal(await firstRank.locator('.save').getAttribute('aria-pressed'), 'true');
  await firstRank.locator('.inspect').click();
  assert.equal((await page.locator('#sheet-title').innerText()).toLowerCase(), savedKey.split('/')[1]);
  assert.equal(await page.locator('dialog .save').getAttribute('aria-pressed'), 'true');
  await click('dialog .close');
  await click('.pick-grid [data-key="microsoft/powertoys"]');
  assert.match(await page.locator('#sheet-title').innerText(), /PowerToys/i);
  assert.match(await page.locator('#about p').innerText(), /窗口管理/);
  await click('[data-do=original]');
  assert.match(await page.locator('#about p').innerText(), /Microsoft PowerToys/i);
  await click('dialog .close');
  await click('[data-key=weekly]');
  assert.equal(await page.locator('[data-key=weekly]').getAttribute('aria-pressed'), 'true');
  await click('[data-key=monthly]');
  await click('.section-head [data-view=rank]');
  await click('[data-key=top]');
  assert.equal(await page.locator('.project').count(), 200);
  await page.locator('[data-field=language]').selectOption('Python');
  assert.ok(await page.locator('.project').count() > 1);
  assert.ok((await page.locator('.meta').allTextContents()).every(text=>text.includes('Python')));
  await page.locator('[data-field=group]').selectOption('ai');
  await page.locator('[data-field=sort]').selectOption('stars');
  await page.locator('#notice').waitFor({ state:'hidden' });
  await shot('rank');
  await click('nav [data-view=groups]');
  assert.equal(await page.locator('.group').count(), 8);
  await click('.group[data-key=dev]');
  assert.ok(await page.locator('.project').count() > 0);
  console.log('通过四榜、语言、分类、排序、收藏和中英切换');
  const search = page.locator('input[type=search]');
  await search.fill('毫无匹配的搜索结果01234567');
  await page.waitForSelector('.empty');
  await search.fill('窗口管理');
  assert.ok(await page.locator('button.inspect[data-key="microsoft/powertoys"]').count());
  await search.fill('Komi');
  await click('button.inspect[data-key="komi-store/komi-store"]');
  if (live) {
    await page.waitForSelector('.asset', { timeout:22000 });
    const url = await page.locator('.asset').first().getAttribute('data-url');
    assert.match(url, /^https:\/\/github\.com\/komi-store\/komi-store\/releases\/download\//i);
    console.log('Komi Store 发布文件', await page.locator('.asset').first().innerText());
  }
  await shot('details');
  await click('dialog .close');
  if (live) {
    await search.fill('sharkdp/bat');
    await search.press('Enter');
    await page.waitForSelector('button.inspect[data-key="sharkdp/bat"]', {timeout:22000});
    await click('button.inspect[data-key="sharkdp/bat"]');
    await click('[data-do=translate]');
    await page.waitForSelector('[data-do=original],.translation-error',{timeout:20000});
    assert.equal(await page.locator('.translation-error').count(), 0, await page.locator('#about').innerText());
    assert.match(await page.locator('#about p').innerText(),/\p{Script=Han}/u);
    assert.match(await page.locator('#about p').innerText(),/cat\(1\)/);
    console.log('联网搜索、翻译',await page.locator('#about p').innerText());
    await click('dialog .close');
  }
  await click('nav [data-view=home]');
  await click('button[data-do=settings]');
  await page.locator('[data-pref=theme]').selectOption('dark');
  await click('dialog .close');
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(28, 28, 30)');
  assert.equal(await app.evaluate(({nativeTheme}) => nativeTheme.themeSource), 'dark');
  await shot('dark');
  await size(390,800);
  await click('button.menu-btn');
  await click('[data-view=recent]');
  assert.ok(await page.locator('.project').count() >= 2);
  await click('button[data-do=clear-recent]');
  await click('button[data-do=close]');
  assert.ok(await page.locator('.project').count() >= 2);
  assert.ok(await page.evaluate(()=>document.body.scrollWidth <= window.innerWidth));
  await app.close();
  await launch();
  await verifyRepository();
  console.log('首次启动与重启后，首页横幅和主按钮都指向 StarArc 仓库，已拦截外跳');
  await click('nav [data-view=saved]');
  assert.equal(await page.locator('.project').count(), 1);
  assert.equal(await page.locator('.project .inspect').getAttribute('data-key'), savedKey);
  await click('.project .save');
  await page.waitForSelector('.empty');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme), 'dark');
  if (live) {
    assert.equal(await page.evaluate(async ()=>(await window.stararc.snapshot()).boards[0].origin),'cache');
  }
  await app.evaluate(() => { globalThis.fetch = async () => { throw new TypeError('offline'); }; });
  await click('nav [data-view=home]');
  await click('.refresh');
  await page.waitForSelector('.warning');
  assert.equal(await page.locator('.compact').count(), 6);
  await page.locator('input[type=search]').fill('Komi');
  await click('button.inspect[data-key="komi-store/komi-store"]');
  await page.waitForSelector('#release [data-do=release]');
  assert.match(await page.locator('#about p').innerText(), /\p{Script=Han}/u);
  console.log('模拟断网，保留本地搜索和简介，发布查询可重试');
  assert.deepEqual(errors, []);
  console.log('通过窄窗口、历史记录、深色模式、重启与持久化');
}
run().catch(async error => {
  console.error(error, errors);
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(0,420));
    await shot('failure');
  }
  process.exitCode = 1;
}).finally(async()=>{ await app?.close(); });
