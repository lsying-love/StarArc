'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { createDownloads } = require('../lib/downloads.cjs');
const { latestRelease } = require('../lib/github.cjs');
const { describePackage, recommendAsset } = require('../ui/packages.mjs');

const repo = 'demo/app';
const name = 'App-Setup-x64.exe';
const tag = '1.2.3';
const body = 'example';
const digest = 'sha256:' + createHash('sha256').update(body).digest('hex');
const url = 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name;
const asset = { name, url, size: body.length, digest };
const release = { tag, assets: [asset] };

function fixture(t, config = {}) {
  const temp = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(temp, 'stararc-test-'));
  const folder = path.join(dir, 'Downloads');
  const historyFile = path.join(dir, 'settings', 'downloads.json');
  const events = [];
  const service = createDownloads({
    folder, historyFile, notify: task => events.push(task),
    fetchImpl: async () => new Response(body),
    getRelease: async () => release, ...config
  });
  t.after(async () => {
    await service.shutdown();
    assert.equal(path.dirname(dir), temp);
    fs.rmSync(dir, { force: true, recursive: true });
  });
  return { ...service, folder, historyFile, events };
}

async function finish(service, task = service.start(repo, tag, name)) {
  for (let i = 0; i < 300; i++) {
    const snapshot = service.list().find(item => item.id === task.id);
    if (snapshot.status !== 'downloading') return snapshot;
    await wait(10);
  }
  throw new Error('下载模拟超时');
}

test('LocalSend 选择本机 GUI，正确区分 arm-64、x86-64 和 CLI', () => {
  const packages = ['LocalSend-1.19.1-windows-arm-64.zip', 'LocalSend-1.19.1-windows-x86-64.exe',
    'LocalSend-1.19.1-windows-x86-64.zip', 'LocalSend-CLI-1.19.1-windows-arm-64.exe',
    'LocalSend-CLI-1.19.1-windows-x86-64.exe'].map(name => ({ name }));
  assert.equal(recommendAsset(packages, 'x64'), packages[1]);
  assert.equal(recommendAsset(packages, 'arm64'), packages[0]);
  assert.equal(recommendAsset(packages, 'ia32'), null);
  assert.equal(describePackage('Code-win32-arm64.zip', 'arm64').arch, 'arm64');
  assert.equal(describePackage('App-x86.msi', 'ia32').compatible, true);
  assert.equal(describePackage('demo-aarch64.exe').compatible, false);
  assert.equal(describePackage('demo-win-x86_64-portable.7z').kind, 'portable');
  assert.equal(describePackage('demo-universal.msixbundle').compatible, true);
  assert.equal(describePackage('demo-win64.msi').kind, 'installer');
});

test('拒绝非 Windows、调试符号、模糊架构和多个等价候选', () => {
  for (const item of ['demo-x64.zip', 'demo-darwin-arm64.zip', 'demo-windows-x64-debug.exe',
    'demo-win-x64.pdb.zip', 'app-linux-x64.exe', 'demo-win64-source.zip', 'demo-win-x64-symbols.zip',
    'app-win-x64.zip.sig', 'source.tar.gz', 'app-arm64.dmg', 'app.apk', 'app.lnk']) {
    assert.equal(describePackage(item), null, item);
  }
  for (const item of ['Komi-Store-1.9.4.exe', 'app-win-x64-arm64.zip', 'App-windows-portable.zip']) {
    assert.equal(describePackage(item).arch, 'unknown', item);
    assert.equal(recommendAsset([{ name: item }]), null);
  }
  assert.equal(recommendAsset([{ name: 'AppUserSetup-x64.exe' }, { name: 'AppSystemSetup-x64.exe' }]), null);
  const portable = { name: 'App-win-amd64-portable.zip' };
  assert.equal(recommendAsset([portable, { name: 'App-win-x64.zip' }]), portable);
});

test('GitHub 仅传递规范的 SHA-256 摘要', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    tag_name: tag, assets: [{ name, browser_download_url: url, size: body.length, digest: digest.toUpperCase() },
      { name: 'a.zip', browser_download_url: url.replace(name, 'a.zip'), digest: 'sha256:incorrect' }]
  }));
  const result = await latestRelease(repo);
  assert.deepEqual(result.assets[0], asset);
  assert.ok(!('digest' in result.assets[1]));
});

test('主进程快照、白名单跳转、进度、同名保护、重启定位和文件变更检查', async t => {
  const cdn = 'https://release-assets.githubusercontent.com/test?signature=private-test';
  const service = fixture(t, {
    getRelease: async () => { throw new Error('不应请求'); },
    fetchImpl: async (target, options) => {
      assert.equal(options.redirect, 'manual');
      if (target === url) return Response.redirect(cdn, 302);
      assert.equal(target, cdn);
      return new Response(body, { headers: { 'Content-Length': String(body.length) } });
    }
  });
  const original = path.join(service.folder, name);
  fs.mkdirSync(service.folder);
  fs.writeFileSync(original, 'existing');
  const copy = structuredClone(release);
  service.rememberRelease(repo, copy);
  copy.assets[0].url = 'https://example.org';
  const task = service.start(repo, tag, name);
  assert.equal(task.status, 'downloading');
  assert.equal(service.start(repo, tag, name).id, task.id);
  task.name = '../not-an-app';
  const done = await finish(service, task);
  assert.equal(done.status, 'completed', done.error);
  assert.equal(done.verified, true);
  assert.equal(done.received, body.length);
  assert.ok(service.events.some(e => e.status === 'downloading' && e.received > 0));
  assert.equal(fs.readFileSync(original, 'utf8'), 'existing');
  const file = service.reveal(task.id);
  assert.equal(path.basename(file), 'App-Setup-x64 (1).exe');
  assert.equal(fs.readFileSync(file, 'utf8'), body);
  assert.ok(!fs.readFileSync(service.historyFile, 'utf8').includes('https:'));
  const restored = createDownloads({ folder: service.folder, historyFile: service.historyFile });
  assert.equal(restored.reveal(task.id), file);
  fs.appendFileSync(file, 'changed');
  assert.throws(() => restored.reveal(task.id), /变化/);
});

