'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { searchRepos, latestRelease, request } = require('../lib/github.cjs');

test('搜索保留中文、特殊字符及限定词，规范化仓库字段', async t => {
  const query = '笔记 C++ A&B stars:>100';
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://api.github.com/search/repositories');
    assert.deepEqual(Object.fromEntries(url.searchParams), { q: query, per_page: '30', page: '2' });
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({
      total_count: 63,
      items: [
        { full_name: 'some-org/.github', description: null, stargazers_count: 93, forks_count: 5,
          topics: ['desktop', null], updated_at: '2026-06-28T00:00:00Z' },
        { full_name: '../unexpected' }
      ]
    });
  });
  assert.deepEqual(await searchRepos(` ${query} `, 2), {
    total: 63, items: [{
      fullName: 'some-org/.github', description: '', zh: '', language: '', stars: 93,
      forks: 5, topics: ['desktop'], updatedAt: '2026-06-28T00:00:00Z'
    }]
  });
});

test('保留总命中数，第 34 页最多返回 10 条', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    total_count: 1024, items: Array.from({ length: 30 }, (_, i) => ({ full_name: `demo/repo-${i}` }))
  }));
  const result = await searchRepos('demo', 34);
  assert.equal(result.total, 1024);
  assert.equal(result.items.length, 10);
});

test('无效查询、页码、仓库名在联网前拒绝', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => {});
  await assert.rejects(request('@example.org/demo'), /路径无效/);
  await assert.rejects(searchRepos('   '), /关键词/);
  for (const page of [0, 35, 1.5, '2']) await assert.rejects(searchRepos('demo', page), /页码/);
  for (const name of ['a/b/c', 'a/..', 'a/%2e', 'a/b?c', 'a/b#tag', 'a\\b', undefined]) {
    await assert.rejects(latestRelease(name), /仓库名称/);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test('发布包按 Windows 和本机架构排序，忽略不匹配的链接及未完成的上传', async t => {
  const base = 'https://github.com/Demo/App/releases/download/v1%2B1/';
  const file = (name, prefix = base) => ({ name, size: 99, browser_download_url: prefix + encodeURIComponent(name) });
  const native = `demo-windows-${process.arch}.exe`;
  const other = process.arch === 'arm64' ? 'demo-x64.exe' : 'demo-arm64.exe';
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    tag_name: 'v1+1', name: null, html_url: 'https://example.org/wrong',
    assets: [
      file('demo-darwin.zip'), file(other), file('demo win.zip'), file('demo-win.zip'), file(native),
      file('not-here.exe', base.replace('github.com', 'github.com.invalid')),
      file('wrong-owner.exe', base.replace('Demo', 'Other')),
      file('credentials.exe', base.replace('github.com', 'user@github.com')),
      file('insecure.exe', base.replace('https:', 'http:')),
      file('wrong-tag.exe', base.replace('v1', 'v2')),
      file('different.exe', base + 'another-'), { ...file('temp.exe'), state: 'starter' }
    ]
  }));
  const release = await latestRelease('demo/app');
  assert.equal(release.name, 'v1+1');
  assert.equal(release.url, 'https://github.com/demo/app/releases/latest');
  assert.deepEqual(release.assets.map(asset => asset.name),
    [native, 'demo win.zip', 'demo-win.zip', other, 'demo-darwin.zip']);
  assert.equal(release.assets[0].url, base + native);
  assert.equal(release.assets[1].url, base + 'demo%20win.zip');
  assert.equal(release.assets[0].size, 99);
});

test('只有查询发布时的 404 视为暂无版本', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  assert.equal(await latestRelease('demo/app'), null);
  await assert.rejects(searchRepos('demo'), /404/);
});

test('区分限流、搜索语法错误、服务异常、无效响应、断网与超时', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => {});
  for (const [status, message] of [[403, /45 秒/], [429, /45 秒/], [422, /关键词/], [503, /503/]]) {
    mock.mock.mockImplementationOnce(async () => new Response(null, { status, headers: { 'Retry-After': '45' } }));
    await assert.rejects(searchRepos('demo'), message);
  }
  mock.mock.mockImplementationOnce(async () => new Response('invalid JSON'));
  await assert.rejects(searchRepos('demo'), /格式异常/);
  mock.mock.mockImplementationOnce(async () => Response.json({}));
  await assert.rejects(latestRelease('demo/app'), /格式异常/);
  mock.mock.mockImplementationOnce(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(searchRepos('demo'), /网络/);
  mock.mock.mockImplementationOnce(async () => { throw new DOMException('', 'TimeoutError'); });
  await assert.rejects(searchRepos('demo'), /超时/);
});
