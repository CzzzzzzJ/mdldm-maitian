// 评论直达：在专用 Chrome 里打开那个平台的创作者后台评论管理，定位并高亮这条评论；
// 急需回复的再点开它的回复框。只打开、不填字、不发送——发不发、怎么回，都是人在页面上自己决定。
// 定位脚本在麦田发布助手（插件）的 lib/comment-nav.js 里，麦田和插件共用一份。
// 要快：麦田网页进程里直接跑（不另起进程），每个平台复用上一次开的那个后台页面，页面一有 body 就开始找，没有固定等待。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { db, getTasks, getEpisode, NAMES } from './db.mjs';
import { pluginDir, pluginInfo } from './plugin.mjs';
import { channelsKey } from './comments.mjs';
import { COMMENT_KEY } from './comment-key.mjs';
export { COMMENT_KEY };

// 准备好打开一条评论需要的信息（不碰浏览器，便于测试）
export function commentTarget(key) {
  const m = COMMENT_KEY.exec(String(key || '')); if (!m) throw new Error('评论编号格式不对');
  const [, platform, id] = m;
  const r = db.prepare('SELECT * FROM comments WHERE platform=? AND id=?').get(platform, id);
  if (!r) throw new Error('麦田里没有这条评论，先重新采一次评论');
  const ep = getEpisode(r.episode_id);
  const task = getTasks(r.episode_id).find(t => t.platform === platform) || {};
  let key2 = '';
  if (platform === 'channels' && ep) { try { key2 = channelsKey(JSON.parse(fs.readFileSync(path.join(ep.dir, 'publish.json'), 'utf8')).platforms.channels); } catch {} }
  return { platform, id, parentId: r.parent_id, user: r.user, text: r.text, episode: r.episode_id, workUrl: task.url || '', channelsKey: key2 };
}

// 插件更新后不用重启麦田：按文件修改时间重新加载
async function loadNav() {
  const file = path.join(pluginDir(), 'lib', 'comment-nav.js');
  if (!fs.existsSync(file)) { const p = pluginInfo(); throw new Error(`麦田发布助手 ${p.version || ''} 还没有评论直达，等插件更新`); }
  return import(pathToFileURL(file).href + '?v=' + fs.statSync(file).mtimeMs);
}

const tabs = new Map();   // 平台 → 上次评论直达开的标签页（同一进程里复用）
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const origin = (u) => { try { return new URL(u).origin + new URL(u).pathname; } catch { return ''; } };

export async function openComment(key, { reply = false, log = () => {} } = {}) {
  const T0 = Date.now(), ms = () => Date.now() - T0;
  const t = commentTarget(key);
  const nav = await loadNav();
  const plan = nav.commentNavPlan(t.platform, { commentId: t.id, parentId: t.parentId, workUrl: t.workUrl, channelsKey: t.channelsKey, text: t.text, reply, color: reply ? '#ff9f0a' : '#ff3b4f' });
  const drv = await import('./driver.mjs');
  await drv.ensure();
  // 复用：抖音、视频号已经停在评论管理页就不刷新，直接换作品；其他平台在原页面里跳到新地址
  let tab = tabs.get(t.platform), href = null;
  if (tab != null) href = await drv.evaluate(tab, 'location.href', 2000).catch(() => null);
  let fresh = true;
  if (href && plan.reuse && origin(href) === origin(plan.url)) { fresh = false; await drv.focusTab(tab); }
  else if (href) { await drv.evaluate(tab, `window.__maitianOld = 1; location.href = ${JSON.stringify(plan.url)}; 1`, 2000).catch(() => {}); await drv.focusTab(tab); }
  else { tab = await drv.openTab(plan.url); tabs.set(t.platform, tab); }
  const shown = ms();
  // 新页面一有 body 就开始执行（旧页面上的标记 __maitianOld 消失才算换好了）
  if (fresh) for (let i = 0; i < 300; i++) { const ok = await drv.evaluate(tab, "!window.__maitianOld && location.href.startsWith('http') && !!document.body", 1000).catch(() => false); if (ok) break; await sleep(50); }
  let r;
  for (let k = 0; k < 4; k++) {
    try { r = await drv.evaluate(tab, plan.script, 60000); break; }
    catch (e) { if (!/context|navigat|Target closed/i.test(String(e.message)) || k === 3) { r = { error: String(e.message || e).slice(0, 160) }; break; } await sleep(150); }
  }
  r = r || {};
  const cost = (ms() / 1000).toFixed(1);
  if (r.error) { const m = `${NAMES[t.platform]}：${r.error}`; log(m); return { ...r, platform: t.platform, message: m, shownMs: shown, ms: ms() }; }
  const msg = r.noReply ? '已定位并高亮（小红书后台不能回复，要去 App 里回）'
    : plan.reply ? (r.replyOpened ? '已定位并点开回复框，自己写、自己点发送' : `已定位并高亮${r.note ? '，' + r.note : '，回复框没打开，自己点一下「回复」'}`)
    : '已定位并高亮，删除或屏蔽在页面上自己点';
  const m = `${NAMES[t.platform]}：${msg}（${cost} 秒）`; log(m);
  return { ...r, platform: t.platform, message: m, shownMs: shown, ms: ms() };
}
