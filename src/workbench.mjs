// 发布工作台：抓原帖、排草稿、算字数、实时预览用。
// 只做「工作台」：抓链接、生成草稿、预览。对外发布不在这里——发布走既有通道，由发布 bot 执行。
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { db, episodes, NAMES } from './db.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.MAITIAN_WORKBENCH_DIR || path.join(ROOT, 'data', 'workbench');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

// 工作台能排的平台。只是排版和字数，不新增任何发布通道、登录态或采集器。
// publisher=true 表示发布 bot 现在真能发这家（目前只有微博）；其余只是出稿。
export const PLATFORMS = [
  { id: 'weibo', name: '微博', cap: '长微博', limit: 0, kind: 'text', publisher: true, note: '可发布' },
  { id: 'x', name: 'X', cap: '280 字', limit: 280, kind: 'text', publisher: false, note: '仅草稿' },
  { id: 'bilibili', name: 'B站', cap: '标题+简介', limit: 0, kind: 'title', publisher: false, note: '仅草稿' },
  { id: 'xhs', name: '小红书', cap: '1000 字', limit: 1000, kind: 'text', publisher: false, note: '仅草稿' },
  { id: 'douyin', name: '抖音', cap: '竖版视频', limit: 0, kind: 'video', publisher: false, note: '仅草稿' },
  { id: 'channels', name: '视频号', cap: '竖版视频', limit: 0, kind: 'video', publisher: false, note: '仅草稿' },
  { id: 'youtube', name: 'YouTube', cap: '长视频', limit: 0, kind: 'video', publisher: false, note: '仅草稿' },
  { id: 'instagram', name: 'Instagram', cap: '方图', limit: 2200, kind: 'image', publisher: false, note: '仅草稿' },
  { id: 'threads', name: 'Threads', cap: '500 字', limit: 500, kind: 'text', publisher: false, note: '仅草稿' },
];
export const platformOf = (id) => PLATFORMS.find(p => p.id === id) || null;

// 各平台的账号名（预览里显示用）。优先用 config.accounts，其次用配置里已有的
// （X 用户名、B站账号名、网页署名），都没有就用这几个已知的。
const KNOWN_ACCOUNTS = { weibo: 'Mr的确梁', x: 'xzmrxgyl', xhs: '的确梁', bilibili: '的确mr梁' };
export function accountNames(config = {}) {
  const given = config.accounts && typeof config.accounts === 'object' ? config.accounts : {};
  const owner = String((config.web && config.web.owner) || '').trim();
  const list = Array.isArray(config.bilibiliAccounts) ? config.bilibiliAccounts : [];
  const bili = list.find((a) => a && a.id === 'default') || list[0];
  const out = {};
  for (const p of PLATFORMS) {
    const fromConfig = p.id === 'x' ? config.xHandle : p.id === 'bilibili' ? (bili && bili.name) : '';
    const v = String(given[p.id] || fromConfig || (p.id === 'weibo' || p.id === 'xhs' ? '' : owner) || KNOWN_ACCOUNTS[p.id] || owner || '我').trim();
    out[p.id] = v;
  }
  return out;
}

// ---------- 字数 ----------
// 微博、B站、YouTube 这些没有硬性上限；X 按「中文算 2 个字符」计（和发布 skill 一致）。
// X 把链接一律算 23 个字符（X 自己的规则），不然一个长链接就能把字数算飞。
const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const URL_RE = /https?:\/\/\S+/g;
export const X_URL_LEN = 23;
export const chars = (t) => Array.from(String(t || '').trim()).length;
export const xWeight = (t) => {
  let n = 0;
  const rest = String(t || '').trim().replace(URL_RE, () => { n += X_URL_LEN; return ''; });
  return n + Array.from(rest).reduce((k, c) => k + (CJK.test(c) ? 2 : 1), 0);
};
export function countFor(platform, text) {
  const p = platformOf(platform);
  if (!p || !p.limit) return { used: chars(text), limit: 0, over: false };
  const used = platform === 'x' ? xWeight(text) : chars(text);
  return { used, limit: p.limit, over: used > p.limit };
}

// ---------- 抓原帖 ----------
const UA_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ENTITIES = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&hellip;': '…', '&mdash;': '—', '&ndash;': '–', '&ldquo;': '“', '&rdquo;': '”', '&middot;': '·' };

