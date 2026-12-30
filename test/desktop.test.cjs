'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLibrary, localize } = require('../lib/library.cjs');
const { canOpen } = require('../lib/links.cjs');
const { profileLogin, profileUrl, dashboard } = require('../ui/profile.mjs');
const { filterItems, mergeProjects, groupIds, categories, isWindows } = require('../ui/catalog.mjs');

const empty = path.join(__dirname, '../.tmp');
const { boards, picks } = createLibrary(empty).snapshot();

test('GitHub 主页只接受有效用户名或 github.com 个人主页，账号留空则跳转到工作台', () => {
  assert.equal(profileUrl(''), dashboard);
  assert.equal(canOpen(dashboard), true);
  for (const input of [' Test-User ', '@Test-User', 'https://github.com/Test-User/',
    'github.com/Test-User?tab=repositories']) {
    assert.equal(profileLogin(input), 'Test-User');
    assert.equal(profileUrl(input), 'https://github.com/Test-User');
    assert.ok(canOpen(profileUrl(input)));
  }
  for (const input of ['a--b', '-x', 'a-', 'a'.repeat(40), 'https://github.com/a/project',
    'https://evil.example/a', 'https://github.com@evil.example/user', 'https://github.com/logout',
    'https://github.com/settings', 'https://github.com/a#fragment', 'javascript:alert(1)']) {
    assert.equal(profileLogin(input), '', input);
  }
  assert.equal(canOpen('https://github.com/logout'), false);
  assert.equal(canOpen('https://github.com/John?return_to=elsewhere'), false);
});

test('多来源去重后可以搜索两份中文简介中的词，大小写与技术栈筛选可组合', () => {
  const items = Array.from(mergeProjects(boards, picks).values());
  const results = filterItems(items, { q: '窗口管理  MicROSOFT', language: 'C', group:'work' });
  assert.deepEqual(results.map(i => i.fullName), ['microsoft/PowerToys']);
  assert.ok(items.length >= 200);
  for (const item of items) assert.ok(groupIds(item).every(id=>categories.some(c=>c[0]===id)));
  assert.deepEqual(filterItems(items, { q: '1234567没有匹配的数据' }), []);
  const sorted = filterItems(items, { sort: 'stars' });
  assert.ok(sorted.every((item, i) => !i || item.stars <= sorted[i-1].stars));
});

test('只在项目和原文均匹配时套用离线译文，不覆盖来源已有的中文', () => {
  const [fullName, {original, zh}] = Object.entries(require('../data/zh.json'))[0];
  const item = { fullName:fullName.toUpperCase(), description:original, zh:'' };
  assert.equal(localize(item).zh, zh);
  assert.equal(localize({ ...item, description: original + ' updated' }).zh, '');
  assert.equal(localize({ ...item, zh: '来源' }).zh, '来源');
});

test('仅接受项目链接、发布页面、发布包和已知榜单来源', () => {
  for (const source of boards.flatMap(b=>b.sourceUrls)) assert.equal(canOpen(source), true, source);
  for (const url of ['https://github.com/komi-store/komi-store', 'https://github.com/a/b/releases',
    'https://github.com/a/b/releases/download/v1.0/App%20Setup.exe', 'https://github.com/a/b/releases/tag/v1']) {
    assert.ok(canOpen(url));
  }
  for (const url of ['file:///C:/test','http://github.com/a/b','https://github.com.other.org/a/b',
    'https://user@example.com/a/b','https://github.com/a/b/issues','https://github.com/a/b#hash',
    'https://github.com/a/b?abc','https://gitcn.org/login','javascript:alert(1)',null]) {
    assert.equal(canOpen(url), false, url);
  }
  assert.ok(isWindows('App-win-x64.zip'));
  assert.ok(isWindows('App.msixbundle'));
  assert.ok(!isWindows('App-darwin-x64.zip'));
});

test('相同请求复用；刷新失败、缓存损坏、非法榜单不破坏可用快照', async () => {
  fs.mkdirSync(empty, {recursive:true});
  const folder = fs.mkdtempSync(path.join(empty, 'cache-test-'));
  let hits = 0;
  const fresh = { ...boards[0], fetchedAt: new Date(Date.parse(boards[0].fetchedAt)+60000).toISOString() };
  const library = createLibrary(folder, async () => { hits++; return {...fresh}; });
  assert.throws(()=>library.refresh('../bad'), /未知榜单/);
  await Promise.all([library.refresh(fresh.id), library.refresh(fresh.id)]);
  assert.equal(hits, 1);
  const offline = createLibrary(folder, async () => { throw new Error('offline'); });
  await assert.rejects(offline.refresh(fresh.id), /offline/);
  assert.equal(offline.snapshot().boards[0].origin, 'cache');
  assert.equal(offline.snapshot().boards[0].fetchedAt, fresh.fetchedAt);
  fs.writeFileSync(path.join(folder, fresh.id + '.json'), '{');
  assert.equal(createLibrary(folder).snapshot().boards[0].origin, 'bundle');
});
