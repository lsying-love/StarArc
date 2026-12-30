'use strict';

const { describePackage } = require('../ui/packages.mjs');

const PAGE_SIZE = 30;
const MAX_RESULTS = 1000;
const repoName = /^[a-z\d][a-z\d_-]{0,99}\/(?!\.{1,2}$)[a-z\d._-]{1,100}$/i;
const validRepo = value => typeof value === 'string' && repoName.test(value);
const text = value => typeof value === 'string' ? value : '';
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

function apiError(response) {
  const { status, headers } = response;
  if (status === 429 || status === 403) {
    const reset = headers.get('x-ratelimit-remaining') === '0'
      ? Number(headers.get('x-ratelimit-reset')) - Date.now() / 1000 : 0;
    const seconds = Math.ceil(Number(headers.get('retry-after')) || reset);
    const when = seconds > 0 && Number.isFinite(seconds) ? `${seconds} 秒后` : '稍后';
    return new Error(`GitHub 暂时限制了请求，请${when}重试。`);
  }
  if (status === 422) return new Error('GitHub 无法处理搜索条件，请检查关键词或缩小范围。');
  return new Error(`GitHub 请求失败（HTTP ${status}），请稍后重试。`);
}

async function request(path, allowMissing = false, signal) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('GitHub API 路径无效。');
  let response;
  try {
    response = await fetch(`https://api.github.com${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'StarArc-Desktop',
        'X-GitHub-Api-Version': '2026-03-10'
      },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000)
    });
    if (response.ok) return await response.json();
  } catch (error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      throw new Error('连接 GitHub 超时，请稍后重试。');
    }
    if (error instanceof SyntaxError) throw new Error('GitHub 返回的数据格式异常。');
    throw new Error('无法连接 GitHub，请检查网络后重试。');
  }
  if (allowMissing && response.status === 404) return null;
  throw apiError(response);
}

function mapRepo(item) {
  if (!validRepo(item?.full_name)) return null;
  return {
    fullName: item.full_name,
    ...(Number.isSafeInteger(item.owner?.id) ? { ownerId: item.owner.id } : {}),
    description: text(item.description),
    zh: '',
    language: text(item.language),
    stars: count(item.stargazers_count),
    forks: count(item.forks_count),
    topics: Array.isArray(item.topics) ? item.topics.filter(topic => text(topic)) : [],
    updatedAt: text(item.updated_at)
  };
}

async function searchRepos(query, page = 1) {
  query = text(query).trim();
  if (!query) throw new Error('请输入搜索关键词。');
  if (!Number.isSafeInteger(page) || page < 1 || page > Math.ceil(MAX_RESULTS / PAGE_SIZE)) {
    throw new Error('搜索页码无效，GitHub 仅提供前 1000 条结果。');
  }
  const params = new URLSearchParams({ q: query, per_page: PAGE_SIZE, page });
  const data = await request(`/search/repositories?${params}`);
  if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total_count)) {
    throw new Error('GitHub 搜索结果格式异常。');
  }
  return {
    total: count(data.total_count),
    items: data.items.slice(0, Math.min(PAGE_SIZE, MAX_RESULTS - (page - 1) * PAGE_SIZE))
      .map(mapRepo).filter(Boolean)
  };
}

// 只保留当前仓库、当前版本的 GitHub 发布链接，保留 GitHub 对标签和文件名的编码。
function releaseLink(raw, fullName, suffix) {
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) return '';
    const root = `/${fullName}/releases/`;
    if (url.pathname.slice(0, root.length).toLowerCase() !== root.toLowerCase()) return '';
    if (decodeURIComponent(url.pathname.slice(root.length)) !== suffix) return '';
    return url.href;
  } catch {
    return '';
  }
}

function assetPriority({ name }) {
  const pkg = describePackage(name, process.arch);
  if (!pkg) return 0;
  const rank = pkg.arch === process.arch ? 8 : pkg.compatible ? 6 : pkg.arch === 'unknown' ? 4 : 2;
  return rank + Number(pkg.kind === 'installer');
}

function sha256Digest(value) {
  return /^sha256:[0-9a-f]{64}$/i.test(text(value)) ? value.toLowerCase() : '';
}

async function latestRelease(fullName, { signal } = {}) {
  if (!validRepo(fullName)) throw new Error('无效的 GitHub 仓库名称。');
  const data = await request(`/repos/${fullName}/releases/latest`, true, signal);
  if (data === null) return null;
  const tag = text(data?.tag_name);
  if (!tag || !Array.isArray(data.assets)) throw new Error('GitHub 发布信息格式异常。');
  const url = releaseLink(data.html_url, fullName, `tag/${tag}`) || `https://github.com/${fullName}/releases/latest`;
  const assets = [];
  for (const asset of data.assets) {
    const name = text(asset?.name);
    if (!name || /[\\/\x00-\x1f]/.test(name) || (asset.state && asset.state !== 'uploaded')) continue;
    const link = releaseLink(asset.browser_download_url, fullName, `download/${tag}/${name}`);
    const digest = sha256Digest(asset.digest);
    if (link) assets.push({ name, url: link, size: count(asset.size), ...(digest ? { digest } : {}) });
  }
  assets.sort((a, b) => assetPriority(b) - assetPriority(a));
  return { tag, name: text(data.name) || tag, url, publishedAt: text(data.published_at), assets };
}

module.exports = { searchRepos, latestRelease, request, validRepo, mapRepo, releaseLink, sha256Digest };
