'use strict';

const { request, mapRepo, validRepo } = require('./github.cjs');

const community = 'https://gitcn.org/';
const trending = period => 'https://github.com/trending?spoken_language_code=zh&since=' + period;
const starQuery = 'q=stars:%3E10000&sort=stars&order=desc';
const starPage = 'https://github.com/search?type=repositories&' + starQuery;
const boards = [
  { id: 'daily', label: '今日', url: community },
  { id: 'weekly', label: '本周', url: trending('weekly') },
  { id: 'monthly', label: '本月', url: trending('monthly') },
  { id: 'top', label: '总榜', url: community + 'top' }
];

const key = item => item.fullName.toLowerCase();
const clean = value => typeof value === 'string' && !/^\$[0-9a-f]+$/i.test(value) ? value.trim() : '';

async function readPage(url) {
  const site = new URL(url).hostname;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(12000),
      credentials: 'omit',
      redirect: 'error',
      headers: { 'User-Agent': 'StarArc-Desktop', Accept: 'text/html' }
    });
    if (!response.ok) throw new Error(site + ' 返回 HTTP ' + response.status);
    return await response.text();
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') throw new Error(site + ' 连接超时');
    if (error instanceof TypeError) throw new Error('无法连接 ' + site);
    throw error;
  }
}

// The public page embeds its initial results in Next.js data chunks. Concatenate
// text chunks before parsing records because a project may span multiple chunks.
// Never evaluate page scripts or follow URLs supplied by repository metadata.
function communityProjects(html, id) {
  const chunks = [];
  for (const match of html.matchAll(/self\.__next_f\.push\((\[1,.*?\])\);?\s*<\/script>/gs)) {
    try {
      const [, content] = JSON.parse(match[1]);
      if (typeof content === 'string') chunks.push(content);
    } catch { /* Ignore unrelated script blocks. */ }
  }
  for (const row of chunks.join('').split('\n')) {
    if (!row.includes('"fullName"')) continue;
    let root;
    try { root = JSON.parse(row.slice(row.indexOf(':') + 1)); }
    catch { continue; }
    const stack = [root];
    while (stack.length) {
      const obj = stack.pop();
      if (!obj || typeof obj !== 'object') continue;
      if (id === 'top' && obj.queryRef?.fetchKey === 'topRepos') {
        const edges = obj.queryRef.data?.projects?.edges;
        if (Array.isArray(edges)) return edges.map(edge => edge?.node);
      }
      // The second trend group links to worldwide rankings.
      if (id === 'daily' && obj.trends?.dateRange === 'daily' && !obj.historyLink
          && Array.isArray(obj.trends.projects)) return obj.trends.projects;
      for (const child of Object.values(obj).reverse()) stack.push(child);
    }
  }
  throw new Error('GitHub 中文社区页面未包含预期的榜单数据');
}

async function fromCommunity(board) {
  const rows = communityProjects(await readPage(board.url), board.id);
  const items = rows.map(row => {
    if (!validRepo(row?.fullName) || !Number.isSafeInteger(row.starCount) || row.starCount < 0) {
      throw new Error('GitHub 中文社区项目数据格式异常');
    }
    const description = clean(row.description);
    return {
      fullName: row.fullName,
      description,
      zh: clean(row.remark) || clean(row.summary),
      language: clean(row.lang),
      stars: row.starCount,
      forks: Number.isSafeInteger(row.forkCount) ? row.forkCount : undefined,
      topics: Array.isArray(row.tags) ? row.tags.map(tag => clean(tag?.name)).filter(Boolean) : [],
      category: clean(row.category?.screenName),
      updatedAt: clean(row.updateAt)
    };
  });
  if (!items.length) throw new Error('GitHub 中文社区榜单为空');
  return items;
}

function plainText(html = '') {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return html.replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-fA-F]+);/g, (s, entity) => {
      if (entity[0] !== '#') return named[entity];
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : s;
    })
    .replace(/\s+/g, ' ').trim();
}

