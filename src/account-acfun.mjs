// 只读取创作者页面已渲染的数据；列表与公开页按同一个 ac ID 核对。
import { evaluate, withTab, sleep } from './driver.mjs';

const historyUrl = 'https://member.acfun.cn/video-history';
const fansUrl = 'https://member.acfun.cn/video-data-center';

// 本函数直接在浏览器里执行，不引用 Node 端闭包。
export function acfunPage(document, location, mode, target = '') {
  const here = location.origin + location.pathname.replace(/\/$/, '');
  const visible = e => !!e?.getClientRects().length;
  const read = (e, suffix = '') => {
    let s = (e?.innerText || '').trim();
    if (suffix && s.endsWith(suffix)) s = s.slice(0, -suffix.length).trim();
    const m = s.replace(/[,，]/g, '').match(/^(\d+(?:\.\d+)?)\s*(万|萬|亿|億)?$/);
    if (!m) return null;
    const n = Math.round(Number(m[1]) * ({万:1e4,萬:1e4,亿:1e8,億:1e8}[m[2]] || 1));
    return Number.isSafeInteger(n) ? n : null;
  };
  const assign = (out, key, n) => { if (n != null) out[key] = n; };
  if (mode === 'detail') {
    if (here !== target) return null;
    const out = {}, extra = {};
    for (const [selector, key] of [['.likeCount','likes'], ['.collectionCount','favorites'], ['.bananaCount','投蕉']]) {
      const els = [...document.querySelectorAll(selector)].filter(visible);
      if (els.length === 1) assign(key === '投蕉' ? extra : out, key, read(els[0]));
    }
    if (Object.keys(extra).length) out.extra = extra;
    return Object.keys(out).length ? out : null;
  }
  if (mode === 'fans') {
    if (here !== 'https://member.acfun.cn/video-data-center') return null;
    const counts = new Set();
    for (const tile of [...document.querySelectorAll('.dc-piece-item,.tile,.tab-item')].filter(visible)) {
      const label = tile.querySelector('.dc-piece-item-tip') || tile.querySelector('.name') || tile.querySelector('.tab-item__name');
      if (!/^(粉丝总数|粉丝总量|总粉丝数|累计粉丝数|粉丝数)$/.test(label?.innerText?.trim() || '')) continue;
      const n = read(tile.querySelector('.dc-piece-item-count') || tile.querySelector('.data'));
      if (n != null) counts.add(n);
    }
    return counts.size === 1 ? { total:[...counts][0], history:[] } : null;
  }
  if (here !== 'https://member.acfun.cn/video-history') return { login:/login|passport/i.test(here) };
  const list = document.querySelector('.c-content-list');
  const cards = [...document.querySelectorAll('.c-content-list .c-content-item')].filter(visible);
  const next = document.querySelector('.pager__btn__next');
  // 小账号的单页可能不渲染分页；使用稿件列表组件自身的完成标志和总数。
  const state = document.querySelector('.c-content-body')?.__vue__?.$data;
  const total = state?.isLoading === false && Number.isSafeInteger(state.totalCount) && state.totalCount >= 0 ? state.totalCount : null;
  const rows = [], seen = new Set(), skipped = [];
  for (const card of cards) {
    const a = card.querySelector('.c-content-title');
    const id = /^https:\/\/www\.acfun\.cn\/v\/(ac\d+)(?:[/?#]|$)/.exec(a?.href || '')?.[1];
    const title = a?.innerText?.trim();
    const blocked = (card.innerText || '').split('\n').some(s => s.trim() !== title &&
      /^(审核中|待审核|审核未通过|审核失败|已退回|草稿|转码中|已下架|私密|仅自己可见|定时发布)$/.test(s.trim()));
    if (blocked) { skipped.push(id || title || card.innerText); continue; }
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const metrics = {}, extra = {};
    assign(metrics,'views', read(card.querySelector('.views'), '播放'));
    assign(metrics,'comments', read(card.querySelector('.comments'), '评论'));
    assign(extra,'弹幕', read(card.querySelector('.danmakuSize'), '弹幕'));
    if (!Object.keys(metrics).length && !Object.keys(extra).length) continue;
    const stamp = card.querySelector('.time')?.innerText?.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    const publishedAt = stamp ? stamp[1]+'-'+stamp[2].padStart(2,'0')+'-'+stamp[3].padStart(2,'0') : null;
    rows.push({ id, title, url:'https://www.acfun.cn/v/'+id, publishedAt, ...metrics, extra });
  }
  return { rows, skipped, total, complete:!!list && state?.isLoading !== true && cards.length === rows.length + skipped.length,
    empty:visible(list) && !cards.length && /^(暂无视频稿件|暂无稿件|还没有投过稿|还没有作品)$/.test(list.innerText.trim()),
    pager:visible(next), next:visible(next) && !next.classList.contains('pager__btn__disabled') };
}

export async function walkAcfunPages({ read, advance, wait, attempts = 100 }, id = null) {
  const all = new Map(), visited = new Set();
  let priorEmpty = false;
  for (let i = 0; i < attempts; i++) {
    const page = await read();
    if (page?.login) throw new Error('请先登录 A 站创作者后台');
    if (page?.complete && page.empty && !visited.size && priorEmpty) return id ? null : [];
    priorEmpty = !!(page?.complete && page.empty && !visited.size);
    if (page?.complete && (page.rows.length || page.skipped?.length)) {
      const signature = JSON.stringify([page.rows.map(r => r.id),page.skipped || []]);
      if (!visited.has(signature)) {
        const found = id && page.rows.find(r => r.id === id);
        if (found) return found;
        if (!page.pager && !visited.size && page.total === page.rows.length + (page.skipped?.length || 0))
          return id ? null : page.rows;
        if (page.pager) {
          for (const row of page.rows) all.set(row.id,row);
          if (!page.next) return id ? null : [...all.values()];
          visited.add(signature);
          await advance();
        }
      }
    }
    if (i + 1 < attempts) await wait();
  }
  throw new Error('未读到完整 A 站稿件列表，保留上次采集结果');
}

const expr = (mode, target = '') => '('+acfunPage.toString()+')(document,location,'+JSON.stringify(mode)+','+JSON.stringify(target)+')';
function list(id) {
  return withTab(historyUrl, tab => walkAcfunPages({
    read: () => evaluate(tab, expr('list')),
    advance: () => evaluate(tab, "(()=>{if(location.origin+location.pathname!=='https://member.acfun.cn/video-history')return;const b=document.querySelector('.pager__btn__next');if(b&&!b.classList.contains('pager__btn__disabled'))b.click()})()"),
    wait: () => sleep(900),
  }, id), {wait:3500});
}
const poll = (url, mode) => withTab(url, async tab => {
  for (let i=0; i<8; i++) {
    const r = await evaluate(tab, expr(mode, url));
    if (r) return r;
    if (i < 7) await sleep(750);
  }
  return null;
}, {wait:3500});

export const collectAcfunVideos = () => list(null);
export const collectAcfunFans = () => poll(fansUrl,'fans');
export async function collectAcfunMetrics({url}) {
  const id = /^https:\/\/www\.acfun\.cn\/v\/(ac\d+)\/?(?:[?#].*)?$/.exec(url || '')?.[1];
  if (!id) return null;
  const row = await list(id);
  if (!row) return null;
  const detail = await poll(row.url,'detail').catch(() => null);
  const metrics = {...detail, extra:{...row.extra,...detail?.extra}};
  for (const key of ['views','comments']) if (row[key] != null) metrics[key] = row[key];
  return metrics;
}