test('网页仅示近似体积时，结合响应大小和 SHA-256；允许已知大小但无摘要', async t => {
  const service = fixture(t, { fetchImpl: async () => new Response(body, { headers: { 'Content-Length': String(body.length) } }) });
  service.rememberRelease(repo, { tag, assets: [{ ...asset, size: 0, approxSize: '1 KB' }] });
  const first = await finish(service);
  assert.equal(first.verified, true, first.error);
  assert.equal(first.total, body.length);
  service.rememberRelease(repo, { tag, assets: [{ ...asset, digest: undefined }] });
  const second = await finish(service);
  assert.equal(second.status, 'completed', second.error);
  assert.equal(second.verified, false);
});

test('禁止路径穿越、设备名、错误标签、跨仓库文件和无独立校验依据的请求', async t => {
  let fetches = 0;
  const service = fixture(t, { fetchImpl: async () => { fetches++; return new Response(body); } });
  for (const value of ['../A.exe', '..\\A.exe', 'CON.msi', 'A:stream.exe', 'A%2Ffile.exe', 'COM1.exe', 'https://example.org/a.exe']) {
    assert.throws(() => service.start(repo, tag, value), /无效/);
  }
  assert.throws(() => service.start(repo, '../a', name), /无效/);
  for (const change of [{ url: url.replace(repo, 'demo/other') }, { url: url.replace('github.com', 'example.org') },
    { url: url.replace(tag, '2.0') }, { digest: 'invalid' }, { digest: '', size: 0 }]) {
    service.rememberRelease(repo, { tag, assets: [{ ...asset, ...change }] });
    assert.equal((await finish(service)).status, 'failed');
  }
  assert.equal(fetches, 0);
});

test('拒绝非 HTTPS 和非白名单跳转，不跟随伪装主机', async t => {
  for (const location of ['https://objects.githubusercontent.com.invalid/example',
    'http://release-assets.githubusercontent.com/asset', 'https://user@objects.githubusercontent.com/asset']) {
    let count = 0;
    const service = fixture(t, { fetchImpl: async () => { count++; return Response.redirect(location); } });
    const done = await finish(service);
    assert.match(done.error, /跳转/);
    assert.equal(count, 1);
    assert.deepEqual(fs.readdirSync(service.folder), []);
  }
});

test('摘要、响应大小或实际字节数不符时清理临时文件并允许重试', async t => {
  const responses = [new Response(body + 'a'), new Response('a'), new Response('changed'),
    new Response(body, { headers: { 'Content-Length': '900' } }), new Response(body)];
  const service = fixture(t, { fetchImpl: async () => responses.shift() });
  for (const reason of [/大小/, /大小/, /SHA-256/, /大小/]) {
    const done = await finish(service);
    assert.equal(done.status, 'failed');
    assert.match(done.error, reason);
    assert.deepEqual(fs.readdirSync(service.folder), []);
  }
  assert.equal((await finish(service)).status, 'completed');
});

test('取消与退出中止正在读取的数据，保留已取消记录', async t => {
  const service = fixture(t, {
    fetchImpl: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); } }))
  });
  const first = service.start(repo, tag, name);
  await wait(25);
  assert.equal(service.cancel(first.id), true);
  assert.equal(service.cancel(first.id), false);
  service.start(repo, tag, name);
  await wait(25);
  await service.shutdown();
  assert.equal(service.list().length, 2);
  assert.ok(service.list().every(task => task.status === 'cancelled'));
  assert.deepEqual(fs.readdirSync(service.folder), []);
  assert.throws(() => service.start(repo, tag, name), /退出/);
});

test('缓存失效后重新检查最新版本，保留 GitHub 频率限制提示', async t => {
  const service = fixture(t, {
    releaseTTL: 0, getRelease: async () => { throw new Error('GitHub 暂时限制了请求，请 30 秒后重试。'); }
  });
  service.rememberRelease(repo, release);
  assert.match((await finish(service)).error, /30 秒/);
});

test('元数据读取阻塞时仍可超时或快速退出，不误存文件', async t => {
  const service = fixture(t, { timeoutMs: 50, getRelease: () => new Promise(() => {}) });
  assert.match((await finish(service)).error, /超时/);
  service.start(repo, tag, name);
  await wait(5);
  await service.shutdown();
  assert.equal(service.list()[0].status, 'cancelled');
  assert.equal(fs.existsSync(service.folder), false);
});

test('不信任历史记录写入的外部路径，未完成的任务允许重试', async t => {
  const service = fixture(t);
  const done = await finish(service);
  assert.equal(done.status, 'completed', done.error);
  fs.writeFileSync(service.historyFile, JSON.stringify([
    { ...done, savedName: '../unrelated.exe' }, { ...done, status: 'downloading' }
  ]));
  const restored = createDownloads({ folder: service.folder, historyFile: service.historyFile });
  assert.equal(restored.list().length, 1);
  assert.equal(restored.list()[0].status, 'failed');
  assert.throws(() => restored.reveal(done.id), /完成/);
});
