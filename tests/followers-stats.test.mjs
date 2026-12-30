import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-followers-stats-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
process.env.MAITIAN_DB = path.join(dir, 'hub.db');
fs.writeFileSync(process.env.MAITIAN_CONFIG, '{}');

const { db } = await import('../src/db.mjs');
const { saveFollowers } = await import('../src/followers.mjs');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function extractFanHelpers(relPath) {
  const html = fs.readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const start = html.indexOf('const fanGain =');
  assert.ok(start >= 0, `${relPath} should define fanGain`);
  const end = html.indexOf('const gainN =', start);
  const lineEnd = html.indexOf('\n', end);
  const snippet = html.slice(start, lineEnd);
  const pad = (n) => String(n).padStart(2, '0');
  const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return (F, now) => {
    const scope = { F, dayStr, Date };
    const api = vm.runInNewContext(snippet + '; ({ fanGain, gainN })', scope);
    return {
      fanGain: (map, n) => api.fanGain(map, n, now),
      gainN: (p, n) => api.fanGain(F[p], n, now),
    };
  };
}

const loadBoard = extractFanHelpers('../src/web/board.html');
const loadPages = extractFanHelpers('../src/web/pages.html');

test('saveFollowers 倒推净增时按已有 live 记录分段锚定且绝不写负数', () => {
  const ins = db.prepare(
    'INSERT OR REPLACE INTO followers (day, platform, total, gain, loss, source, collected_at) VALUES (?,?,?,?,?,?,?)'
  );
  // 复现 B 站真实场景：已有多个 live 实测点，但平台趋势接口给的 daily net 总和远大于真实净增
  ins.run('2026-12-02', 'bilibili', 1, null, null, 'live', '2026-12-02T12:00:00Z');
  ins.run('2026-12-16', 'bilibili', 5, null, null, 'live', '2026-12-16T12:00:00Z');
  ins.run('2026-12-18', 'bilibili', 5, null, null, 'live', '2026-12-18T12:00:00Z');
  ins.run('2026-12-29', 'bilibili', 203, null, null, 'live', '2026-12-29T12:00:00Z');

  const inputHistory = [
    { day: '2026-12-29', net: 140 },
    { day: '2026-12-28', net: 120 },
    { day: '2026-12-18', net: 0 },
    { day: '2026-12-17', net: 1 },
    { day: '2026-12-16', net: 2 },
    { day: '2026-12-02', net: 1 },
    { day: '2026-12-01', net: 0 },
    { day: '2026-11-30', net: 5 },
  ];
  const snapshot = JSON.stringify(inputHistory);

  saveFollowers('bilibili', { total: 322, todayNet: 120, history: inputHistory }, '2026-12-30');
  assert.equal(JSON.stringify(inputHistory), snapshot, '不应原地修改入参 history');

  const rows = Object.fromEntries(
    db.prepare("SELECT day, total, source FROM followers WHERE platform='bilibili' ORDER BY day").all()
      .map(r => [r.day, r])
  );

  // 已有 live 值原样保留
  assert.deepEqual({ total: rows['2026-12-02'].total, source: rows['2026-12-02'].source }, { total: 1, source: 'live' });
  assert.deepEqual({ total: rows['2026-12-16'].total, source: rows['2026-12-16'].source }, { total: 5, source: 'live' });
  assert.deepEqual({ total: rows['2026-12-18'].total, source: rows['2026-12-18'].source }, { total: 5, source: 'live' });
  assert.deepEqual({ total: rows['2026-12-29'].total, source: rows['2026-12-29'].source }, { total: 203, source: 'live' });
  assert.deepEqual({ total: rows['2026-12-30'].total, source: rows['2026-12-30'].source }, { total: 322, source: 'live' });

  // 12-17 从 12-18 (live=5) 锚点往前推，得到 5，不再漂成 -128
  assert.equal(rows['2026-12-17'].total, 5);
  assert.equal(rows['2026-12-17'].source, 'backfill');

  // 12-01 和 11-30 从 12-02 (live=1) 锚点往前推并下限钳位为 0，不再漂成 -132
  assert.equal(rows['2026-12-01'].total, 0);
  assert.equal(rows['2026-11-30'].total, 0);

  // 任何一条都不允许为负
  for (const r of Object.values(rows)) {
    assert.ok(r.total >= 0, `day ${r.day} total should be >= 0, got ${r.total}`);
  }
});

