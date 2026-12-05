// 发布工作台：抓原帖的解析、草稿存取、网页接口
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await mkdtemp(path.join(os.tmpdir(), 'maitian-workbench-'));
process.env.MAITIAN_CONFIG = path.join(dir, 'config.json');
process.env.MAITIAN_DB = path.join(dir, 'test.db');
process.env.MAITIAN_WORKBENCH_DIR = path.join(dir, 'workbench');
await writeFile(process.env.MAITIAN_CONFIG, JSON.stringify({ rootPath: dir, web: { port: 0, key: 'wb-test' } }));

const wb = await import('../src/workbench.mjs');
const { db } = await import('../src/db.mjs');
const { startWeb } = await import('../src/web.mjs');

test.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

test('工作台知道自己能排哪些平台、各自的字数与形态', () => {
  const want = { weibo: '长微博', x: '280 字', bilibili: '标题+简介', xhs: '1000 字', douyin: '竖版视频', channels: '竖版视频', youtube: '长视频', instagram: '方图', threads: '500 字' };
  assert.equal(wb.PLATFORMS.length, 9);
  for (const [id, cap] of Object.entries(want)) {
    const p = wb.platformOf(id);
    assert.ok(p, `${id} 要在工作台里`);
    assert.equal(p.cap, cap);
  }
  assert.equal(wb.platformOf('x').limit, 280);
  assert.equal(wb.platformOf('xhs').limit, 1000);
  assert.equal(wb.platformOf('threads').limit, 500);
  assert.equal(wb.platformOf('weibo').limit, 0);
  assert.equal(wb.platformOf('weibo').publisher, false, '微博麦田没有发布通道，要标出来');
});

test('字数按平台的规矩算：X 汉字算两个', () => {
  assert.equal(wb.chars('  你好 world  '), 8);
  assert.equal(wb.xWeight('你好'), 4);
  assert.equal(wb.xWeight('ab'), 2);
  assert.equal(wb.countFor('x', '你好').used, 4);
  assert.equal(wb.countFor('x', 'a'.repeat(281)).over, true);
  assert.equal(wb.countFor('xhs', '字'.repeat(1001)).over, true);
  assert.equal(wb.countFor('weibo', '字'.repeat(5000)).over, false);
});

test('认链接：认得出就说是哪家，认不出就说清楚', () => {
  assert.equal(wb.detect('https://weibo.com/6173114705/Ruqxwq9BX').platform, 'weibo');
  assert.equal(wb.detect('https://weibo.com/6173114705/Ruqxwq9BX').id, 'Ruqxwq9BX');
  assert.equal(wb.detect('https://m.weibo.cn/detail/Ruqxwq9BX').id, 'Ruqxwq9BX');
  assert.equal(wb.detect('https://x.com/Someone/status/1234567890123456789').platform, 'x');
  assert.equal(wb.detect('https://x.com/Someone/status/1234567890123456789').id, '1234567890123456789');
  assert.equal(wb.detect('https://www.bilibili.com/video/BV1xx411c7mD').id, 'BV1xx411c7mD');
  assert.equal(wb.detect('https://www.xiaohongshu.com/explore/0123456789abcdef01234567').platform, 'xhs');
  assert.equal(wb.detect('https://www.douyin.com/video/7300000000000000000').platform, 'douyin');
  assert.match(wb.detect('https://example.com/post').error, /暂不支持这个站点/);
  assert.match(wb.detect('https://x.com/Someone').error, /不是单条推文/);
  assert.match(wb.detect('不是链接').error, /看不懂/);
});

test('抓微博：长微博正文、话题和配图都读出来', () => {
  const status = {
    id: '123',
    text: '看看这个 <a href="/x">#昇腾图谱#</a><br>第二行',
    longText: { longTextContent: '看看这个 #昇腾图谱#\n第二行\n第三行' },
    user: { screen_name: '老王' },
    created_at: '刚刚',
    pics: [{ large: { url: 'https://wx1.sinaimg.cn/large/1.jpg' } }],
  };
  const html = '<script>var $render_data = ' + JSON.stringify([{ status }]) + '[0] || {};</script>';
  const got = wb.parseWeibo(html);
  assert.equal(got.platform, 'weibo');
  assert.equal(got.text, '看看这个 #昇腾图谱#\n第二行\n第三行');
  assert.deepEqual(got.images, ['https://wx1.sinaimg.cn/large/1.jpg']);
  assert.equal(got.author, '老王');
  assert.equal(wb.parseWeibo('<html>没有数据</html>'), null);
});

