'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { translate } = require('../lib/translate.cjs');

function ok(translatedText) {
  return Response.json({ responseStatus: 200, responseData: { translatedText } });
}

test('保留命令手册引用和内联代码，不把命令名误译成普通名词', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('q'), 'An alternative to cat(1) with `--color`'.replace('cat(1)', 'ZXCODE0XZ').replace('`--color`', 'ZXCODE1XZ'));
    return ok('支持 zxcode1xz 的 ZXCODE0XZ 替代工具');
  });
  assert.equal(await translate('An alternative to cat(1) with `--color`'), '支持 `--color` 的 cat(1) 替代工具');
  fetch.mock.mockImplementation(async () => ok('丢失了术语'));
  await assert.rejects(translate('Use cat(1)'), /未保留代码/);
});

test('仅发送公开简介与语言设置，特殊字符不会被解析成其他参数', async t => {
  const source = 'A C++ & C# editor? de=invalid 🐈';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://api.mymemory.translated.net/get');
    assert.deepEqual([...url.searchParams], [['q', source], ['langpair', 'autodetect|zh-CN']]);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    return ok('一款编辑器。');
  });
  assert.equal(await translate(source), '一款编辑器。');
});

test('纯中文简介和无效输入无需联机', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('不应访问服务'));
  assert.equal(await translate('开源项目。🔧'), '开源项目。🔧');
  for (const input of [undefined, null, 7, '   ']) await assert.rejects(translate(input), /没有可翻译/);
  await assert.rejects(translate('a'.repeat(2401)), /过长/);
  await assert.rejects(translate('abc\n'.repeat(9)), /分段过多/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('按 UTF-8 字节分段并保留多字节字符，避免截断或丢失段落', async t => {
  const chunks = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const q = url.searchParams.get('q');
    assert.ok(Buffer.byteLength(q) <= 500);
    chunks.push(q);
    return ok('译文' + chunks.length);
  });
  const first = 'a'.repeat(499);
  const second = '🚀 App';
  assert.equal(await translate(first + second + '\r\nAnother line'), '译文1 译文2 译文3');
  assert.deepEqual(chunks, [first, second, 'Another line']);
});

test('限额、网络故障、超时、无效响应均返回中文错误', async t => {
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const [response, expected] of [
    [new Response('', {status: 429}), /额度/],
    [new Response('', {status: 503}), /暂不可用/],
    [Response.json({ quotaFinished: true }), /额度/],
    [Response.json({ responseStatus: '429' }), /额度/],
    [ok('MYMEMORY WARNING: quota exceeded'), /额度/],
    [new Response('Invalid JSON'), /无效数据/],
    [ok('untranslated text'), /未返回中文/],
    [ok('  '), /未能翻译/],
    [new TypeError('fetch failed'), /检查网络/],
    [new DOMException('Timeout', 'TimeoutError'), /翻译超时/],
  ]) {
    fetch.mock.mockImplementation(async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    await assert.rejects(translate('A simple app'), expected);
  }
});
