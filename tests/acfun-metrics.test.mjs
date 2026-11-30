import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'maitian-acfun-metrics-'));
process.env.MAITIAN_CONFIG = path.join(tmp, 'config.json');
process.env.MAITIAN_DB = ':memory:';
writeFileSync(process.env.MAITIAN_CONFIG, '{}');
test.after(() => rmSync(tmp, {recursive:true, force:true}));
const { acfunPage, walkAcfunPages } = await import('../src/account-acfun.mjs');
const { accountTargets } = await import('../src/account-targets.mjs');
const listUrl = 'https://member.acfun.cn/video-history';
const fanUrl = 'https://member.acfun.cn/video-data-center';
const url = 'https://www.acfun.cn/v/ac123';
const box = (text, children = {}, extra = {}) => ({
  innerText:text, getClientRects:()=>[1], querySelector:s=>children[s] || null,
  querySelectorAll:s=>children[s] || [], ...extra,
});
const card = (fields = {}) => box('某作品', {
  '.c-content-title':box('某作品',{}, {href:url}),
  '.views':box('1.2万播放'), '.comments':box('0 评论'), '.danmakuSize':box('3 弹幕'),
  '.time':box('2026-11-08'), ...fields,
});
const list = rows => box('', {
  '.c-content-list':box(''), '.c-content-list .c-content-item':rows,
  '.pager__btn__next':box('',{}, {classList:{contains:()=>true}}),
});

test('A站按作品 ID 读取列表和公开页，零值不丢，未知数值不补零', () => {
  const page = acfunPage(list([card()]), new URL(listUrl), 'list');
  assert.deepEqual(page.rows,[{id:'ac123',title:'某作品',url,publishedAt:'2026-11-08',views:12000,comments:0,extra:{弹幕:3}}]);
  const detail = box('', {'.likeCount':[box('0')], '.collectionCount':[box('--')], '.bananaCount':[box('12')]});
  assert.deepEqual(acfunPage(detail,new URL(url),'detail',url), {likes:0,extra:{投蕉:12}});
  assert.equal(acfunPage(detail,new URL('https://www.acfun.cn/v/ac456'),'detail',url),null);
  assert.equal(acfunPage(list([card({'.c-content-title':box('某作品',{}, {href:'https://example.org/v/ac123'})})]), new URL(listUrl),'list').complete,false);
});

test('A站明确标记审核中、退回或私密的作品不进入公开作品统计', () => {
  for (const status of ['审核中','已退回','仅自己可见']) {
    const item=card(); item.innerText='某作品\n'+status;
    const result=acfunPage(list([item]),new URL(listUrl),'list');
    assert.deepEqual(result.rows,[]);
    assert.equal(result.complete,true);
  }
});

test('A站只接收明确粉丝总量，忽略增量和冲突值', () => {
  const tile=(label,value)=>box('',{'.dc-piece-item-tip':box(label),'.dc-piece-item-count':box(value)});
  const fans=(tiles)=>acfunPage(box('',{'.dc-piece-item,.tile,.tab-item':tiles}),new URL(fanUrl),'fans');
  assert.equal(fans([tile('净增粉丝量','13')]),null);
  assert.deepEqual(fans([tile('净增粉丝量','13'),tile('粉丝总数','0')]),{total:0,history:[]});
  assert.equal(fans([tile('粉丝总数','3'),tile('粉丝总量','4')]),null);
});

test('A站等待分页实际变化；空列表需要明示，卡住不能保存部分结果', async () => {
  const a=acfunPage(list([card()]),new URL(listUrl),'list');
  const b={...a,rows:[{...a.rows[0],id:'ac456',url:'https://www.acfun.cn/v/ac456'}]};
  const walk=async pages=>{
    let i=0,clicks=0;
    const rows=await walkAcfunPages({read:async()=>pages[Math.min(i++,pages.length-1)],advance:async()=>{clicks++;},wait:async()=>{},attempts:7});
    return {rows,clicks};
  };
  const first={...a,next:true};
  const result=await walk([first,first,b]);
  assert.deepEqual(result.rows.map(v=>v.id),['ac123','ac456']);
  assert.equal(result.clicks,1);
  await assert.rejects(walk([first]), /完整/);
  await assert.rejects(walk([{...a,empty:false,rows:[]}]), /完整/);
  await assert.rejects(walk([first,{...a,empty:true,rows:[]}]), /完整/);
  assert.deepEqual((await walk([{...a,rows:[],empty:true}])).rows,[]);
});

test('无分页控件的单页只在加载完成且总数可核对时结束', async () => {
  const document = list([card()]);
  const page = data => acfunPage({
    ...document,
    querySelector:s=>s==='.pager__btn__next' ? null : s==='.c-content-body' ? {__vue__:{$data:data}} : document.querySelector(s)
  }, new URL(listUrl),'list');
  const ready=page({totalCount:1,isLoading:false});
  assert.equal(ready.pager,false);
  const wait=async()=>{};
  const advance=async()=>assert.fail('不应翻页');
  const a=await walkAcfunPages({read:async()=>ready,wait,advance,attempts:3});
  assert.deepEqual(a.map(r=>r.id),['ac123']);
  for(const data of [{isLoading:false},{totalCount:2,isLoading:false},{totalCount:1,isLoading:true}]){
    const incomplete=page(data);
    await assert.rejects(walkAcfunPages({read:async()=>incomplete,wait,advance,attempts:3}),/完整/);
  }
});

test('分页控件晚出现时继续遍历，不把第一页当全量', async () => {
  const row={id:'ac123'}, next={id:'ac456'};
  const first={rows:[row],complete:true,total:2};
  const snapshots=[first,{...first,pager:true,next:true},{rows:[next],complete:true,pager:true,next:false,total:2}];
  let advances=0;
  const rows=await walkAcfunPages({read:async()=>snapshots.shift(),advance:async()=>{advances++},wait:async()=>{},attempts:3});
  assert.deepEqual(rows,[row,next]);
  assert.equal(advances,1);
  const single=await walkAcfunPages({read:async()=>first,advance:async()=>assert.fail(),wait:async()=>{},attempts:1},row.id);
  assert.deepEqual(single,row);
});

test('账号采集只有明确启用且未停用时才包含 A站', () => {
  const has=cfg=>accountTargets(cfg).some(t=>t.id==='acfun');
  assert.equal(has({}),false);
  assert.equal(has({batches:[['acfun']]}),true);
  assert.equal(has({batches:[['acfun']],disabled:['acfun']}),false);
});
