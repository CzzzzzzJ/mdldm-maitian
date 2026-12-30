// 评论直达：在专用 Chrome 里打开那个平台的创作者后台评论管理，定位并高亮这条评论；
// 急需回复的再点开它的回复框。只打开、不填字、不发送——发不发、怎么回，都是人在页面上自己决定。
// 定位脚本在麦田发布助手（插件）的 lib/comment-nav.js 里，麦田和插件共用一份。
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

async function loadNav() {
  const file = path.join(pluginDir(), 'lib', 'comment-nav.js');
  if (!fs.existsSync(file)) { const p = pluginInfo(); throw new Error(`麦田发布助手 ${p.version || ''} 还没有评论直达，等插件更新`); }
  return import(pathToFileURL(file).href);
}

export async function openComment(key, { reply = false, log = console.log } = {}) {
  const t = commentTarget(key);
  const nav = await loadNav();
  const plan = nav.commentNavPlan(t.platform, { commentId: t.id, parentId: t.parentId, workUrl: t.workUrl, channelsKey: t.channelsKey, text: t.text, reply, color: reply ? '#ff9f0a' : '#ff3b4f' });
  const drv = await import('./driver.mjs');
  await drv.ensure();
  const tab = await drv.openTab(plan.url);
  log(`已在专用 Chrome 打开${NAMES[t.platform]}后台评论管理，正在找「${String(t.text).slice(0, 20)}」…`);
  await drv.sleep(plan.wait);
  let r;
  try { r = await drv.evaluate(tab, plan.script, 180000); } catch (e) { r = { error: String(e.message || e).slice(0, 160) }; }
  await drv.focusTab(tab);
  r = r || {};
  if (r.error) { log(`${NAMES[t.platform]}：${r.error}。页面留着，可以在里面自己找`); return { ...r, platform: t.platform }; }
  const msg = r.noReply ? '已定位并高亮（小红书后台不能回复，要回去 App 里回）'
    : plan.reply ? (r.replyOpened ? '已定位并点开回复框，光标在输入框里，自己写、自己点发送' : `已定位并高亮${r.note ? '，' + r.note : '，回复框没打开，自己点一下「回复」'}`)
    : '已定位并高亮，删除或屏蔽请在页面上自己点';
  log(`${NAMES[t.platform]}：${msg}`);
  return { ...r, platform: t.platform, message: msg };
}
