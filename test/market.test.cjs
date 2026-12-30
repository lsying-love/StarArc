'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const apps = require('../data/store.json');
const { parseAssets, publicRelease, createReleases } = require('../lib/releases.cjs');
const { describePackage, recommendAsset } = require('../ui/packages.mjs');
const { storeApps, alternativesFor } = require('../ui/market.mjs');

test('26 款商店应用的已核验 Windows 文件均可供选择，专用 ZIP 例外只适用于原仓库', () => {
  for (const app of apps) assert.ok(describePackage(app.windowsAsset, 'x64', app.fullName), app.name);
  const special = 'LibreHardwareMonitor.zip';
  assert.equal(describePackage(special, 'x64', 'some/repo'), null);
  assert.equal(describePackage(special, 'x64', 'LibreHardwareMonitor/LibreHardwareMonitor').arch, 'unknown');
  assert.equal(recommendAsset([{ name:special }]), null);
});

test('平替可以按原软件、用途和新应用筛选，原目录不被篡改', () => {
  const all = storeApps(apps, []);
  assert.equal(alternativesFor(all, 'Teamviewer')[0].choices[0].app.name, 'RustDesk');
  assert.equal(alternativesFor(all, 'windows AIRDrop', '影音设计').length, 0);
  assert.equal(alternativesFor(all, 'LocalSend 局域网')[0].name, 'AirDrop');
  assert.equal(alternativesFor(all, 'WinRAR')[0].choices[0].app.name, '7-Zip');
  assert.equal(alternativesFor(all, 'Excel')[0].name, 'Microsoft Office');
  assert.equal(alternativesFor(all, '隔空投送')[0].name, 'AirDrop');
  assert.ok(alternativesFor(all, '', '开发工具').length > 0);
});

const digest = 'sha256:' + 'a'.repeat(64);
const tag = 'v1.0%2B1';
const path = '/demo/app/releases/download/' + tag + '/Demo%20win-x64.zip';
const html = '<ul><li><a href="' + path + '">App</a><span>' + digest + '</span><span>123 MB</span></li></ul>';

test('发布页备用清单按文件核对来源、标签和文件名，网页显示的近似大小不作字节数', () => {
  const junk = ['/other/app/', '/demo/other/', '/demo/app/releases/download/old/', 'https://other.test/'].map(v =>
    html.replace('/demo/app/releases/download/' + tag + '/', v));
  const results = parseAssets([html, ...junk, html.replace('Demo', '..%2Ftest'), html.replace('.zip', '.zip?x')].join(''), 'demo/app', tag);
  assert.deepEqual(results, [{ name:'Demo win-x64.zip', url:'https://github.com' + path, digest, size:0, approxSize:'123 MB' }]);
});

test('并发的发布查询复用一次请求，主进程只记住成功的版本，失败时保留原服务提示', async t => {
  const calls = [], saved = [];
  const fake = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    if (url.endsWith('/latest')) return Response.redirect('https://github.com/demo/app/releases/tag/' + tag);
    return new Response(html, { headers: { 'Content-Type':'text/html; charset=utf-8' } });
  });
  const resolve = createReleases((...args) => saved.push(args), async () => { throw Error('API 暂不可用'); });
  const [a,b] = await Promise.all([resolve('demo/app'), resolve('demo/app')]);
  assert.equal(a,b);
  assert.equal(a.tag,'v1.0+1');
  assert.equal(saved.length, 1);
  assert.equal(calls.length,2);
  fake.mock.mockImplementation(async () => Response.redirect('https://example.org/demo/app/releases/tag/x'));
  await assert.rejects(resolve('demo/app'),/API 暂不可用/);
  await assert.rejects(publicRelease('demo/app'),/地址不匹配/);
  await assert.rejects(resolve('../malformed'),/无效/);
  assert.equal(saved.length,1);
});