const number = s => s ? Number(s.replaceAll(',', '')) : undefined;

async function fromTrending(period) {
  const html = await readPage(trending(period));
  const items = [];
  for (const [, row] of html.matchAll(/<article\b[^>]*class="[^"]*\bBox-row\b[^"]*"[^>]*>(.*?)<\/article>/gs)) {
    const fullName = row.match(/<h2\b[^>]*>[\s\S]*?href="\/([^"]+)"/)?.[1];
    const stars = number(plainText(row.match(/\/stargazers"[^>]*>(.*?)<\/a>/s)?.[1]).match(/[\d,]+/)?.[0]);
    if (!validRepo(fullName) || !Number.isSafeInteger(stars)) throw new Error('GitHub 趋势项目格式异常');
    items.push({
      fullName,
      description: plainText(row.match(/<p\b[^>]*>(.*?)<\/p>/s)?.[1]),
      zh: '',
      language: plainText(row.match(/itemprop="programmingLanguage"[^>]*>(.*?)<\/span>/s)?.[1]),
      stars,
      forks: number(plainText(row.match(/\/forks"[^>]*>(.*?)<\/a>/s)?.[1]).match(/[\d,]+/)?.[0]),
      gain: number(row.match(/([\d,]+)\s+stars?\s+(?:today|this week|this month)\b/)?.[1]),
      topics: []
    });
  }
  if (!items.length) throw new Error('GitHub 未返回中文趋势榜，请稍后重试');
  return items;
}

// gitcn.org/top renders just the first page. Fetch the complete ranking from
// GitHub and use the community's Chinese text only for matching repositories.
async function byStars() {
  const items = new Map();
  for (let page = 1; page <= 2; page++) {
    const result = await request('/search/repositories?' + starQuery + '&per_page=100&page=' + page);
    if (result?.incomplete_results || !Array.isArray(result?.items)) throw new Error('GitHub 星标总榜不完整');
    for (const raw of result.items) {
      const item = mapRepo(raw);
      if (item) items.set(key(item), item);
    }
  }
  if (items.size !== 200) throw new Error('GitHub 星标总榜缺少项目，请稍后刷新');
  return Array.from(items.values());
}

async function fetchBoard(id) {
  const board = boards.find(entry => entry.id === id);
  if (!board) throw new Error('未知榜单');
  let source = 'GitHub Trending';
  let url = board.url;
  let sourceUrls = [url];
  let items;
  if (id === 'daily') {
    const [cn, gh] = await Promise.allSettled([fromCommunity(board), fromTrending(id)]);
    if (cn.status === 'fulfilled') {
      items = cn.value;
      source = 'GitHub 中文社区';
      if (gh.status === 'fulfilled') {
        const changes = new Map(gh.value.map(item => [key(item), item.gain]));
        for (const item of items) item.gain = changes.get(key(item));
        source += ' · GitHub Trending';
        sourceUrls.push(trending(id));
      }
    } else if (gh.status === 'fulfilled') {
      items = gh.value;
      url = trending(id);
      sourceUrls = [url];
    } else {
      throw new Error(cn.reason.message + '，' + gh.reason.message);
    }
  } else if (id === 'top') {
    const [ranked, metadata] = await Promise.all([byStars(), fromCommunity(board).catch(() => [])]);
    items = ranked;
    if (metadata.length) {
      const cn = new Map(metadata.map(item => [key(item), item]));
      for (const item of items) {
        const details = cn.get(key(item));
        if (!details) continue;
        item.zh = details.zh;
        item.category = details.category;
      }
      source = 'GitHub 中文社区 · GitHub';
      sourceUrls.push(starPage);
    } else {
      source = 'GitHub';
      url = starPage;
      sourceUrls = [url];
    }
  } else {
    items = await fromTrending(id);
  }
  return { id, fetchedAt: new Date().toISOString(), source, url, sourceUrls, items };
}

module.exports = { boards, fetchBoard };
