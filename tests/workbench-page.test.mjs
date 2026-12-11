// 发布工作台的页面脚本：抓到的正文要进正文框、用户改的要写回状态
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../src/web/workbench.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// 一个够用的假 DOM：元素记住自己的值和事件，页面脚本能跑起来
function fixture(fetchImpl) {
  const els = new Map();
  const make = (sel) => {
    const el = {
      sel, value: '', checked: false, textContent: '', innerHTML: '', hidden: false, disabled: false, children: [],
      dataset: {}, style: {}, files: [], classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      handlers: {},
      addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
      removeEventListener() {},
      querySelector: (s) => make(sel + ' ' + s),
      querySelectorAll: () => [],
      closest: () => null,
      append() {}, remove() {}, focus() {}, click() {},
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    };
    return el;
  };
  const el = (sel) => { if (!els.has(sel)) els.set(sel, make(sel)); return els.get(sel); };
  const ctx = vm.createContext({
    console,
    setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
    document: {
      body: { dataset: {}, append() {}, remove() {}, addEventListener() {} },
      querySelector: (s) => el(s),
      querySelectorAll: () => [],
      createElement: () => make('new'),
      addEventListener() {},
    },
    location: { href: 'http://127.0.0.1:8787/workbench', search: '' },
    fetch: fetchImpl,
  });
  vm.runInContext(script, ctx);
  return { ctx, el, run: (code) => vm.runInContext(code, ctx) };
}

const ok = (body) => async (url, opts) => {
  if (url === '/api/workbench/meta') return { ok: true, status: 200, json: async () => ({ platforms: [{ id: 'weibo', name: '微博', cap: '长微博', limit: 0, publisher: true }], accounts: {} }) };
  if (url === '/api/workbench/fetch') return { ok: true, status: 200, json: async () => body };
  return { ok: true, status: 200, json: async () => ({ drafts: [], requests: [] }) };
};

test('抓完原帖：正文进正文框，预览也跟着变', async () => {
  const body = { ok: true, platform: 'weibo', title: '示例标题', text: '抓回来的正文第一行\n第二行', images: ['https://img/1.jpg'], author: '示例用户' };
  const f = fixture(ok(body));
  f.el('#wb-url').value = 'https://weibo.com/0000000000/ExamplePostId';
  await f.run('fetchPost()');
  assert.equal(f.el('#wb-text').value, '抓回来的正文第一行\n第二行', '正文框里要有抓回来的正文');
  assert.equal(f.run('S.repost.text'), '抓回来的正文第一行\n第二行');
  assert.match(f.el('#wb-text-weibo').textContent, /抓回来的正文第一行/, '预览也要跟着变');
  assert.ok(f.el('#wb-count').innerHTML.includes('正文'), '字数也要刷新');
});

test('在正文框里改的内容会写回状态（改了才算数）', async () => {
  const body = { ok: true, platform: 'weibo', title: '示例标题', text: '抓回来的正文', images: [], author: '' };
  const f = fixture(ok(body));
  f.el('#wb-url').value = 'https://weibo.com/0000000000/ExamplePostId';
  await f.run('fetchPost()');
  const box = f.el('#wb-text');
  box.value = '我自己改过的正文';
  box.handlers.input.forEach((fn) => fn({ target: box }));
  assert.equal(f.run('S.repost.text'), '我自己改过的正文');
  assert.match(f.el('#wb-text-weibo').textContent, /我自己改过的正文/);
  // 原创面板同理
  const orig = f.el('#wb-text-original');
  orig.value = '原创写的一段';
  orig.handlers.input.forEach((fn) => fn({ target: orig }));
  assert.equal(f.run('S.original.text'), '原创写的一段');
  f.run("switchMode('original')");   // 预览跟着当前模式走
  assert.match(f.el('#wb-text-x').textContent, /原创写的一段/);
});

test('发布按钮：写清还缺什么，正文和平台齐了就能亮（抓取失败也不卡死）', async () => {
  const fail = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: '微博这条没抓到：可能已删除' }) });
  const f = fixture(fail);
  f.el('#wb-url').value = 'https://weibo.com/0000000000/ExamplePostId';
  await f.run('fetchPost()');
  assert.match(f.el('#wb-status').textContent, /直接把正文粘进/, '抓不到要给出路');
  assert.equal(f.el('#wb-publish').disabled, true, '没正文没平台时不能发');
  assert.match(f.el('#wb-publish-hint').textContent, /还缺/, '要写清缺什么');
  // 手写正文 + 选平台 → 就能发（抓取失败也不卡死）
  const box = f.el('#wb-text');
  box.value = '我自己写的正文';
  box.handlers.input.forEach((fn) => fn({ target: box }));
  // 平台默认选了微博，所以手写完正文就能发（抓取失败也不卡死）
  assert.equal(f.el('#wb-publish').disabled, false, '正文和平台齐了就能发');
  assert.equal(f.el('#wb-publish-hint').textContent, '可以发布了');
  // 把平台取消掉 → 提示要写清缺平台
  await f.run("S.repost.platforms.clear(); render();");
  assert.equal(f.el('#wb-publish').disabled, true);
  assert.match(f.el('#wb-publish-hint').textContent, /还缺 平台/);
});

test('抓到的原帖配图列在第 4 步里，能删', async () => {
  const body = { ok: true, platform: 'weibo', title: '示例标题', text: '正文', images: ['https://img/1.jpg', 'https://img/2.jpg'], author: '' };
  const f = fixture(ok(body));
  f.el('#wb-url').value = 'https://weibo.com/0000000000/ExamplePostId';
  await f.run('fetchPost()');
  assert.match(f.el('#wb-files-repost').innerHTML, /原帖配图 1/);
  assert.match(f.el('#wb-files-repost').innerHTML, /原帖配图 2/);
  assert.equal(f.run('S.repost.images.length'), 2);
});