test('抓 B站：标题、简介、封面和作者', () => {
  const html = `<script>window.__INITIAL_STATE__={"videoData":{"bvid":"BV1xx","title":"昇腾产业链","desc":"30 只标的","pic":"//i2.hdslb.com/cover.jpg","owner":{"name":"麦田"},"pubdate":1700000000},"other":undefined};</script>`;
  const got = wb.parseBilibili(html);
  assert.equal(got.title, '昇腾产业链');
  assert.equal(got.text, '30 只标的');
  assert.deepEqual(got.images, ['https://i2.hdslb.com/cover.jpg']);
  assert.equal(got.author, '麦田');
  assert.equal(wb.parseBilibili('<html>404</html>'), null);
});

test('抓 X：syndication 与 oEmbed 两条路都认', () => {
  const syn = wb.parseSyndication(JSON.stringify({ id_str: '99', text: 'hello &amp; hi', user: { name: 'Someone' }, photos: [{ url: 'https://pbs.twimg.com/1.jpg' }] }));
  assert.equal(syn.text, 'hello & hi');
  assert.deepEqual(syn.images, ['https://pbs.twimg.com/1.jpg']);
  const oe = wb.parseOEmbed(JSON.stringify({ html: '<blockquote>这是推文</blockquote>', author_name: 'Someone' }));
  assert.equal(oe.text, '这是推文');
  assert.equal(wb.parseSyndication('not json'), null);
});

test('抓小红书和抖音：读不到就返回空，不假装抓到', () => {
  const xhs = `<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"abc":{"note":{"noteId":"abc","title":"笔记","desc":"正文","imageList":[{"urlDefault":"https://sns/1.jpg"}],"user":{"nickname":"小红薯"}}}}}};</script>`;
  const got = wb.parseXhs(xhs);
  assert.equal(got.text, '正文');
  assert.deepEqual(got.images, ['https://sns/1.jpg']);
  assert.equal(wb.parseXhs('<script>window.__INITIAL_STATE__=undefined</script>'), null);
  const dy = `<script>window._ROUTER_DATA = {"loaderData":{"video_(x)/page":{"videoInfoRes":{"item_list":[{"aweme_id":"730","desc":"抖音正文","author":{"nickname":"小王"},"video":{"cover":{"url_list":["https://dy/1.jpg"]}}}]}}}};</script>`;
  const d = wb.parseDouyin(dy);
  assert.equal(d.text, '抖音正文');
  assert.deepEqual(d.images, ['https://dy/1.jpg']);
  assert.equal(wb.parseDouyin('<html></html>'), null);
});

test('抓不动的时候给的是人话，不是静默失败', async () => {
  const bad = await wb.fetchOriginal('https://example.com/post');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /微博 \/ X \/ B站 \/ 小红书 \/ 抖音/);
  const empty = await wb.fetchOriginal('');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /链接/);
});

test('草稿能存能取，发布请求只登记不自己发', () => {
  const draft = wb.saveDraft({ url: 'https://weibo.com/a/b', title: '标题', text: '正文', platforms: ['weibo', 'x', '不存在的平台'], appendLink: true, aiImprove: true, picture: { mode: 'auto', images: ['https://x/1.jpg'] } });
  assert.match(draft.id, /^wb_[0-9a-f]{12}$/);
  assert.deepEqual(draft.platforms, ['weibo', 'x'], '不认识的平台要丢掉');
  assert.equal(draft.aiImprove, true);
  const back = wb.getDraft(draft.id);
  assert.equal(back.text, '正文');
  assert.equal(wb.listDrafts().length, 1);
  const req = wb.createRequest(back);
  assert.equal(req.status, 'pending');
  assert.equal(req.draftId, draft.id);
  assert.equal(wb.listRequests()[0].id, req.id);
  assert.deepEqual(wb.listRequests()[0].platforms, ['weibo', 'x']);
  assert.equal(wb.getRequest(req.id).draft.text, '正文');
  assert.equal(wb.getRequest('req_000000000000'), null);
  assert.equal(wb.getDraft('wb_000000000000'), null);
});

