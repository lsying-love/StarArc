'use strict';

// MyMemory accepts up to 500 UTF-8 bytes per query. Keep complete words and
// Unicode code points together when splitting a longer repository description.
function segments(text) {
  const chunks = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    while (Buffer.byteLength(line) > 500) {
      let bytes = 0, end = 0, space = 0;
      for (const ch of line) {
        bytes += Buffer.byteLength(ch);
        if (bytes > 500) break;
        end += ch.length;
        if (/\s/u.test(ch)) space = end;
      }
      const cut = space || end;
      chunks.push(line.slice(0, cut).trimEnd());
      line = line.slice(cut).trimStart();
    }
    if (line) chunks.push(line);
  }
  return chunks;
}

async function request(part, signal) {
  const url = new URL('https://api.mymemory.translated.net/get');
  url.searchParams.set('q', part);
  url.searchParams.set('langpair', 'autodetect|zh-CN');
  const limit = 'MyMemory 翻译额度已用完，请稍后再试。';
  let data;
  try {
    const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' });
    if (response.status === 429) throw new Error(limit);
    if (!response.ok) throw new Error('翻译服务暂不可用，请稍后重试。');
    data = await response.json();
  } catch (error) {
    if (signal.aborted || error.name === 'TimeoutError') throw new Error('翻译超时，请稍后重试。');
    if (error instanceof TypeError) throw new Error('无法连接翻译服务，请检查网络。');
    if (error instanceof SyntaxError) throw new Error('翻译服务返回了无效数据，请稍后重试。');
    throw error;
  }
  const translated = data?.responseData?.translatedText;
  if (data?.quotaFinished || Number(data?.responseStatus) === 429 || /^MYMEMORY WARNING/i.test(translated)) {
    throw new Error(limit);
  }
  if (Number(data?.responseStatus) !== 200 || typeof translated !== 'string' || !translated.trim()) {
    throw new Error('未能翻译这段简介，请稍后重试。');
  }
  return translated.trim();
}

async function translate(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('没有可翻译的项目简介。');
  if (Buffer.byteLength(text) > 2400) throw new Error('项目简介过长，无法翻译。');
  // Keep inline code and manual-page references literal. The service sometimes
  // interprets command names such as cat(1) as ordinary English nouns.
  const literal = [];
  const masked = text.replace(/`[^`\r\n]+`|\b[a-z][\w.-]*\([1-9][a-z]?\)|ZXCODE\d+XZ/gi, match => {
    literal.push(match);
    return 'ZXCODE' + (literal.length - 1) + 'XZ';
  });
  const parts = segments(masked);
  if (parts.length > 8) throw new Error('项目简介分段过多，无法翻译。');
  const signal = AbortSignal.timeout(15000);
  const result = [];
  for (const part of parts) {
    // A Chinese-only paragraph or a line of emoji needs no network request.
    const foreign = /[\p{L}--\p{Script=Han}]/v.test(part);
    result.push(foreign ? await request(part, signal) : part);
  }
  const restored = new Set();
  const translation = result.join(' ').replace(/ZXCODE\s*(\d+)\s*XZ/gi, (match, index) => {
    if (literal[index] === undefined) return match;
    restored.add(index);
    return literal[index];
  });
  if (restored.size !== literal.length) throw new Error('翻译服务未保留代码片段，请查看原文。');
  if (!/\p{Script=Han}/u.test(translation)) throw new Error('翻译服务未返回中文，请查看原文。');
  return translation;
}

module.exports = { translate };
