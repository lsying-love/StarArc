'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createUpdates, registryRules, compareVersions } = require('../lib/updates.cjs');
const { homepage } = require('../package.json');
const self = new URL(homepage).pathname.slice(1);
const app = { fullName: 'sample/Editor', name: '示例编辑器' };

async function options(t, overrides = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stararc-updates-'));
  const file = path.join(dir, 'updates.json');
  t.after(async () => {
    await fs.rm(file, { force: true });
    await fs.rmdir(dir);
  });
  return { file, version: '1.1.0', apps: [app], latestRelease: async () => null, detect: async () => [], ...overrides };
}

test('数字版本以数值比较，兼容中文、全角、Windows 修订号和本地预发行版', () => {
  for (const [local, latest, expected] of [
    ['1.9.10', 'v1.10.0', 'available'], ['v1.10', '1.9.99', 'ahead'],
    ['版本 Ｖ１．２．３', 'v1.2.3+win.64', 'current'], ['25.01', '25.02.0.0', 'available'],
    ['1.0.0.2', 'v1.0.0.1', 'ahead'], ['1.2.3.0', 'v1.2.3', 'current'],
    ['1.2.3-rc.3', 'v1.2.3', 'available'], ['1.0.0', 'v2.0.0-beta.2', 'unknown'],
    ['1.1.0', 'nightly-2027.03', 'unknown'], ['2026.04.01', 'v3.0.0', 'unknown'],
    ['preview', 'v3.0', 'unknown'], ['1.0.0', '2026-01-01', 'unknown'],
    ['build 42 rev 1.3', 'v2.0', 'unknown'], ['', 'v1.0', 'unknown']
  ]) assert.equal(compareVersions(local, latest), expected, local + ' → ' + latest);
});

test('卸载项名称严格匹配，支持本地化名称、架构和安装后缀，拒绝前后缀近似项目', () => {
  const cases = [
    [app, '示例编辑器 版本 1.2.3 (64 位)', '示例编辑器 插件'],
    [{ fullName: 'microsoft/PowerToys', name: 'PowerToys' }, 'Microsoft PowerToys (Preview) x64 (User)', 'PowerToys Run'],
    [{ fullName: 'ip7z/7zip', name: '7-Zip' }, '7-Zip 25.01 (x64)', '7-Zip Extra'],
    [{ fullName: 'notepad-plus-plus/notepad-plus-plus', name: 'Notepad++' }, 'Notepad++ (64-bit x64)', 'Notepad'],
    [{ fullName: 'flow-launcher/flow.launcher', name: 'Flow Launcher' }, 'Flow.Launcher', 'FlowxLauncher'],
    [{ fullName: 'vendor/test', name: 'X [.*] (v2)' }, 'X [.*] (v2)', 'X evil (v2)']
  ];
  for (const [product, valid, other] of cases) {
    const rule = new RegExp(registryRules([product])[0].pattern, 'i');
    assert.match(valid, rule);
    assert.doesNotMatch(other, rule);
    assert.doesNotMatch('Other ' + valid, rule);
  }
});

test('只保留商店中实际检测到的项目，重复项取高版本，下载记录不会新增已安装应用', async t => {
  const apps = [app, { fullName: 'sample/DownloadOnly', name: '仅下载', downloaded: true }];
  const installed = [
    { fullName: 'other/Private', version: '1.0' },
    { fullName: 'SAMPLE/editor', version: '2.1' },
    { fullName: 'sample/Editor', version: '1.9.0' },
    { fullName: self, version: '0.0.1' }
  ];
  const settings = await options(t, { apps, detect: async () => installed });
  const center = createUpdates(settings);
  assert.deepEqual(await center.list(), [
    { fullName: self, version: '1.1.0', source: 'self', status: 'unknown' },
    { fullName: app.fullName, version: '2.1', source: 'detected', status: 'unknown' }
  ]);
  assert.equal((await center.track(app.fullName, '1.8.0'))[1].source, 'manual');
  assert.equal((await center.untrack('sample/editor'))[1].source, 'detected');
  await center.check();
  assert.doesNotMatch(await fs.readFile(settings.file, 'utf8'), /Private|DownloadOnly/);
  installed.length = 0;
  assert.equal((await center.list()).length, 1);
});