test('上传只收图片和视频，存到本机 data/workbench/uploads', () => {
  const file = wb.saveUpload('封面.PNG', Buffer.from('abc'));
  assert.match(file.file, /^up_[0-9a-f]{12}_/);
  assert.ok(wb.uploadPath(file.file));
  assert.equal(wb.uploadPath('../etc/passwd'), null);
  assert.throws(() => wb.saveUpload('evil.sh', Buffer.from('x')), /只支持/);
  assert.throws(() => wb.saveUpload('a.png', Buffer.alloc(0)), /空的/);
});

test('原创草稿：没有原帖链接，标题从正文第一行来，附件按内容类型记', () => {
  const draft = wb.saveDraft({ mode: 'original', text: '我自己写的第一行\n第二行', platforms: ['x', 'bilibili'], aiImprove: false,
    contentType: 'image', picture: { mode: 'images', uploads: [{ name: '1.png', file: 'up_1.png', size: 12, type: 'image/png' }, { name: '2.png', file: 'up_2.png', size: 8, type: 'image/png' }] } });
  assert.equal(draft.mode, 'original');
  assert.equal(draft.url, '', '原创没有原帖链接');
  assert.equal(draft.appendLink, false, '原创没有「附原帖地址」');
  assert.equal(draft.title, '我自己写的第一行');
  assert.equal(draft.contentType, 'image');
  assert.equal(draft.picture.uploads.length, 2, '图片可以多张');
  assert.deepEqual(draft.picture.uploads.map((u) => u.file), ['up_1.png', 'up_2.png']);
  const back = wb.getDraft(draft.id);
  assert.equal(back.mode, 'original');
  assert.equal(back.contentType, 'image');
  assert.equal(wb.listDrafts().find((d) => d.id === draft.id).mode, 'original');
  const req = wb.createRequest(back);
  assert.equal(req.draft.mode, 'original');
  assert.equal(wb.listRequests()[0].id, req.id);
});

test('转载草稿也能带自己加的文件（配图改用我加的文件）', () => {
  const draft = wb.saveDraft({ mode: 'repost', url: 'https://weibo.com/a/b', title: '标题', text: '正文', platforms: ['weibo'],
    picture: { mode: 'upload', images: [], uploads: [{ name: '1.png', file: 'up_1.png', size: 10, type: 'image/png' }, { name: '2.png', file: 'up_2.png', size: 20, type: 'image/png' }] } });
  assert.equal(draft.picture.mode, 'upload');
  assert.equal(draft.picture.uploads.length, 2, '图片可以多张');
  assert.equal(wb.getDraft(draft.id).picture.uploads[1].file, 'up_2.png');
});

test('原创的附件类型只能按内容类型来，别的值要丢掉', () => {
  const draft = wb.saveDraft({ mode: 'original', text: '正文', platforms: ['x'], contentType: '瞎写的类型',
    picture: { mode: '瞎写的', uploads: [{ name: 'a.png', file: 'up_a.png' }, { name: 'b.png', file: 'up_b.png' }] } });
  assert.equal(draft.contentType, 'text');
  assert.equal(draft.picture.mode, 'none', '看不懂的附件方式按不上传算');
  assert.equal(draft.picture.uploads.length, 2);
});

test('发布结果回写：请求能从待发布改成已发布/失败，并记下链接', () => {
  const draft = wb.saveDraft({ mode: 'repost', url: 'https://weibo.com/a/b', title: '要发的稿子', text: '正文', platforms: ['weibo'] });
  const req = wb.createRequest(draft);
  assert.equal(req.status, 'pending');
  assert.equal(wb.listRequests().find((r) => r.id === req.id).status, 'pending');
  const done = wb.markRequestDone(req.id, 'published', 'https://weibo.com/1234/AbCd', '发完了');
  assert.equal(done.status, 'published');
  assert.equal(done.url, 'https://weibo.com/1234/AbCd');
  assert.equal(done.note, '发完了');
  const row = wb.listRequests().find((r) => r.id === req.id);
  assert.equal(row.status, 'published');
  assert.equal(row.url, 'https://weibo.com/1234/AbCd');
  assert.equal(row.note, '发完了');
  assert.equal(wb.getRequest(req.id).status, 'published');
  const bad = wb.markRequestDone(req.id, '随便写的状态', 'https://x/1');
  assert.equal(bad.status, 'failed', '只认 published 和 failed，其他当失败');
  assert.equal(wb.markRequestDone('req_000000000000', 'published'), null, '没有这条请求就返回空');
});