export function htmlToText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&[a-z]+;/gi, (m) => ENTITIES[m.toLowerCase()] ?? m)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const firstLine = (t) => String(t || '').split('\n').map(s => s.trim()).find(Boolean) || '';

// 从 html 里切出一个 JSON 对象字面量（跳过字符串里的括号）
export function sliceObject(text, marker) {
  const i = text.indexOf(marker);
  if (i < 0) return null;
  const start = text.indexOf('{', i + marker.length);
  if (start < 0) return null;
  let depth = 0, quote = '';
  for (let j = start; j < text.length; j++) {
    const c = text[j];
    if (quote) { if (c === '\\') { j++; continue; } if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, j + 1);
  }
  return null;
}
// 页面里的初始状态常带 undefined，JSON.parse 会报错
const looseJSON = (raw) => { try { return JSON.parse(raw.replace(/(:\s*)undefined\b/g, '$1null').replace(/,\s*undefined\b/g, ',null')); } catch { return null; } };

async function getText(url, ua = UA_DESKTOP, cookie = '', timeout = 15000) {
  const headers = { 'user-agent': ua, accept: 'text/html,application/json;q=0.9,*/*;q=0.8', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  return { status: res.status, body: await res.text(), url: res.url };
}

// —— 代理 ——
// X 在部分网络里直连不上（本机代理 127.0.0.1:10808）。优先用环境变量里的代理，
// 没配就用本机默认端口；代理不通再回退直连，失败时把两边的错都写出来。
export const DEFAULT_PROXY = 'http://127.0.0.1:10808';
export function proxyUrl() {
  const env = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy || '';
  return String(env).trim() || DEFAULT_PROXY;
}
const proxyTarget = (raw) => {
  if (!raw) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : 'http://' + raw);
    return { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), raw };
  } catch { return null; }
};
// HTTP 代理的 CONNECT 隧道（不引第三方包）
function connectTunnel(proxy, host, port) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'CONNECT', path: `${host}:${port}`, headers: { host: `${host}:${port}` } });
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); reject(new Error(`代理返回 ${res.statusCode}`)); return; }
      const secure = tls.connect({ socket, servername: host, rejectUnauthorized: false });
      secure.once('secureConnect', () => resolve(secure));
      secure.once('error', reject);
    });
    req.once('error', reject);
    req.end();
  });
}
export async function proxyGet(url, { headers = {}, timeout = 15000, proxy = proxyUrl() } = {}) {
  const target = new URL(url);
  const p = proxyTarget(proxy);
  if (!p) throw new Error('代理地址看不懂');
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (opts, cb) => { connectTunnel(p, target.hostname, Number(target.port) || 443).then((s) => cb(null, s), (e) => cb(e)); };
  return new Promise((resolve, reject) => {
    const req = https.request(target, { method: 'GET', headers: { ...headers, host: target.host }, agent, timeout }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.once('error', reject);
    req.once('timeout', () => req.destroy(new Error('超时')));
    req.end();
  });
}
// 先走代理，代理不通再直连；两边都错就把两边的错都说清楚
export async function tryGet(url, { headers = {}, timeout = 15000, proxy = proxyUrl(), viaProxy = proxyGet, direct = getText } = {}) {
  const errs = [];
  if (proxyTarget(proxy)) {
    try {
      const r = await viaProxy(url, { headers, timeout, proxy });
      if (r.status === 200) return r;
      errs.push(`代理 ${proxy} 返回 ${r.status}`);
    } catch (e) { errs.push(`代理 ${proxy} 连不上：${e.message}`); }
  }
  try { return await direct(url, headers['user-agent'] || UA_DESKTOP, '', timeout); }
  catch (e) { errs.push(`直连：${e.message}`); throw new Error(errs.join('；')); }
}

// 认链接属于哪家；认不出就返回 error（不静默）
export function detect(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); }
  catch { return { error: '这个链接看不懂，要以 http(s):// 开头' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: '只支持 http / https 链接' };
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  const seg = u.pathname.split('/').filter(Boolean);
  if (host === 'weibo.com' || host === 'm.weibo.cn' || host === 'weibo.cn' || host === 's.weibo.com') {
    const last = seg[seg.length - 1] || '';
    if (/^(detail|comment|status)$/i.test(seg[seg.length - 2] || '')) return { platform: 'weibo', id: last, url: u };
    if (seg.length >= 2 && /^[A-Za-z0-9]{9,}$/.test(last) && !/^u$/i.test(seg[0])) return { platform: 'weibo', id: last, url: u };
    return { error: '这是微博主页，不是单条微博。要带 /状态id 的那种链接' };
  }
  if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com' || host === 'vxtwitter.com' || host === 'fxtwitter.com') {
    const m = u.pathname.match(/\/status(?:es)?\/(\d{2,25})/);
    if (m) return { platform: 'x', id: m[1], url: u };
    return { error: '这是 X 主页，不是单条推文。要带 /status/数字 的链接' };
  }
  if (host === 'bilibili.com' || host === 'b23.tv' || host === 'm.bilibili.com') {
    const m = u.pathname.match(/\/video\/(BV[0-9A-Za-z]+|av\d+)/i);
    if (m) return { platform: 'bilibili', id: m[1], url: u };
    if (host === 'b23.tv') return { platform: 'bilibili', short: u.href, url: u };
    return { error: '这是 B站主页，不是单个视频。要带 /video/BV号 的链接' };
  }
  if (host === 'xiaohongshu.com' || host === 'xhslink.com') {
    const m = u.pathname.match(/\/(?:explore|discovery\/item)\/([0-9a-fA-F]{16,32})/);
    if (m) return { platform: 'xhs', id: m[1], url: u };
    if (host === 'xhslink.com') return { platform: 'xhs', short: u.href, url: u };
    return { error: '这是小红书主页，不是单篇笔记。要带 /explore/笔记id 的链接' };
  }
  if (host === 'douyin.com' || host === 'iesdouyin.com' || host === 'v.douyin.com') {
    const m = u.pathname.match(/\/(?:video|note|share\/video)\/(\d{15,25})/);
    if (m) return { platform: 'douyin', id: m[1], url: u };
    if (host === 'v.douyin.com') return { platform: 'douyin', short: u.href, url: u };
    return { error: '这是抖音主页，不是单个作品。要带 /video/数字 的链接' };
  }
  return { error: `暂不支持这个站点（${u.hostname}）。能抓的是：微博 / X / B站 / 小红书 / 抖音。` };
}

