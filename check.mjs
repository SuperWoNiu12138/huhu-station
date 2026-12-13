import {mailboxes,parseLetters,letterText,ownerName} from './mailbox.mjs'
import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {readFileSync, statSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {parseHeader, classify, makeTrend} from './core.mjs'
const load=name=>readFileSync(new URL(name,import.meta.url),'utf8')
const d=JSON.parse(load('snapshot.json'))
const heads=[...d.main,...d.integrations,...d.branches]
const git=(...args)=>execFileSync('git',['--no-optional-locks','-C',d.repo,...args],{windowsHide:true,encoding:'utf8',env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},maxBuffer:64*1024*1024}).trim()

test('新报告必须同时提供分支、完整提交和结论',()=>{
 const sha='e'.repeat(40)
 const obj='对象：fix/demo@'+sha
 const header=obj+'\r\n结论：改了再合'
 assert.equal(parseHeader(header).commit,sha)
 assert.equal(parseHeader(header).verdict,'改了再合')
 assert.equal(parseHeader(header+'\n类型：审查\n测试：页面通过').tests,'页面通过')
 assert.equal(parseHeader(header.replace(sha,sha.slice(0,9))),null)
 assert.equal(parseHeader(obj),null)
 assert.equal(parseHeader('对象：fix/demo\n结论：可以合'),null)
})
test('正常退出、异常、缺失和上一轮结束标记分开处理',()=>{
 const state=(exit,done=25,log=16)=>classify({exit,done,log,start:15},1800020,30)
 assert.equal(state('exit=0 account=example').status,'normal')
 assert.equal(state('exit=1').status,'error')
 assert.equal(state('exit=died').status,'error')
 assert.equal(state('no code').status,'unknown')
 assert.deepEqual(state('exit=0',10),{status:'open',quiet:true,prior:true})
 assert.deepEqual(state('',0,200),{status:'open',quiet:false,prior:false})
})
test('共同祖先、同头多分支、合并后普通提交均计入曲线',()=>{
 const branches=[{ref:'prior',sha:'z'},{ref:'a',sha:'a'},{ref:'b',sha:'a',remote:true},{ref:'c',sha:'c'}]
 const r=makeTrend(branches,new Set(['prior']),'x',['m'],['m x a','a x','c m'],'c')
 assert.deepEqual(r.map(t=>[t.step,t.local,t.remote]),[[0,1,0],[1,2,1],[1,3,1]])
})
test('页面数据和 JSON 同一快照，无外部脚本或原始任务正文',()=>{
 const html=load('index.html')
 const embedded=html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)?.[1]
 assert.deepEqual(JSON.parse(embedded),d)
 assert.doesNotMatch(html,/<script[^>]+src=|<link[^>]+href="(?!data:)|<iframe\b|<img[^>]+src=/i)
 for(const t of d.tasks)for(const k of ['prompt','content','account','last'])assert.equal(k in t,false)
})
test('所有报告与任务链接都是本机现存文件',()=>{
 let sources=[d.board,...d.messages.map(m=>m.source),...d.tasks.flatMap(t=>t.sources),...heads.flatMap(b=>b.records.flatMap(r=>[r.source,r.extra]))].filter(Boolean)
 for(const f of sources){
  const u=new URL(f.url)
  assert.equal(u.protocol,'file:')
  assert.equal(u.hostname,'')
  assert(statSync(u).isFile(),f.file)
 }
 for(const b of heads)for(const r of b.records)assert.match(r.commit,/^[0-9a-f]{40}$/)
})
test('独立用 Git 提交历史逐一核验集成、dev、master 归属及曲线末值',()=>{
 for(const [k,target] of Object.entries({integration:d.integration,dev:d.primary,master:heads.some(b=>b.name==='master')?'master':null})){
  if(!target)continue
  const hash=heads.find(b=>b.name===target).sha
  const history=new Set(git('rev-list',hash).split(/\r?\n/))
  for(const b of heads)assert.equal(b[k],history.has(b.sha),b.name+' in '+target)
 }
 if(d.integration)for(const k of ['remote','local']){
  const expected=d.branches.filter(b=>b.integration&&b.remote===(k==='remote')).length
  assert.equal(d.trend.at(-1)[k],expected)
 }
})
test('双向提交差异和独有提交列表逐条核验',()=>{
 for(const diff of d.diffs){
  const base=heads.find(b=>b.name===diff.base).sha,tip=heads.find(b=>b.name===diff.tip).sha
  for(const [key,items,range] of [['ahead','added',base+'..'+tip],['behind','missing',tip+'..'+base]]){
   const hashes=git('rev-list',range).split(/\r?\n/).filter(Boolean)
   assert.equal(diff[key],hashes.length)
   assert.deepEqual(diff[items].map(t=>t.sha),hashes.slice(0,1000))
  }
 }
})
test('三方同分钟同题来信按署名区分，未署名的旧信保留原题',()=>{
 const raw=[
  '## 2026-12-12 20:23 · 未读 · Gemini · 驿站 · 新图','第一份',
  '## 2026-12-12 20:23 · 已读 · Claude · 驿站 · 新图','第二份',
  '## 2026-12-12 19:00 · 已读 · 驿站 · 旧图','旧件'
 ].join('\r\n')
 const records=parseLetters(raw)
 assert.deepEqual(records.map(r=>r.from),['Gemini','Claude',undefined])
 assert.deepEqual(records.map(r=>r.title),['驿站 · 新图','驿站 · 新图','驿站 · 旧图'])
 assert.equal(records[0].unread,true)
 assert.match(letterText(raw,records[0]),/第一份/)
 assert.doesNotMatch(letterText(raw,records[0]),/第二份/)
 assert.equal(letterText(raw,{...records[0],from:'Codex'}),'')
})
test('只嵌入信件摘要，原文与快照的对应可查',()=>{
 for(const m of d.messages){
  assert(m.to===ownerName||(d.mailboxes??mailboxes).includes(m.to))
  assert(!('original' in m))
  assert(letterText(readFileSync(new URL(m.source.url),'utf8'),m,d.mailboxes),m.title)
 }
})
test('静态图标与工作区原图一致',()=>{
 const data=load('index.html').match(/<link rel="icon" type="image\/png" href="data:image\/png;base64,([^"]+)"/)
 assert(data)
 assert.deepEqual(Buffer.from(data[1],'base64'),readFileSync(new URL('logo.png',import.meta.url)))
 const html=load('index.html')
 for(const key of ['lineup','codex','claude','gemini','lineup-human','codex-human','claude-human','gemini-human']){
  const file=key==='lineup'?'huhu-team-lineup':key==='lineup-human'?'huhu-team-human-lineup':key
  const found=html.match(new RegExp('<meta name="'+key+'" content="data:image/png;base64,([^"]+)">'))
  assert(found,key)
  const png=Buffer.from(found[1],'base64')
  assert.deepEqual(png,readFileSync(new URL('art/'+file+'.png',import.meta.url)))
  if(key==='lineup-human')assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1344,756])
  else if(key!=='lineup')assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20),png[25]],[512,512,6],key)
 }
})