test('网页接口：页面能开，草稿和发布请求走通，越权和不认的请求被挡住', async () => {
  const server = startWeb();
  await once(server, 'listening');
  const host = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: 'mt_key=wb-test' };
  test.after(async () => { await new Promise((r) => server.close(r)); });

  const page = await fetch(host + '/workbench', { headers });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /每日发布会（orca版）/);
  assert.match(html, /<title>每日发布会（orca版）<\/title>/);
  assert.match(html, /id="wb-url"/);
  assert.match(html, /id="wb-clear-url"/);
  assert.match(html, /id="wb-clear-text"/);
  assert.match(html, /type="radio" name="wb-pic"/);
  assert.match(html, /id="wb-ai"/);
  assert.match(html, /id="wb-append"/);
  assert.match(html, /id="wb-publish" disabled/);
  assert.match(html, /接口还没接入/);
  assert.match(html, /工作台不自己对外发布/);
  // 发布请求列表：状态和链接
  assert.match(html, /id="wb-requests"/);
  assert.match(html, /id="wb-request-list"/);
  assert.match(html, /待发布/);
  assert.match(html, /已发布/);
  // 顶部两个 tab：转载原帖 / 原创
  assert.match(html, /name="wb-mode" id="wb-mode-repost"/);
  assert.match(html, /name="wb-mode" id="wb-mode-original"/);
  assert.match(html, /for="wb-mode-repost">转载原帖/);
  assert.match(html, /for="wb-mode-original">原创/);
  // 原创面板：内容类型 / 平台 / 正文 / 已选文件
  const orig = html.slice(html.indexOf('id="wb-panel-original"'));
  assert.match(orig, /name="wb-type" value="text"/);
  assert.match(orig, /name="wb-type" value="image"/);
  assert.match(orig, /name="wb-type" value="video"/);
  assert.match(orig, /id="wb-chips-original"/);
  assert.match(orig, /id="wb-text-original"/);
  assert.match(orig, /id="wb-clear-text-original"/);
  assert.match(orig, /id="wb-files-original"/);
  assert.doesNotMatch(orig, /name="wb-media"/, '第 4 步不再让人先选单选再找按钮');
  assert.doesNotMatch(orig, /id="wb-append"/, '「附原帖地址」只属于转载面板');
  // 正文下面就有两个显眼的加文件按钮（两个面板都有）
  assert.match(html, /id="wb-add-image-repost"[^>]*>＋ 添加图片/);
  assert.match(html, /id="wb-add-video-repost"[^>]*>＋ 添加视频/);
  assert.match(html, /id="wb-add-image-original"[^>]*>＋ 添加图片/);
  assert.match(html, /id="wb-add-video-original"[^>]*>＋ 添加视频/);
  assert.match(html, /id="wb-thumbs-repost"/);
  assert.match(html, /id="wb-thumbs-original"/);
  assert.match(html, /id="wb-file-image-original"[^>]*multiple/);
  assert.doesNotMatch(html, /id="wb-file-video-original"[^>]*multiple/, '视频只能一个');

  assert.equal((await fetch(host + '/workbench')).status, 401, '没口令不许进');

  const meta = await (await fetch(host + '/api/workbench/meta', { headers })).json();
  assert.equal(meta.platforms.length, 9);
  assert.equal(meta.platforms.find((p) => p.id === 'x').cap, '280 字');

  const post = (path, body, extra = {}) => fetch(host + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
  assert.equal((await post('/api/workbench/draft', { text: 'x' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(host + '/api/workbench/draft', { method: 'POST', headers: { ...headers, 'content-type': 'text/plain' }, body: '{}' })).status, 415);

  const saved = await (await post('/api/workbench/draft', { url: 'https://weibo.com/a/b', title: '标题', text: '正文', platforms: ['weibo'], picture: { mode: 'auto' } })).json();
  assert.equal(saved.ok, true);
  const drafts = await (await fetch(host + '/api/workbench/drafts', { headers })).json();
  assert.ok(drafts.drafts.some((d) => d.id === saved.id), '刚存的草稿要能在列表里看到');
  const one = await (await fetch(host + '/api/workbench/draft?id=' + saved.id, { headers })).json();
  assert.equal(one.text, '正文');

  assert.equal((await post('/api/workbench/request', { draft: { text: '正文', platforms: [] } })).status, 400);
  assert.equal((await post('/api/workbench/request', { draft: { text: '  ', platforms: ['weibo'] } })).status, 400);
  const req = await (await post('/api/workbench/request', { draft: { url: 'https://weibo.com/a/b', text: '正文', platforms: ['weibo', 'x'] } })).json();
  assert.equal(req.ok, true);
  assert.match(req.message, /不自己对外发布/);
  assert.ok((await (await fetch(host + '/api/workbench/requests', { headers })).json()).requests.some((r) => r.id === req.id));
  const one2 = await (await fetch(host + '/api/workbench/request?id=' + req.id, { headers })).json();
  assert.equal(one2.draft.text, '正文');
  assert.equal((await fetch(host + '/api/workbench/request?id=req_x', { headers })).status, 404);

  const ai = await post('/api/workbench/ai', { text: '正文' });
  assert.equal(ai.status, 501);
  assert.match((await ai.json()).error, /还没接入/);

  // 原创草稿和原创发布请求
  const origSaved = await (await post('/api/workbench/draft', { mode: 'original', text: '我自己写的', platforms: ['x'], contentType: 'text', picture: { mode: 'none', uploads: [] } })).json();
  assert.equal(origSaved.ok, true);
  const origDraft = await (await fetch(host + '/api/workbench/draft?id=' + origSaved.id, { headers })).json();
  assert.equal(origDraft.mode, 'original');
  assert.equal(origDraft.appendLink, false);
  const origReq = await (await post('/api/workbench/request', { draft: { mode: 'original', text: '我自己写的', platforms: ['x'], contentType: 'text' } })).json();
  assert.equal(origReq.ok, true);
  const reqRow = await (await fetch(host + '/api/workbench/request?id=' + origReq.id, { headers })).json();
  assert.equal(reqRow.draft.mode, 'original');

  // 发布结果回写
  assert.equal((await post('/api/workbench/request-done', {})).status, 400);
  assert.equal((await post('/api/workbench/request-done', { id: origReq.id, status: '乱写的' })).status, 400);
  assert.equal((await post('/api/workbench/request-done', { id: origReq.id, status: 'published', url: '不是链接' })).status, 400);
  assert.equal((await post('/api/workbench/request-done', { id: 'req_000000000000', status: 'published' })).status, 404);
  assert.equal((await fetch(host + '/api/workbench/request-done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"id":"x","status":"published"}' })).status, 401, '没口令不许回写');
  const done = await (await post('/api/workbench/request-done', { id: origReq.id, status: 'published', url: 'https://x.com/a/status/1', note: '发完了' })).json();
  assert.equal(done.ok, true);
  assert.equal(done.status, 'published');
  assert.equal(done.url, 'https://x.com/a/status/1');
  const list = await (await fetch(host + '/api/workbench/requests', { headers })).json();
  const row = list.requests.find((r) => r.id === origReq.id);
  assert.equal(row.status, 'published');
  assert.equal(row.url, 'https://x.com/a/status/1');
  assert.equal(row.note, '发完了');
  const failed = await (await post('/api/workbench/request-done', { id: origReq.id, status: 'failed', note: '审核没过' })).json();
  assert.equal(failed.status, 'failed');
  assert.equal((await (await fetch(host + '/api/workbench/requests', { headers })).json()).requests.find((r) => r.id === origReq.id).note, '审核没过');

  const bad = await (await post('/api/workbench/fetch', { url: 'https://example.com/x' })).json();
  assert.equal(bad.ok, false);
  assert.match(bad.error, /暂不支持/);

  const up = await fetch(host + '/api/workbench/upload?name=%E5%B0%81%E9%9D%A2.png', { method: 'POST', headers, body: Buffer.from('png') });
  const file = await up.json();
  assert.equal(file.ok, true);
  assert.equal((await fetch(host + file.url, { headers })).status, 200);
  assert.equal((await fetch(host + '/workbench-file/../config.json', { headers })).status, 404);
});
