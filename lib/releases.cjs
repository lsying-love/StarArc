'use strict';

// Keep update checks and the download picker on the same stable release.
const { latestRelease, validRepo } = require('./github.cjs');
const headers = { 'User-Agent': 'StarArc-Desktop', Accept: 'text/html' };
const origin = 'https://github.com';

function parseAssets(html, fullName, encodedTag) {
  const prefix = '/' + fullName + '/releases/download/' + encodedTag + '/';
  const assets = [];
  for (const [, item] of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const link = item.match(/<a\b[^>]*\shref="(\/[^"]+)"/i)?.[1]?.replaceAll('&amp;', '&');
    if (!link || link.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) continue;
    if (/[?#\\\s]/.test(link)) continue;
    let name;
    try { name = decodeURIComponent(link.slice(prefix.length)); } catch { continue; }
    if (!name || /[\\/\x00-\x1f]/.test(name) || name === '.' || name === '..') continue;
    const url = new URL(link, origin);
    if (url.origin !== origin || url.pathname !== link) continue;
    const digest = item.match(/>(sha256:[0-9a-f]{64})</i)?.[1]?.toLowerCase();
    const approxSize = item.match(/>\s*(\d+(?:\.\d+)? (?:KB|MB|GB|Bytes))\s*</i)?.[1];
    // A display size like "1.2 MB" is rounded. Never treat it as an exact byte count.
    assets.push({ name, url: url.href, size: 0, approxSize, ...(digest ? { digest } : {}) });
  }
  return assets;
}

async function publicRelease(fullName) {
  if (!validRepo(fullName)) throw new Error('无效的仓库名称。');
  const root = '/' + fullName + '/releases/';
  const options = { redirect: 'manual', headers, signal: AbortSignal.timeout(13000) };
  const res = await fetch(origin + root + 'latest', options);
  await res.body?.cancel();
  const location = res.headers.get('location');
  if (res.status < 300 || res.status > 399 || !location) throw new Error('没有公开的版本标签。');
  const dest = new URL(location, origin);
  const prefix = root + 'tag/';
  if (dest.origin !== origin || dest.username || dest.password || dest.search || dest.hash ||
      dest.pathname.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) throw new Error('发布地址不匹配。');
  const path = dest.pathname.slice(prefix.length);
  const tag = decodeURIComponent(path);
  if (!tag || tag.length > 255 || /[\\\x00-\x1f]/.test(tag)) throw new Error('版本标签无效。');
  const files = await fetch(origin + root + 'expanded_assets/' + path, options);
  if (!files.ok || !files.headers.get('content-type')?.includes('text/html')) throw new Error('公开附件列表不可用。');
  const html = await files.text();
  if (!html.includes('/releases/download/') && !html.includes('/archive/refs/tags/')) throw new Error('无法识别附件列表。');
  const assets = parseAssets(html, fullName, path);
  if (!assets.length && html.includes('/releases/download/')) throw new Error('附件链接不匹配。');
  return { tag, name: tag, url: dest.href, publishedAt: '', assets };
}

function createReleases(remember, load = latestRelease, fallback = publicRelease) {
  const inflight = new Map();
  return async function getRelease(fullName) {
    if (!validRepo(fullName)) throw new Error('无效的 GitHub 仓库名称。');
    const key = fullName.toLowerCase();
    if (!inflight.has(key)) {
      const read = async () => {
        let result;
        try { result = await load(fullName); }
        catch (error) {
          try { result = await fallback(fullName); }
          catch { throw error; }
        }
        if (result) remember(fullName, result);
        return result;
      };
      inflight.set(key, read().finally(() => inflight.delete(key)));
    }
    return inflight.get(key);
  };
}

module.exports = { createReleases, publicRelease, parseAssets };