// ---------- 各家页面的解析（纯函数，方便测） ----------
function weiboStatus(st) {
  if (!st || typeof st !== 'object') return null;
  const long = st.longText && st.longText.longTextContent;
  const text = htmlToText(long || st.text || '');
  if (!text) return null;
  const images = (Array.isArray(st.pics) ? st.pics : []).map(p => (p.large && p.large.url) || p.url).filter(Boolean);
  return {
    platform: 'weibo', id: String(st.id || st.mid || ''), title: firstLine(text).slice(0, 40), text, images,
    author: (st.user && st.user.screen_name) || '', createdAt: st.created_at || '', kind: 'text',
  };
}
export function parseWeibo(html) {
  const m = html.match(/var\s+\$render_data\s*=\s*(\[[\s\S]*?\])\s*\[0\]/);
  if (!m) return null;
  let arr = null;
  try { arr = JSON.parse(m[1]); } catch { return null; }
  return weiboStatus(arr && arr[0] && arr[0].status);
}
export function parseWeiboApi(body) {
  let j = null;
  try { j = JSON.parse(body); } catch { return null; }
  return weiboStatus(j && j.data && j.data.status);
}
export function parseBilibili(html) {
  const raw = sliceObject(html, 'window.__INITIAL_STATE__=');
  if (!raw) return null;
  const data = looseJSON(raw);
  const v = data && data.videoData;
  if (!v) return null;
  const text = htmlToText(v.desc || '');
  const pic = v.pic && v.pic.startsWith('//') ? 'https:' + v.pic : (v.pic || '');
  return {
    platform: 'bilibili', id: v.bvid || String(v.aid || ''), title: htmlToText(v.title || '').slice(0, 60),
    text: text || htmlToText(v.title || ''), images: pic ? [pic] : [],
    author: (v.owner && v.owner.name) || '', createdAt: v.pubdate ? new Date(v.pubdate * 1000).toISOString() : '', kind: 'title',
  };
}
export function parseXhs(html) {
  const raw = sliceObject(html, 'window.__INITIAL_STATE__=');
  if (!raw) return null;
  const data = looseJSON(raw);
  const map = data && data.note && data.note.noteDetailMap;
  if (!map) return null;
  const first = Object.values(map)[0];
  const note = first && (first.note || first);
  if (!note) return null;
  const text = htmlToText(note.desc || '');
  const images = ((note.imageList || []).map(i => i.urlDefault || i.url || i.infoList && (i.infoList[0] && i.infoList[0].url))).filter(Boolean);
  return {
    platform: 'xhs', id: note.noteId || note.note_id || '', title: htmlToText(note.title || '').slice(0, 40),
    text: text || htmlToText(note.title || ''), images,
    author: (note.user && (note.user.nickname || note.user.nickName)) || '', createdAt: note.time ? new Date(note.time).toISOString() : '', kind: 'text',
  };
}
export function parseDouyin(html) {
  const raw = sliceObject(html, 'window._ROUTER_DATA =') || sliceObject(html, 'window._ROUTER_DATA=');
  if (!raw) return null;
  const data = looseJSON(raw);
  const loader = data && data.loaderData;
  if (!loader) return null;
  for (const page of Object.values(loader)) {
    const item = page && page.videoInfoRes && page.videoInfoRes.item_list && page.videoInfoRes.item_list[0];
    if (!item) continue;
    const cover = ((item.video && item.video.cover && item.video.cover.url_list) || (item.video && item.video.dynamic_cover && item.video.dynamic_cover.url_list) || [])[0] || '';
    const images = ((item.images || []).map(i => (i.url_list || [])[0])).filter(Boolean);
    return {
      platform: 'douyin', id: String(item.aweme_id || ''), title: htmlToText(item.desc || '').slice(0, 40),
      text: htmlToText(item.desc || ''), images: images.length ? images : (cover ? [cover] : []),
      author: (item.author && item.author.nickname) || '', createdAt: item.create_time ? new Date(item.create_time * 1000).toISOString() : '', kind: 'text',
    };
  }
  return null;
}
export function parseSyndication(body) {
  let j = null;
  try { j = JSON.parse(body); } catch { return null; }
  if (!j || !j.text) return null;
  const text = htmlToText(j.text);
  if (!text) return null;
  const images = ((j.photos || []).map(p => p.url || p.p)).filter(Boolean);
  const video = j.video && (j.video.preview || (j.video.variants || []).map(v => v.src).find(Boolean));
  return {
    platform: 'x', id: String(j.id_str || ''), title: firstLine(text).slice(0, 40), text, images: images.concat(video ? [video] : []),
    author: (j.user && (j.user.name || j.user.screen_name)) || '', createdAt: j.created_at || '', kind: 'text',
  };
}
export function parseOEmbed(body) {
  let j = null;
  try { j = JSON.parse(body); } catch { return null; }
  const html = j && j.html;
  if (!html) return null;
  const p = html.match(/<p[^>]*>([\s\S]*?)<\/p>/);
  const text = htmlToText(p ? p[1] : html);
  if (!text) return null;
  return { platform: 'x', id: '', title: firstLine(text).slice(0, 40), text, images: [], author: (j && j.author_name) || '', createdAt: '', kind: 'text' };
}