test('任意便携仓库可记录、更新、持久化、移除，当前客户端与无效参数受保护', async t => {
  const settings = await options(t, {
    detect: async () => { throw new Error('registry denied'); },
    latestRelease: async () => ({ tag: 'v2.3.0' })
  });
  const center = createUpdates(settings);
  await assert.rejects(center.track('../bad', '1.0'));
  await assert.rejects(center.track(self, '2.0'));
  await assert.rejects(center.untrack(self));
  await assert.rejects(center.check('a/not-tracked'));
  await assert.rejects(center.check('bad'));
  for (const version of ['', '   ', '1.0\n2.0', 'x'.repeat(101), false]) {
    await assert.rejects(center.track('a/tool', version));
  }
  await center.track('a/tool', 'v2.0.0');
  const checked = await center.check('A/Tool');
  assert.equal(checked[0].status, 'unknown');
  assert.equal(checked[1].status, 'available');
  assert.ok(Number.isFinite(Date.parse(checked[1].checkedAt)));
  const restored = createUpdates(settings);
  assert.deepEqual(await restored.list(), checked);
  const revised = await restored.track('a/Tool', '2.3.0');
  assert.equal(revised.length, 2);
  assert.equal(revised[1].status, 'current');
  await restored.untrack('a/tool');
  assert.equal((await createUpdates(settings).list()).length, 1);
});

test('小批量并发检查复用同一请求，失败时保留上次版本并能单独重试，客户端升级后重新比较', async t => {
  let running = 0, max = 0, fail = false;
  const hits = new Map();
  const apps = Array.from({ length: 9 }, (_, i) => ({ fullName: 'a/tool-' + i, name: '工具 ' + i }));
  const settings = await options(t, {
    apps, detect: async () => apps.map(item => ({ ...item, version: '1.0' })),
    latestRelease: async name => {
      hits.set(name, (hits.get(name) || 0) + 1);
      max = Math.max(max, ++running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running--;
      if (fail && name === 'a/tool-0') throw new Error('offline');
      if (name === 'a/tool-1') return null;
      if (name === 'a/tool-2') return { tag: 'v3.0.0', prerelease: true };
      if (name === 'a/tool-3') return { tag: 'nightly' };
      if (name === 'a/tool-4') return { tag: 'v3.1.0', draft: true };
      return { tag: 'v1.2.0' };
    }
  });
  const center = createUpdates(settings);
  const [all] = await Promise.all([center.check(), center.check('a/tool-0')]);
  assert.equal(max, 3);
  assert.equal(hits.size, 10);
  assert.ok([...hits.values()].every(count => count === 1));
  assert.equal(all[0].status, 'available');
  assert.ok(all.slice(2, 6).every(row => row.status === 'unknown' && row.checkedAt));
  fail = true;
  const next = await center.check();
  assert.equal(next[1].status, 'error');
  assert.equal(next[1].latest, 'v1.2.0');
  assert.ok(next[1].error);
  assert.equal(next.at(-1).status, 'available');
  const restored = createUpdates({ ...settings, version: '1.2.0' });
  assert.equal((await restored.list())[0].status, 'current');
  assert.equal((await restored.list())[1].status, 'error');
  fail = false;
  assert.equal((await restored.check('a/tool-0'))[1].status, 'available');
  assert.equal(hits.get(self), 2);
  assert.equal(hits.get('a/tool-0'), 3);
});

test('损坏的快照和并行手工操作不覆盖其他记录', async t => {
  const settings = await options(t);
  await fs.writeFile(settings.file, '{oops');
  const center = createUpdates(settings);
  await Promise.all([center.track('a/tool', '1.2'), center.track('a/another', '2.0')]);
  const restored = await createUpdates(settings).list();
  assert.deepEqual(restored.map(item => item.fullName), [self, 'a/tool', 'a/another']);
});
