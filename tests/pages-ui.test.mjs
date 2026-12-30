import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function loadPagesContext(mockEls = {}, apiMock = async () => ({})) {
  const mt = await readFile(new URL('../src/web/mt.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../src/web/pages.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\nload\(\);[^\n]*$/m, '');
  const ctx = {
    document: {
      addEventListener() {},
      createElement() { return {}; },
      body: { append() {} },
      querySelector: (s) => mockEls[s] || null,
      querySelectorAll: () => [],
    },
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    location: { hash: '#/traffic' },
    innerWidth: 1400,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    Date, Math, Number, String, Array, Object, Set, Map, JSON, RegExp,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN,
  };
  vm.createContext(ctx);
  vm.runInContext(mt, ctx);
  vm.runInContext(script, ctx);
  ctx.api = apiMock;
  return ctx;
}

test('calendar covers past 30 days through next 15 days aligned to full Monday-Sunday weeks', async () => {
  const ctx = await loadPagesContext();
  vm.runInContext(`
    PL = ['douyin', 'bilibili'];
    O = { episodes: [], actions: [], samples: [], metrics: [] };
  `, ctx);
  const html = vm.runInContext('vCalendar()', ctx);
  const cells = html.match(/class="cal-d\b/g) || [];
  assert.ok(cells.length >= 46 && cells.length <= 56 && cells.length % 7 === 0, `expected 7-8 full weeks, got ${cells.length}`);
  assert.match(html, /最近一个月到未来半个月的分发安排（\d+\/\d+ – \d+\/\d+）/);
  assert.match(html, /<span>今天<\/span>/);
});

test('episode detail first row places dashboard hero card on the left and view trend chart on the right', async () => {
  const lineEl = { clientWidth: 640, clientHeight: 360, innerHTML: '' };
  const ep = {
    id: 'ep-2',
    episode: 2,
    name: '主标题｜副标题说明',
    nick: '主标题',
    publishAt: '2026-12-28T10:00:00+08:00',
    schedule: '2026-12-28T10:00:00+08:00',
    createdAt: '2026-12-28T09:00:00+08:00',
    durationSec: 185,
    campaign: 'ep02',
    covers: ['3x4'],
    coverVer: 'v1',
    views: 12000,
    inter: 480,
    files: ['成片.mp4', 'publish.json'],
    tasks: [
      { platform: 'douyin', name: '抖音', state: 'published', stateCn: '已发布', url: 'https://example.test/dy', m: { views: 9000, likes: 300, comments: 40, favorites: 50, shares: 10 }, copy: { title: '主标题', body: '正文内容', tags: ['AI'] } },
      { platform: 'bilibili', name: 'B站', state: 'published', stateCn: '已发布', url: 'https://example.test/b', m: { views: 3000, likes: 60, comments: 10, favorites: 8, shares: 2 }, copy: { title: '主标题', body: '正文内容', tags: ['AI'] } },
    ],
    metrics: [
      { day: '2026-12-28', platform: 'douyin', views: 5000, likes: 150, comments: 20, favorites: 20, shares: 5 },
      { day: '2026-12-29', platform: 'douyin', views: 9000, likes: 300, comments: 40, favorites: 50, shares: 10 },
      { day: '2026-12-29', platform: 'bilibili', views: 3000, likes: 60, comments: 10, favorites: 8, shares: 2 },
    ],
    reviews: [],
    logs: [],
  };
  const ctx = await loadPagesContext({ '#c-line': lineEl }, async (url) => (url.startsWith('/api/episode') ? ep : null));
  vm.runInContext(`
    PL = ['douyin', 'bilibili'];
    O = {
      actions: [],
      episodes: [
        { id: 'ep-1', episode: 1, name: '上一期', nick: '上一期', publishAt: '2026-12-20T10:00:00+08:00', views: 6000, inter: 200, covers: [], tasks: [] },
        { id: 'ep-2', episode: 2, name: '主标题｜副标题说明', nick: '主标题', publishAt: '2026-12-28T10:00:00+08:00', views: 12000, inter: 480, covers: ['3x4'], tasks: [] },
      ],
      samples: [
        { episode_id: 'ep-2', platform: 'douyin', ts: '2026-12-28 04:00', views: 1000 },
        { episode_id: 'ep-2', platform: 'douyin', ts: '2026-12-28 12:00', views: 5000 },
        { episode_id: 'ep-2', platform: 'douyin', ts: '2026-12-29 04:00', views: 9000 },
        { episode_id: 'ep-2', platform: 'bilibili', ts: '2026-12-28 04:00', views: 500 },
        { episode_id: 'ep-2', platform: 'bilibili', ts: '2026-12-29 04:00', views: 3000 },
      ],
    };
  `, ctx);
  const html = await vm.runInContext('vEpisode("ep-2")', ctx);
  assert.match(html, /class="ep-r1"/);
  assert.match(html, /id="ep-hero"/);
  assert.match(html, /class="panel ep-chart"/);
  assert.equal((html.match(/id="c-line"/g) || []).length, 1, 'should render only one #c-line chart');
  assert.ok(html.indexOf('id="ep-hero"') < html.indexOf('id="c-line"'), 'hero card should appear before chart');
  assert.match(html, /第 2 期/);
  assert.match(html, /主标题/);
  assert.match(html, /副标题说明/);
  vm.runInContext('after()', ctx);
  assert.match(lineEl.innerHTML, /<svg/);
  assert.doesNotMatch(lineEl.innerHTML, /NaN|undefined/);
});

test('traffic page renders dual-axis episode and cumulative views trend chart before per-episode matrix', async () => {
  const trendEl = { clientWidth: 1100, clientHeight: 260, innerHTML: '' };
  const ctx = await loadPagesContext({ '#c-ep-views': trendEl });
  vm.runInContext(`
    PL = ['douyin', 'bilibili'];
    O = {
      actions: [],
      samples: [],
      episodes: [
        { id: 'ep-3', episode: 3, name: '最新期', nick: '最新期', publishAt: '2026-12-28T10:00:00+08:00', views: 48000, inter: 1200, covers: [], tasks: [{ platform: 'douyin', m: { views: 40000 } }, { platform: 'bilibili', m: { views: 8000 } }] },
        { id: 'ep-2', episode: null, name: '商单特辑', nick: '商单特辑', publishAt: '2026-12-21T10:00:00+08:00', views: 120000, inter: 3600, covers: [], tasks: [{ platform: 'douyin', m: { views: 100000 } }, { platform: 'bilibili', m: { views: 20000 } }] },
        { id: 'ep-1', episode: 1, name: '首期作品', nick: '首期作品', publishAt: '2026-12-02T10:00:00+08:00', views: 4000, inter: 120, covers: [], tasks: [{ platform: 'douyin', m: { views: 3000 } }, { platform: 'bilibili', m: { views: 1000 } }] },
      ],
    };
  `, ctx);
  const html = vm.runInContext('vProjectTraffic()', ctx);
  const trendIdx = html.indexOf('id="c-ep-views"');
  const matrixIdx = html.indexOf('每期 × 平台');
  assert.ok(trendIdx > 0 && trendIdx < matrixIdx, 'trend chart must render before 每期 × 平台');
  assert.match(html, /单期播放（左轴）/);
  assert.match(html, /累计播放（右轴）/);
  assert.match(html, /共 172,000/);

  vm.runInContext('after()', ctx);
  const svg = trendEl.innerHTML;
  assert.equal((svg.match(/<polyline/g) || []).length, 2, 'should draw both single-episode and cumulative polylines');
  assert.equal((svg.match(/class="ep-pt/g) || []).length, 3);
  assert.equal((svg.match(/class="ep-cdot"/g) || []).length, 3);
  assert.match(svg, /均值/);
  assert.match(svg, /120,000/);
  assert.match(svg, /累计播放 172,000/);
  // Oldest episode should be placed first (left) and newest last (right)
  assert.ok(svg.indexOf('首期作品') < svg.indexOf('商单特辑') && svg.indexOf('商单特辑') < svg.indexOf('最新期'));
  assert.doesNotMatch(svg, /NaN|undefined/);

  // Single-episode edge case
  vm.runInContext('O.episodes = [O.episodes[0]];', ctx);
  vm.runInContext('vProjectTraffic(); after();', ctx);
  assert.match(trendEl.innerHTML, /<svg/);
  assert.doesNotMatch(trendEl.innerHTML, /NaN|undefined/);
});