// ---------- 抓取 ----------
async function resolveShort(shortUrl) {
  try {
    const res = await fetch(shortUrl, { method: 'GET', headers: { 'user-agent': UA_DESKTOP }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
    return res.url;
  } catch { return ''; }
}

// 微博的公开页要先过「访客系统」拿 SUB/SUBP，否则会被重定向到 passport
let weiboCookie = { value: '', at: 0 };
async function weiboVisitorCookie() {
  if (weiboCookie.value && Date.now() - weiboCookie.at < 20 * 60 * 1000) return weiboCookie.value;
  const body = new URLSearchParams({
    cb: 'visitor_gray_callback', ver: '20250916', request_id: crypto.randomBytes(16).toString('hex'),
    tid: '', from: 'miniblog', webdriver: 'undefined', rid: String(Date.now()), return_url: 'https://m.weibo.cn/detail/',
  });
  for (const host of ['visitor.passport.weibo.cn', 'passport.weibo.com']) {
    try {
      const res = await fetch(`https://${host}/visitor/genvisitor2`, {
        method: 'POST', redirect: 'follow',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA_MOBILE, referer: 'https://visitor.passport.weibo.cn/visitor/visitor' },
        body, signal: AbortSignal.timeout(15000),
      });
      const m = (await res.text()).match(/visitor_gray_callback\((\{[\s\S]*?\})\)/);
      if (!m) continue;
      const j = JSON.parse(m[1]);
      const d = j && j.data;
      if (!d || !d.sub) continue;
      weiboCookie = { value: `SUB=${d.sub}; SUBP=${d.subp || ''}`, at: Date.now() };
      return weiboCookie.value;
    } catch { /* 换下一个入口 */ }
  }
  return '';
}

async function fetchWeibo(hit) {
  const detail = await getText(`https://m.weibo.cn/detail/${hit.id}`, UA_MOBILE, await weiboVisitorCookie());
  let got = detail.status === 200 ? parseWeibo(detail.body) : null;
  if (!got) {   // 访客 cookie 过期了，换一份再来
    weiboCookie = { value: '', at: 0 };
    const again = await getText(`https://m.weibo.cn/detail/${hit.id}`, UA_MOBILE, await weiboVisitorCookie());
    got = again.status === 200 ? parseWeibo(again.body) : null;
  }
  if (!got) {
    const api = await getText(`https://m.weibo.cn/statuses/show?id=${hit.id}`, UA_MOBILE, weiboCookie.value);
    if (api.status === 200) got = parseWeiboApi(api.body);
  }
  if (!got) return { ok: false, error: '微博这条没抓到：可能已删除、仅粉丝可见，或页面要登录。请把正文手动粘到第 3 步。' };
  return { ok: true, ...got, url: hit.url.href };
}
async function fetchX(hit) {
  const token = ((Number(hit.id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const proxy = proxyUrl();
  const headers = { 'user-agent': UA_DESKTOP, accept: 'application/json,text/html;q=0.9,*/*;q=0.8', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' };
  let syn = null, oe = null;
  const netHint = `本机代理 ${proxy} 不通的话，改环境变量 HTTPS_PROXY，或换 src/workbench.mjs 里的默认端口。`;
  try { syn = await tryGet(`https://cdn.syndication.twimg.com/tweet-result?id=${hit.id}&lang=zh-cn&token=${token}`, { headers, proxy }); }
  catch (e) {
    return { ok: false, error: /返回 4\d\d/.test(e.message)
      ? `X 这条没抓到：接口回了错（${e.message}），推文可能已删除、设为 protected，或不存在。`
      : `X 抓取失败：连不上 cdn.syndication.twimg.com（${e.message}）。${netHint}` };
  }
  if (syn.status === 200) {
    const got = parseSyndication(syn.body);
    if (got) return { ok: true, ...got, id: got.id || hit.id, url: hit.url.href };
  }
  try { oe = await tryGet(`https://publish.twitter.com/oembed?url=${encodeURIComponent(hit.url.href)}&omit_script=1`, { headers, proxy }); }
  catch (e) { return { ok: false, error: `X 抓取失败：连不上 publish.twitter.com（${e.message}）。${netHint}` }; }
  if (oe.status === 200) {
    const got = parseOEmbed(oe.body);
    if (got) return { ok: true, ...got, id: hit.id, url: hit.url.href };
  }
  return { ok: false, error: 'X 这条没抓到：推文可能已删除、设为 protected，或需要登录。' };
}
async function fetchBilibili(hit) {
  const res = await getText(`https://www.bilibili.com/video/${hit.id}/`, UA_DESKTOP);
  if (res.status !== 200) return { ok: false, error: `B站页面返回 ${res.status}：这条可能已删或需要登录。` };
  const got = parseBilibili(res.body);
  if (!got) return { ok: false, error: 'B站这条没抓到：页面结构变了，或视频需要登录才能看。' };
  return { ok: true, ...got, url: hit.url.href };
}
async function fetchXhs(hit) {
  const res = await getText(`https://www.xiaohongshu.com/explore/${hit.id}`, UA_DESKTOP);
  if (res.status !== 200) return { ok: false, error: `小红书页面返回 ${res.status}（常见是风控或要登录）。` };
  const got = parseXhs(res.body);
  if (!got) return { ok: false, error: '小红书这条没抓到：小红书的公开页多数要登录或有风控。请把正文手动粘到第 3 步。' };
  return { ok: true, ...got, url: hit.url.href };
}
async function fetchDouyin(hit) {
  const res = await getText(`https://www.iesdouyin.com/share/video/${hit.id}/`, UA_MOBILE);
  if (res.status !== 200) return { ok: false, error: `抖音页面返回 ${res.status}：这条可能已删或需要登录。` };
  const got = parseDouyin(res.body);
  if (!got) return { ok: false, error: '抖音这条没抓到：页面结构变了，或作品需要登录才能看。' };
  return { ok: true, ...got, url: hit.url.href };
}

// 抓一条原帖。抓不到就明说为什么，不静默。
export async function fetchOriginal(rawUrl) {
  const hit = detect(rawUrl);
  if (hit.error) return { ok: false, error: hit.error };
  if (hit.short) {
    const real = await resolveShort(hit.short);
    const again = real ? detect(real) : { error: '短链接没跳转成功' };
    if (again.error) return { ok: false, error: again.error };
    Object.assign(hit, again);
  }
  try {
    const got = hit.platform === 'weibo' ? await fetchWeibo(hit)
      : hit.platform === 'x' ? await fetchX(hit)
        : hit.platform === 'bilibili' ? await fetchBilibili(hit)
          : hit.platform === 'xhs' ? await fetchXhs(hit)
            : await fetchDouyin(hit);
    return { ...got, fetchedAt: new Date().toISOString() };
  } catch (e) {
    return { ok: false, error: `抓取失败：${e && e.message ? e.message : e}` };
  }
}

// ---------- 数据分析（用麦田已有的 metrics / episodes，不新造数据、不新加采集） ----------
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOffset = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localDay(d); };
const epShort = (name) => String(name || '').split(/[｜|]/)[0].trim();
const METRIC_COLS = 'day, episode_id, platform, views, likes, comments, favorites, shares';

function sumByPlatform(rows) {
  const by = new Map();
  for (const row of rows) {
    const p = by.get(row.platform) || { platform: row.platform, views: 0, likes: 0, comments: 0, favorites: 0, shares: 0, days: new Map() };
    p.views += row.views || 0; p.likes += row.likes || 0; p.comments += row.comments || 0;
    p.favorites += row.favorites || 0; p.shares += row.shares || 0;
    p.days.set(row.day, (p.days.get(row.day) || 0) + (row.views || 0));
    by.set(row.platform, p);
  }
  return [...by.values()].map((p) => {
    const days = [...p.days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const last = days[days.length - 1], prev = days[days.length - 2];
    const delta = last && prev && prev[1] ? Math.round(((last[1] - prev[1]) / prev[1]) * 1000) / 10 : null;
    const third = p.favorites ? { label: '收藏', value: p.favorites } : { label: '转发', value: p.shares };
    return { platform: p.platform, name: NAMES[p.platform] || p.platform, views: p.views, likes: p.likes, comments: p.comments,
      favorites: p.favorites, shares: p.shares, third, delta, day: last ? last[0] : '' };
  }).filter((p) => p.views > 0).sort((a, b) => b.views - a.views);
}

// 最新一期（有数据的），用来排「这一期哪条最好」
function latestEpisodeWithData() {
  const eps = episodes();
  const withData = eps.filter((e) => db.prepare('SELECT 1 FROM metrics WHERE episode_id=? LIMIT 1').get(e.id));
  return withData[0] || eps[0] || null;
}

export function analytics(range = '7', platform = '') {
  const r = ['7', '30', 'episode'].includes(String(range)) ? String(range) : '7';
  const only = String(platform || '').trim();
  const today = localDay(new Date());
  let rows = [];
  if (r === 'episode') {
    const ep = latestEpisodeWithData();
    if (ep) rows = db.prepare(`SELECT ${METRIC_COLS} FROM metrics WHERE episode_id=? ORDER BY day`).all(ep.id);
  } else {
    const days = r === '30' ? 30 : 7;
    rows = db.prepare(`SELECT ${METRIC_COLS} FROM metrics WHERE day >= ? ORDER BY day`).all(dayOffset(-(days - 1)));
  }
  const platforms = sumByPlatform(rows);
  // 趋势：近 30 天合计（跟范围切换无关）；指定平台时只看那家
  const trendRows = db.prepare(`SELECT ${METRIC_COLS} FROM metrics WHERE day >= ? ORDER BY day`).all(dayOffset(-29));
  const trend = [];
  for (let i = 29; i >= 0; i--) {
    const day = dayOffset(-i);
    trend.push({ day, views: trendRows.filter((x) => x.day === day && (!only || x.platform === only)).reduce((s, x) => s + (x.views || 0), 0) });
  }
  // 哪条最好：最近 30 天里各条作品（期 × 平台）按最新一天的阅读/播放排前 3
  const ep = latestEpisodeWithData();
  const names = new Map(episodes().map((e) => [e.id, epShort(e.name)]));
  const recent = db.prepare(`SELECT ${METRIC_COLS} FROM metrics WHERE day >= ? ORDER BY day`).all(dayOffset(-29));
  const best = new Map();
  for (const row of recent) {
    const key = `${row.episode_id}|${row.platform}`;
    const cur = best.get(key);
    if (!cur || row.day > cur.day) best.set(key, { episode_id: row.episode_id, platform: row.platform, day: row.day, views: row.views || 0 });
  }
  const top = [...best.values()].map((v) => ({ title: names.get(v.episode_id) || '', platform: v.platform, name: NAMES[v.platform] || v.platform, views: v.views }))
    .sort((a, b) => b.views - a.views).slice(0, 3);
  return { range: r, today, platforms, trend, top, episode: ep ? { id: ep.id, name: epShort(ep.name) } : null };
}

// ---------- 草稿 ----------
const idOf = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const nowIso = () => new Date().toISOString();
const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';

// 存草稿。字段不认识的丢掉，平台只留工作台认识的。
// mode：repost（转载原帖）/ original（原创）。原创没有原帖链接，也没有「附原帖地址」。
export function saveDraft(input) {
  if (!input || typeof input !== 'object') throw Object.assign(new Error('草稿内容不对'), { status: 400 });
  // id 只用来改已有的草稿；不能自己指定一个没存过的主键
  const wanted = typeof input.id === 'string' && /^wb_[0-9a-f]{12}$/.test(input.id) ? input.id : '';
  const id = wanted && db.prepare('SELECT 1 FROM workbench_drafts WHERE id=?').get(wanted) ? wanted : idOf('wb');
  const platforms = (Array.isArray(input.platforms) ? input.platforms : []).filter(p => platformOf(p));
  const mode = input.mode === 'original' ? 'original' : 'repost';
  const pic = input.picture && typeof input.picture === 'object' ? input.picture : {};
  // 附件只认本机 uploads 里真存着的文件，别让草稿指向别的文件
  const one = (u) => (u && typeof u === 'object' && typeof u.name === 'string' && uploadPath(u.file)
    ? { name: str(u.name, 120), file: str(u.file, 200), size: Number(u.size) || 0, type: str(u.type, 60) } : null);
  const uploads = (Array.isArray(pic.uploads) ? pic.uploads : []).map(one).filter(Boolean).slice(0, 20);
  if (!uploads.length && pic.upload) uploads.push(one(pic.upload));
  const text = str(input.text, 20000);
  const payload = {
    id,
    mode,
    url: mode === 'original' ? '' : str(input.url, 500),
    title: str(input.title, 200) || (mode === 'original' ? text.split('\n').map(l => l.trim()).find(Boolean) || '' : '').slice(0, 200),
    text,
    platforms,
    appendLink: mode === 'original' ? false : input.appendLink !== false,
    aiImprove: input.aiImprove === true,
    contentType: ['text', 'image', 'video'].includes(input.contentType) ? input.contentType : 'text',
    picture: {
      mode: ['auto', 'upload', 'none', 'images', 'video'].includes(pic.mode) ? pic.mode : (mode === 'original' ? 'none' : 'auto'),
      images: (Array.isArray(pic.images) ? pic.images : []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u)).slice(0, 20),
      uploads,
    },
    source: input.source && typeof input.source === 'object' ? {
      platform: str(input.source.platform, 30), author: str(input.source.author, 60),
      fetchedAt: str(input.source.fetchedAt, 40), url: str(input.source.url, 500),
    } : null,
    updatedAt: nowIso(),
  };
  const ts = nowIso();
  db.prepare(`INSERT INTO workbench_drafts (id, title, payload, created_at, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, payload=excluded.payload, updated_at=excluded.updated_at`)
    .run(id, payload.title, JSON.stringify(payload), ts, ts);
  return payload;
}
export const listDrafts = (n = 20) => db.prepare('SELECT id, title, payload, created_at, updated_at FROM workbench_drafts ORDER BY updated_at DESC LIMIT ?').all(n).map((r) => {
  let mode = 'repost';
  try { mode = JSON.parse(r.payload).mode === 'original' ? 'original' : 'repost'; } catch { /* 旧记录没有 mode */ }
  return { id: r.id, title: r.title, mode, created_at: r.created_at, updated_at: r.updated_at };
});
export function getDraft(id) {
  const row = db.prepare('SELECT payload FROM workbench_drafts WHERE id=?').get(String(id || ''));
  if (!row) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}

// 发布请求：工作台不自己发，只把草稿登记成一条待处理的请求，交给发布 bot 按既有通道执行。
export function createRequest(draft) {
  const id = idOf('req');
  const ts = nowIso();
  const payload = { id, draftId: draft && draft.id ? draft.id : '', draft: draft || null, status: 'pending', url: '', note: '', createdAt: ts, updatedAt: ts };
  db.prepare('INSERT INTO workbench_requests (id, draft_id, payload, status, url, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, payload.draftId, JSON.stringify(payload), 'pending', '', '', ts, ts);
  return payload;
}
// 同一份草稿已经有待发布的请求时就不再登记一条，免得重复发布
export function findPendingRequest(draftId) {
  if (!draftId) return null;
  const row = db.prepare("SELECT payload, status, url, note, updated_at FROM workbench_requests WHERE draft_id=? AND status='pending' ORDER BY created_at DESC LIMIT 1").get(String(draftId));
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload) || {}; } catch { /* 旧记录坏了就只给库里这几列 */ }
  return { ...payload, id: payload.id || String(draftId), status: row.status || 'pending', url: row.url || '', note: row.note || '' };
}
// 发布结果回写：发布 bot 发完（或失败）把请求标掉，工作台只看得到，不自己发。
export function markRequestDone(id, status, url = '', note = '') {
  const key = String(id || '');
  const row = db.prepare('SELECT payload FROM workbench_requests WHERE id=?').get(key);
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload) || {}; } catch { /* 旧记录坏了就重写一个 */ }
  const next = status === 'published' ? 'published' : 'failed';
  payload.id = payload.id || key;
  payload.status = next;
  payload.url = str(url, 500);
  payload.note = str(note, 500);
  payload.updatedAt = nowIso();
  db.prepare('UPDATE workbench_requests SET status=?, payload=?, url=?, note=?, updated_at=? WHERE id=?')
    .run(next, JSON.stringify(payload), payload.url, payload.note, payload.updatedAt, key);
  return payload;
}
export function listRequests(n = 20) {
  return db.prepare('SELECT id, draft_id, payload, status, url, note, created_at, updated_at FROM workbench_requests ORDER BY created_at DESC LIMIT ?').all(n).map((r) => {
    let draft = null;
    try { draft = JSON.parse(r.payload).draft; } catch { /* 旧记录坏了就只给摘要 */ }
    return { id: r.id, draftId: r.draft_id, status: r.status || 'pending', url: r.url || '', note: r.note || '',
      createdAt: r.created_at, updatedAt: r.updated_at || r.created_at,
      title: (draft && draft.title) || '', mode: (draft && draft.mode) || 'repost',
      platforms: (draft && draft.platforms) || [], chars: chars((draft && draft.text) || '') };
  });
}
export function getRequest(id) {
  const row = db.prepare('SELECT payload, status, url, note, updated_at FROM workbench_requests WHERE id=?').get(String(id || ''));
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload) || {}; } catch { /* 旧记录坏了就只给库里这几列 */ }
  return { ...payload, id: payload.id || String(id), status: row.status || 'pending', url: row.url || '', note: row.note || '', updatedAt: row.updated_at || '' };
}

// ---------- 本地上传 ----------
const ALLOWED = /\.(png|jpe?g|gif|webp|mp4|mov)$/i;
export const MAX_UPLOAD = 200 * 1024 * 1024;
export function saveUpload(name, buffer) {
  const safe = path.basename(String(name || 'file')).replace(/[^\w.\-一-龥]/g, '_').slice(-80);
  if (!ALLOWED.test(safe)) throw Object.assign(new Error('只支持 png / jpg / gif / webp / mp4 / mov'), { status: 400 });
  if (!buffer || !buffer.length) throw Object.assign(new Error('文件是空的'), { status: 400 });
  if (buffer.length > MAX_UPLOAD) throw Object.assign(new Error('文件超过 200MB'), { status: 413 });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const file = `${idOf('up')}_${safe}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), buffer);
  return { file, name: safe, size: buffer.length };
}
export function uploadPath(file) {
  const safe = path.basename(String(file || ''));
  if (!ALLOWED.test(safe)) return null;
  const full = path.join(UPLOAD_DIR, safe);
  return fs.existsSync(full) ? full : null;
}