test('saveFollowers 在无 live 锚点且净增大于总数时钳位为 0，并忽略非法负 total', () => {
  saveFollowers('zsz', {
    total: 10,
    todayNet: 15,
    history: [
      { day: '2026-12-29', net: 8 },
      { day: '2026-12-28', net: 5 },
    ],
  }, '2026-12-30');
  const zsz = Object.fromEntries(
    db.prepare("SELECT day, total FROM followers WHERE platform='zsz'").all().map(r => [r.day, r.total])
  );
  assert.deepEqual(zsz, { '2026-12-28': 0, '2026-12-29': 0, '2026-12-30': 10 });

  saveFollowers('xhs', {
    total: 90,
    history: [
      { day: '2026-12-29', total: 88, gain: 2, loss: 0 },
      { day: '2026-12-28', total: -5, gain: 0, loss: 5 },
    ],
  }, '2026-12-30');
  const xhs = Object.fromEntries(
    db.prepare("SELECT day, total FROM followers WHERE platform='xhs'").all().map(r => [r.day, r.total])
  );
  assert.equal(xhs['2026-12-29'], 88);
  assert.equal(xhs['2026-12-28'], undefined, '显式负 total 应被忽略');
});

test('board.html 与 pages.html 的 fanGain 对单日漏采、新接入平台与停更平台均行为一致', () => {
  const now = new Date('2026-12-30T14:30:00+08:00');
  const F = {
    // 抖音：缺 11-30（11-20 与 12-01 均为 1），缺 12-26
    douyin: {
      '2026-11-20': 1,
      '2026-12-01': 1,
      '2026-12-23': 688,
      '2026-12-25': 921,
      '2026-12-27': 989,
      '2026-12-29': 2267,
      '2026-12-30': 2868,
    },
    // 快手：12-03 才开始记录（不满 30 天）
    kuaishou: {
      '2026-12-03': 4,
      '2026-12-23': 42,
      '2026-12-29': 47,
      '2026-12-30': 50,
    },
    // 新平台：只有今天 1 条记录
    x: {
      '2026-12-30': 100,
    },
    // 今天还没采、昨天刚采过
    channels: {
      '2026-11-30': 13,
      '2026-12-23': 62,
      '2026-12-29': 149,
    },
    // 停更平台：最新记录在 20 天前（早于近 7 天起点）
    stale: {
      '2026-12-08': 10,
      '2026-12-10': 20,
    },
    // 昨天漏采：今日应为 null，不把两天累计当今日
    missYesterday: {
      '2026-12-28': 100,
      '2026-12-30': 150,
    },
  };

  for (const [name, load] of [['board.html', loadBoard], ['pages.html', loadPages]]) {
    const { gainN } = load(F, now);
    assert.equal(gainN('douyin', 1), 601, `${name} douyin 1d`);
    assert.equal(gainN('douyin', 7), 2180, `${name} douyin 7d`);
    assert.equal(gainN('douyin', 30), 2867, `${name} douyin 30d 应向前取 11-20 基线`);

    assert.equal(gainN('kuaishou', 1), 3, `${name} kuaishou 1d`);
    assert.equal(gainN('kuaishou', 7), 8, `${name} kuaishou 7d`);
    assert.equal(gainN('kuaishou', 30), 46, `${name} kuaishou 30d 不满 30 天取最早记录`);

    assert.equal(gainN('x', 1), null, `${name} 仅 1 天记录应为 null`);
    assert.equal(gainN('x', 7), null, `${name} 仅 1 天记录 7d 应为 null`);
    assert.equal(gainN('x', 30), null, `${name} 仅 1 天记录 30d 应为 null`);

    assert.equal(gainN('channels', 1), null, `${name} 今日未采时 1d 应为 null`);
    assert.equal(gainN('channels', 7), 87, `${name} 今日未采时 7d 用窗口内最新值`);
    assert.equal(gainN('channels', 30), 136, `${name} 今日未采时 30d 用窗口内最新值`);

    assert.equal(gainN('stale', 7), null, `${name} 停更超 7 天时 7d 应为 null`);
    assert.equal(gainN('stale', 30), 10, `${name} 停更在 30 天内时 30d 返回期间变化`);

    assert.equal(gainN('missYesterday', 1), null, `${name} 昨天漏采时今日不拿多天冒充`);
    assert.equal(gainN('missYesterday', 7), 50, `${name} 昨天漏采不影响近 7 天`);
  }
});
