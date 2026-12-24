// 微博采集：读自己主页最近 20 条微博的阅读/赞/评/转。
// 数据来自 weibo.com/ajax/statuses/mymblog（要在专用 Chrome 里登录过微博）。
// 每条微博记成一期（id weibo-<mblogid>）+ 一条 metrics（platform=weibo），数据分析 tab 就能看到微博。
import { evaluate, withTab } from './driver.mjs';
import { upsertEpisode, saveMetric } from './db.mjs';

export const WEIBO_PATH = '/ajax/statuses/mymblog';
export const DEFAULT_LIMIT = 20;

const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
const plain = (s) => String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// 接口返回：data.list（新格式）或 data.cards[].mblog（旧格式）
export function parseWeiboPosts(json) {
  const data = json && json.data;
  const list = [];
  if (data && Array.isArray(data.list)) list.push(...data.list);
  else if (data && Array.isArray(data.cards)) for (const c of data.cards) if (c && c.mblog) list.push(c.mblog);
  return list.map((p) => ({
    mblogid: String(p.mblogid || ''),
    id: String(p.id || ''),
    text: plain(p.text_raw || p.text),
    reads: count(p.reads_count),
    likes: count(p.attitudes_count),
    comments: count(p.comments_count),
    shares: count(p.reposts_count),
    createdAt: String(p.created_at || ''),
  })).filter((p) => p.mblogid || p.id);
}

// 专用 Chrome 里打开微博，取最近一页（要登录态，没登录会读不到）
export async function fetchWeiboPosts(uid, { wait = 6000 } = {}) {
  const url = `https://weibo.com${WEIBO_PATH}?uid=${encodeURIComponent(uid)}&page=1&feature=0`;
  const json = await withTab('https://weibo.com/', (t) => evaluate(t, `fetch(${JSON.stringify(url)},{credentials:'include'}).then(r=>r.json()).catch(()=>null)`), { wait });
  return parseWeiboPosts(json);
}

// 落库：每条微博一期 + 一条 metrics（微博没有工程目录，dir 留空）
export async function collectWeibo({ uid, day, limit = DEFAULT_LIMIT, posts: given } = {}) {
  if (!uid && !given) throw new Error('微博采集要先在 config.json 里填 weibo.uid（微博主页地址里那串数字）');
  const posts = given || await fetchWeiboPosts(uid);
  if (!posts.length) throw new Error('微博没读到：专用 Chrome 里可能没登录微博（运行 hub login --only weibo 登录一次），或者 uid 不对');
  const rows = [];
  for (const p of posts.slice(0, limit)) {
    const id = `weibo-${p.mblogid || p.id}`;
    const title = (p.text || '（无正文）').slice(0, 30);
    upsertEpisode({ id, episode: null, name: title, dir: '', schedule: null });
    saveMetric(day, id, 'weibo', { views: p.reads, likes: p.likes, comments: p.comments, shares: p.shares, favorites: 0, extra: { 转发: p.shares } });
    rows.push({ id, title, views: p.reads });
  }
  return { count: rows.length, rows };
}
