import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function fixture(t, batches) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-acfun-'));
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true}));
  const config = path.join(tmp,'config.json'), db = path.join(tmp,'hub.db');
  const profile = path.join(tmp,'test-profile');
  fs.writeFileSync(config, JSON.stringify({ rootPath:tmp, plugin:'local', pluginDir:tmp, chromeProfile:profile, batches, auto:['acfun'], manual:[] }));
  fs.mkdirSync(path.join(tmp,'lib'));
  fs.writeFileSync(path.join(tmp,'lib','publish.js'),'export const ADAPTERS = {};');
  fs.writeFileSync(path.join(tmp,'lib','cdp.js'),'export {};');
  fs.writeFileSync(path.join(tmp,'lib','bundle.js'),'export const PLATFORMS={}; export const len=s=>s?.length||0; export const validate=()=>({errors:[],warnings:[]});');
  const cli = (name,...args) => {
    const entry=fileURLToPath(new URL('../src/'+name+'.mjs',import.meta.url));
    const proc=spawnSync(process.execPath,[entry,...args],{ encoding:'utf8',timeout:6000,env:{ ...process.env, HUB_DRIVER:'direct', MAITIAN_CONFIG:config, MAITIAN_DB:db } });
    assert.equal(proc.status,0,proc.error?.message || proc.stderr+proc.stdout);
    return proc.stdout;
  };
  return {tmp, profile, cli};
}

test('A站素材沿用 B 站分区意图，但不修改 B 站工程字段', t => {
  const {tmp,cli}=fixture(t,[['acfun']]);
  const md=path.join(tmp,'test.md');
  fs.mkdirSync(path.join(tmp,'封面'));
  fs.writeFileSync(path.join(tmp,'封面','cover-16x9.jpg'),'');
  const input='# 本期\n\n## B站\n**标题：**\n原渠道\n**分区：** 单机游戏\n\n## A站\n**标题：**\n本期作品\n**简介：**\n内容简介\n**标签：**\n#科普 #数码\n';
  fs.writeFileSync(md,input);
  assert.match(cli('make-publish',md,tmp),/升级麦田发布助手/);
  const read=()=>JSON.parse(fs.readFileSync(path.join(tmp,'publish.json'))).platforms;
  assert.equal(read().bilibili.category,undefined);
  assert.deepEqual(read().acfun,{title:'本期作品',desc:'内容简介',tags:['科普','数码'],covers:['16x9'],bilibiliCategory:'单机游戏'});
  fs.writeFileSync(md,input+'**分区：** 科技 / 人文科普\n');
  cli('make-publish',md,tmp);
  assert.equal(read().acfun.category,'科技 / 人文科普');
});

test('A站显式启用，旧助手提示升级，不打开浏览器或覆盖已到位状态', t => {
  const {tmp,cli,profile}=fixture(t,[['acfun']]);
  fs.writeFileSync(path.join(tmp,'publish.json'),JSON.stringify({id:'test',name:'本期',video:'成片.mp4',platforms:{acfun:{title:'标题'}}}));
  cli('hub','plan',tmp);
  assert.match(cli('hub','run',tmp,'--only','acfun'),/升级麦田发布助手/);
  cli('hub','mark','test','acfun','reviewing','人工点完，正在审核');
  cli('hub','run',tmp,'--force');
  assert.match(cli('hub','status','test'),/A站：审核中.*人工点完/);
  assert.equal(fs.existsSync(profile),false);
});

test('没加入批次的 A站 不创建任务', t => {
  const {tmp,cli}=fixture(t,[['bilibili']]);
  fs.writeFileSync(path.join(tmp,'publish.json'),JSON.stringify({id:'test',name:'本期',platforms:{acfun:{title:'标题'}}}));
  cli('hub','plan',tmp);
  assert.doesNotMatch(cli('hub','status','test'),/A站|acfun/);
  assert.match(cli('hub','run',tmp,'--only','acfun'),/没有要跑的平台/);
});

test('A站仅接受本期的公开稿件链接；审核、退回和未确认不产生链接', async () => {
  const {acfunLinkState}=await import('../src/acfun.mjs');
  const bound='2026-11-28T00:00:00Z', ts=Date.parse(bound);
  const ok={status:'已发布',url:'https://www.acfun.cn/v/ac123',matchedAt:ts};
  assert.deepEqual(acfunLinkState(ok,bound),{state:'published',url:ok.url});
  for(const invalid of [{...ok,matchedAt:ts-1},{...ok,url:'https://member.acfun.cn/video-history'},{...ok,status:'待核对'}])
    assert.equal(acfunLinkState(invalid,bound),null);
  assert.equal(acfunLinkState({status:'审核中',url:''},bound).state,'reviewing');
  assert.equal(acfunLinkState({status:'已退回',url:''},bound).state,'failed');
});
