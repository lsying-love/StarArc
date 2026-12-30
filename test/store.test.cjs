'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const apps = require('../data/store.json');
const knownIcons = require('../data/app-icons.json');

test('应用目录包含五类项目，英文摘要和中文推荐语分开保存', () => {
  const categories = ['效率办公', '影音设计', '开发工具', '系统工具', '人工智能'];
  assert.ok(apps.length >= 22);
  assert.deepEqual(new Set(apps.map(app => app.category)), new Set(categories));
  assert.equal(new Set(apps.map(app => app.fullName.toLowerCase())).size, apps.length);
  for (const app of apps) {
    assert.match(app.fullName, /^[\w.-]+\/[\w.-]+$/);
    assert.ok(app.name.trim() && typeof app.language === 'string');
    assert.match(app.zh, /\p{Script=Han}/u);
    assert.match(app.description, /[a-z]{3}/i);
    assert.ok(app.topics.length && app.topics.every(tag => typeof tag === 'string' && tag.trim()));
    assert.ok(Number.isSafeInteger(app.stars) && app.stars > 0);
    assert.ok(Number.isSafeInteger(app.forks) && app.forks >= 0);
    assert.ok(Number.isFinite(Date.parse(app.fetchedAt)));
  }
});

test('许可证与 Windows 包的核验记录指向同一个 GitHub 仓库', () => {
  for (const app of apps) {
    const base = 'https://github.com/' + app.fullName;
    assert.ok(app.license.trim() && !['NOASSERTION', 'Unknown'].includes(app.license));
    assert.ok(app.licenseSource.startsWith(base + '/blob/'), app.fullName);
    assert.match(app.licenseSource, /\/blob\/[0-9a-f]{40}\/[^?#]+$/);
    assert.ok(app.releaseSource.startsWith(base + '/releases/tag/'), app.fullName);
    assert.match(app.windowsAsset, /^[\w.+-]+\.(?:exe|msi|msix|msixbundle|zip|7z)$/i);
    assert.doesNotMatch(app.windowsAsset, /(?:^|[-_.])(?:src|symbols|pdbs|linux|darwin|macos)(?:[-_.]|$)/i);
  }
});

test('图标从本地加载，有公开出处，复用现有应用图标', () => {
  for (const app of apps) {
    assert.match(app.icon, /^assets\/apps\/[\w-]+\.png$/);
    assert.equal(new URL(app.iconSource).protocol, 'https:');
    const existing = knownIcons[app.fullName.toLowerCase()];
    if (existing) {
      assert.equal(app.icon, 'assets/apps/' + existing.file);
      assert.equal(app.iconSource, existing.url);
    }
    const png = readFileSync(path.join(__dirname, '..', 'ui', app.icon));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', app.icon);
    assert.equal(png.readUInt32BE(16), png.readUInt32BE(20), app.icon);
    assert.ok(png.readUInt32BE(16) >= 48 && png.length <= 160 * 1024, app.icon);
  }
});

test('平替按场景说明理由和差异，区分社区构建版与微软发行版', () => {
  const pairs = apps.flatMap(app => app.alternatives);
  assert.ok(new Set(pairs.map(pair => pair.name)).size >= 14);
  for (const pair of pairs) {
    assert.ok(pair.name.trim());
    for (const field of ['scenario', 'reason', 'limit']) assert.match(pair[field], /\p{Script=Han}/u);
    assert.notEqual(pair.reason, pair.limit);
  }
  assert.equal(apps.some(app => app.fullName.toLowerCase() === 'microsoft/vscode'), false);
  const codium = apps.find(app => app.fullName.toLowerCase() === 'vscodium/vscodium');
  assert.equal(codium.license, 'MIT');
  assert.ok(codium.alternatives.some(pair => pair.name === 'Visual Studio Code' && /Open VSX/.test(pair.limit)));
});
