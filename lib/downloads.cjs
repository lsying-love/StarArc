'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { latestRelease, validRepo, releaseLink, sha256Digest } = require('./github.cjs');
const { describePackage } = require('../ui/packages.mjs');

const assetHosts = new Set([
  'release-assets.githubusercontent.com', 'objects.githubusercontent.com',
  'github-releases.githubusercontent.com', 'github-production-release-asset-2e65be.s3.amazonaws.com'
]);
const redirects = new Set([301, 302, 303, 307, 308]);
const validTag = tag => typeof tag === 'string' && tag.length > 0 && tag.length <= 256 &&
  !/[\x00-\x20\\?#]|%(?:2e|2f|5c)/i.test(tag) && tag.split('/').every(part => part && part !== '.' && part !== '..');
const bytes = n => Number.isSafeInteger(n) && n >= 0;
class DownloadError extends Error {}
function check(ok, message) {
  if (!ok) throw new DownloadError(message);
}

// Metadata can be shared with a release picker. Stop waiting on cancellation
// without destroying another consumer's request or holding up app shutdown.
async function waitForRelease(pending, signal) {
  signal.throwIfAborted();
  let stop;
  const cancelled = new Promise((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  try { return await Promise.race([pending, cancelled]); }
  finally { signal.removeEventListener('abort', stop); }
}

// The renderer supplies a repository, tag and name only. Every URL comes from a
// main-process release, and redirects never carry credentials or leave this list.
function checkedAsset(fullName, tag, asset) {
  const url = releaseLink(asset.url, fullName, 'download/' + tag + '/' + asset.name);
  check(url && url === asset.url, '下载地址与 GitHub 发布信息不符。');
  const digest = sha256Digest(asset.digest);
  check(!asset.digest || digest, '发布文件的 SHA-256 格式无效。');
  check(bytes(asset.size) && (asset.size > 0 || digest), '发布文件缺少可核对的大小或摘要，请打开发布页。');
  return { url, digest, size: asset.size };
}

async function openAsset(asset, fetchImpl, signal) {
  let url = asset.url;
  for (let count = 0; count <= 5; count++) {
    const res = await fetchImpl(url, {
      redirect: 'manual', signal, credentials: 'omit',
      headers: { 'User-Agent': 'StarArc-Desktop', 'Accept-Encoding': 'identity' }
    });
    try {
      check(!res.redirected && (!res.url || res.url === url), '下载请求发生了未经检查的跳转。');
      if (redirects.has(res.status)) {
        const location = res.headers.get('location');
        check(location && URL.canParse(location, url), '下载跳转地址无效。');
        const target = new URL(location, url);
        check(target.protocol === 'https:' && !target.port && !target.username && !target.password &&
          !target.hash && assetHosts.has(target.hostname), '下载跳转目标不在 GitHub 允许列表中。');
        url = target.href;
        await res.body?.cancel();
        continue;
      }
      if (res.status === 403 || res.status === 429) {
        throw new DownloadError('GitHub 暂时限制了下载，请稍后重试。');
      }
      check(res.status === 200 && res.body, '下载失败（HTTP ' + res.status + '），请稍后重试。');
      check(!/^(?:text\/html|application\/json)/i.test(res.headers.get('content-type') || ''), 'GitHub 未返回发布文件。');
      const length = res.headers.get('content-length');
      const total = asset.size || Number(length);
      check(bytes(total) && total > 0 && (length === null || Number(length) === total),
        '下载文件大小缺失或与发布信息不符。');
      return { body: res.body, total };
    } catch (error) {
      await res.body?.cancel().catch(() => {});
      throw error;
    }
  }
  throw new DownloadError('GitHub 下载跳转次数过多。');
}

function numberedName(name, index) {
  if (!index) return name;
  const suffix = name.match(/(?:\.tar)?\.[^.]+$/i)[0];
  return name.slice(0, -suffix.length) + ' (' + index + ')' + suffix;
}

function ensureFolder(folder) {
  fs.mkdirSync(folder, { recursive: true });
  check(fs.lstatSync(folder).isDirectory(), '下载目录不可用，请检查文件夹或链接。');
}

async function publishFile(folder, partial, name, signal) {
  // Link a complete, verified file without replacing any prior download.
  if (process.platform === 'win32') {
    fs.writeFileSync(partial + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
  }
  for (let i = 0; i < 10000; i++) {
    const savedName = numberedName(name, i);
    const destination = path.join(folder, savedName);
    try {
      signal.throwIfAborted();
      try {
        fs.linkSync(partial, destination);
      } catch (error) {
        // Some Windows profiles prohibit hard links. COPYFILE_EXCL still
        // reserves the destination atomically and refuses existing files.
        if (!['EPERM', 'EACCES', 'ENOTSUP', 'ENOSYS'].includes(error.code)) throw error;
        await fs.promises.copyFile(partial, destination, fs.constants.COPYFILE_EXCL);
        if (signal.aborted) {
          fs.unlinkSync(destination);
          signal.throwIfAborted();
        }
      }
      return savedName;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  throw new DownloadError('同名文件过多，请整理下载目录。');
}

function restore(historyFile) {
  if (!historyFile) return [];
  try {
    const records = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    const tasks = [];
    for (const item of records.slice(0, 200)) {
      if (!item || !validRepo(item.fullName) || !validTag(item.tag) || !describePackage(item.name, process.arch, item.fullName) ||
          !/^[a-f0-9-]{36}$/.test(item.id) || !bytes(item.total) || !bytes(item.received) ||
          !Number.isFinite(Date.parse(item.createdAt))) continue;
      const { id, fullName, tag, name, status, received, total, createdAt } = item;
      const task = { id, fullName, tag, name, status, received, total, createdAt };
      if (status === 'completed') {
        const n = / \((\d{1,4})\)(?:\.tar)?\.[^.]+$/i.exec(item.savedName);
        if (!total || total !== received || (item.savedName !== name &&
            (!n || numberedName(name, Number(n[1])) !== item.savedName))) continue;
        task.savedName = item.savedName;
        task.verified = item.verified === true;
      } else if (status !== 'cancelled') {
        task.status = 'failed';
        task.error = status === 'failed' ? '上次下载失败，请重试。' : '上次下载中断，请重试。';
      }
      tasks.push(task);
    }
    return tasks;
  } catch { return []; }
}

function createDownloads({
  folder, historyFile, notify = () => {}, fetchImpl = globalThis.fetch,
  getRelease = latestRelease, releaseTTL = 10 * 60_000, timeoutMs = 90_000
}) {
  check(path.isAbsolute(folder), '未指定有效的下载目录。');
  const tasks = restore(historyFile);
  const active = new Map();
  const releases = new Map();
  let closing;

  function broadcast(task, persist = true) {
    if (persist && historyFile) {
      const temp = historyFile + '.' + randomUUID() + '.tmp';
      try {
        fs.mkdirSync(path.dirname(historyFile), { recursive: true });
        fs.writeFileSync(temp, JSON.stringify(tasks.slice(0, 200)), { flag: 'wx', mode: 0o600 });
        fs.renameSync(temp, historyFile);
      } catch {
        try { fs.unlinkSync(temp); } catch {}
        // A read-only profile must not damage an otherwise valid download.
      }
    }
    try { notify({ ...task }); } catch { /* Window may already be closing. */ }
  }

  function rememberRelease(fullName, release) {
    check(validRepo(fullName), '无效的 GitHub 仓库名称。');
    const key = fullName.toLowerCase();
    releases.delete(key);
    if (!release || !validTag(release.tag) || !Array.isArray(release.assets)) return;
    const assets = release.assets.filter(a => describePackage(a?.name, process.arch, fullName))
      .map(({ name, size, url, digest }) => ({ name, size, url, digest }));
    releases.set(key, { tag: release.tag, assets, expires: Date.now() + releaseTTL });
    if (releases.size > 100) releases.delete(releases.keys().next().value);
  }

  async function resolveAsset(task, signal) {
    const { fullName, tag, name } = task;
    const key = fullName.toLowerCase();
    let release = releases.get(key);
    if (!release || release.expires <= Date.now() || release.tag !== tag) {
      let fresh;
      try { fresh = await waitForRelease(getRelease(fullName, { signal }), signal); }
      catch (error) {
        throw new DownloadError(/^(?:GitHub |无法连接 GitHub|连接 GitHub)/.test(error.message)
          ? error.message : '获取 GitHub 发布信息失败，请重试。');
      }
      signal.throwIfAborted();
      rememberRelease(fullName, fresh);
      release = releases.get(key);
    }
    check(release?.tag === tag, '版本不存在或已更新，请重新打开项目详情。');
    const matches = release.assets.filter(a => a.name === name);
    check(matches.length === 1, '发布文件不存在或名称重复，请刷新发布信息。');
    return checkedAsset(fullName, tag, matches[0]);
  }

  async function transfer(task, controller) {
    const { signal } = controller;
    let timer, partial;
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    try {
      signal.throwIfAborted();
      resetTimer();
      const asset = await resolveAsset(task, signal);
      signal.throwIfAborted();
      ensureFolder(folder);
      const target = path.join(folder, '.stararc-' + task.id + '.part');
      const { body, total } = await openAsset(asset, fetchImpl, signal);
      signal.throwIfAborted();
      task.total = total;
      broadcast(task, false);
      const digest = asset.digest ? createHash('sha256') : null;
      const fd = fs.openSync(target, 'wx', 0o600);
      partial = target;
      let lastUpdate = 0;
      const progress = new Transform({
        transform(chunk, _, done) {
          resetTimer();
          if (task.received + chunk.length > total) return done(new DownloadError('下载文件超过预期大小。'));
          digest?.update(chunk);
          task.received += chunk.length;
          if (Date.now() - lastUpdate >= 150) {
            lastUpdate = Date.now();
            broadcast(task, false);
          }
          done(null, chunk);
        }
      });
      const input = body.getReader ? Readable.fromWeb(body) : body;
      await pipeline(input, progress, fs.createWriteStream(target, { fd }), { signal });
      clearTimeout(timer);
      signal.throwIfAborted();
      check(task.received === total, '下载文件不完整，大小校验失败。');
      check(!digest || 'sha256:' + digest.digest('hex') === asset.digest, 'SHA-256 校验失败，已拒绝保存文件。');
      task.savedName = await publishFile(folder, target, task.name, signal);
      task.status = 'completed';
      task.verified = Boolean(digest);
    } catch (error) {
      if (task.status === 'cancelled') return;
      task.status = 'failed';
      if (signal.aborted) task.error = '下载超时，请检查网络后重试。';
      else if (error instanceof DownloadError) task.error = error.message;
      else if (error.code === 'ENOSPC') task.error = '下载磁盘空间不足。';
      else if (error.syscall) task.error = '无法保存文件，请检查下载目录权限和文件系统。';
      else task.error = '下载失败，请检查网络后重试。';
      controller.abort();
    } finally {
      clearTimeout(timer);
      if (partial) {
        try { fs.unlinkSync(partial); } catch {}
      }
      active.delete(task.id);
      if (task.status !== 'cancelled') broadcast(task);
    }
  }

  function start(fullName, tag, name) {
    check(!closing, '应用正在退出。');
    check(validRepo(fullName) && validTag(tag) && describePackage(name, process.arch, fullName), '无效的仓库、版本或 Windows 文件名。');
    const duplicate = tasks.find(t => t.status === 'downloading' && t.fullName.toLowerCase() === fullName.toLowerCase()
      && t.tag === tag && t.name === name);
    if (duplicate) return { ...duplicate };
    const task = { id: randomUUID(), fullName, tag, name, status: 'downloading',
      received: 0, total: 0, createdAt: new Date().toISOString() };
    tasks.unshift(task);
    const controller = new AbortController();
    const done = Promise.resolve().then(() => transfer(task, controller));
    active.set(task.id, { task, controller, done });
    broadcast(task);
    return { ...task };
  }

  function cancel(id) {
    const job = active.get(id);
    if (!job || job.task.status !== 'downloading') return false;
    job.task.status = 'cancelled';
    job.controller.abort();
    broadcast(job.task);
    return true;
  }

  function reveal(id) {
    const task = tasks.find(t => t.id === id);
    check(task?.status === 'completed', '请先完成下载。');
    const file = path.join(folder, task.savedName);
    const missing = '下载文件已移动、删除或发生变化。';
    try {
      check(fs.lstatSync(folder).isDirectory() && path.basename(file) === task.savedName, missing);
      const stat = fs.lstatSync(file);
      check(stat.isFile() && stat.size === task.total, missing);
      return file;
    } catch { throw new DownloadError(missing); }
  }

  function shutdown() {
    if (!closing) {
      const jobs = [...active.values()];
      closing = Promise.allSettled(jobs.map(job => job.done));
      for (const { task } of jobs) cancel(task.id);
    }
    return closing;
  }

  return { start, cancel, reveal, list: () => tasks.map(t => ({ ...t })), rememberRelease, shutdown };
}

module.exports = { createDownloads };
