'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boards, fetchBoard } = require('../lib/rankings.cjs');

function chunks(data) {
  const text = '1:' + JSON.stringify(data) + '\n';
  return [text.slice(0, 50), text.slice(50)]
    .map(chunk => '<script>self.__next_f.push(' + JSON.stringify([1, chunk]) + ')</script>').join('');
}

const project = {
  fullName: 'example/Project', description: 'Tools & utilities', starCount: 5000, forkCount: 33,
  remark: '工具合集', lang: 'Rust', tags: [{ name: 'cli' }], category: { screenName: '工具' }
};
const cn = chunks([
  { trends: { dateRange: 'daily', projects: [{ ...project, fullName: 'other/Repo' }, project] } },
  { historyLink: '/trending', trends: { dateRange: 'daily', projects: [{ ...project, fullName: 'world/Repo' }] } }
]);
const gh = '<article class="Box-row"><h2><a href="/example/project">example / project</a></h2>' +
  '<p>Tools &amp; &#x1f9f0; &#39;cli&#39;</p><span itemprop="programmingLanguage">C++</span>' +
  '<a href="/example/project/stargazers"><svg></svg>5,001</a>' +
  '<a href="/example/project/forks">34</a><span>1,234 stars today</span></article>';

test('中文社区的顺序、分类和中文简介优先，按仓库名匹配新增星数', async t => {
  t.mock.method(globalThis, 'fetch', async url => new Response(url.startsWith('https://gitcn.org/') ? cn : gh));
  const board = await fetchBoard('daily');
  assert.deepEqual(board.items.map(x => x.fullName), ['other/Repo', 'example/Project']);
  assert.equal(board.items[0].gain, undefined);
  assert.equal(board.items[1].gain, 1234);
  assert.equal(board.items[1].category, '工具');
  assert.equal(board.items[1].stars, 5000);
  assert.equal(board.items[1].zh, '工具合集');
  assert.deepEqual(board.items[1].topics, ['cli']);
  assert.equal(board.sourceUrls.length, 2);
});

test('中文社区不可用时只标注实际的 GitHub 中文趋势来源，解码 HTML 实体和千分位', async t => {
  t.mock.method(globalThis, 'fetch', async url => url.startsWith('https://gitcn.org/')
    ? new Response('', { status: 500 }) : new Response(gh));
  const { items, url, sourceUrls } = await fetchBoard('daily');
  assert.match(url, /^https:\/\/github\.com\/trending\?spoken_language_code=zh&since=daily$/);
  assert.deepEqual(sourceUrls, [url]);
  assert.deepEqual(items, [{
    fullName: 'example/project', description: "Tools & 🧰 'cli'", language: 'C++', zh: '',
    stars: 5001, forks: 34, gain: 1234, topics: []
  }]);
});

test('GitHub 页面变化时仍能保留中文社区的今日项目，其他周期不返回空数据', async t => {
  t.mock.method(globalThis, 'fetch', async url => new Response(url.includes('gitcn.org') ? cn : '<html></html>'));
  const board = await fetchBoard('daily');
  assert.equal(board.source, 'GitHub 中文社区');
  assert.equal(board.items.length, 2);
  assert.equal(board.items[0].gain, undefined);
  await assert.rejects(fetchBoard('weekly'), /未返回中文趋势榜/);
  await assert.rejects(fetchBoard('../unknown'), /未知榜单/);
});

test('总榜按 GitHub 双页顺序合并中文社区资料，缺失第二页时拒绝更新', async t => {
  let incomplete = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://gitcn.org/top') {
      return new Response(chunks({
        queryRef: { fetchKey: 'topRepos', data: { projects: { edges: [{ node: project }] } } }
      }));
    }
    const params = new URL(url).searchParams;
    assert.equal(params.get('sort'), 'stars');
    assert.equal(params.get('order'), 'desc');
    const start = params.get('page') === '1' ? 0 : 100;
    const items = Array.from({ length: 100 }, (_, i) => ({
      full_name: start + i ? 'owner/project' + (start + i) : project.fullName,
      stargazers_count: 100000 - start - i
    }));
    return Response.json({ items: incomplete && start ? [] : items });
  });
  const board = await fetchBoard('top');
  assert.equal(board.items.length, 200);
  assert.equal(board.items[0].zh, project.remark);
  assert.equal(board.items[0].stars, 100000);
  assert.equal(board.items[199].stars, 99801);
  incomplete = true;
  await assert.rejects(fetchBoard('top'), /缺少项目/);
});

test('随包快照有可追溯的来源、合理计数和无重复的仓库', () => {
  for (const { id } of boards) {
    const data = require('../data/boards/' + id + '.json');
    assert.equal(data.id, id);
    assert.ok(Number.isFinite(Date.parse(data.fetchedAt)));
    assert.ok(data.sourceUrls.includes(data.url));
    assert.ok(data.items.length > 0);
    assert.equal(data.items.length, new Set(data.items.map(x => x.fullName.toLowerCase())).size);
    if (id === 'top') assert.equal(data.items.length, 200);
    for (const item of data.items) {
      assert.match(item.fullName, /^[\w-]+\/[\w.-]+$/);
      assert.ok(Number.isSafeInteger(item.stars) && item.stars >= 0);
      assert.ok(item.gain === undefined || Number.isSafeInteger(item.gain));
      assert.ok(Array.isArray(item.topics));
      assert.equal(typeof item.description, 'string');
    }
  }
});
