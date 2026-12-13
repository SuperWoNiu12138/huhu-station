import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {start} from './server.mjs'
import {openHistory} from './history.mjs'
import {registerFromPage} from './projects.mjs'
const raw=JSON.parse(readFileSync(new URL('./snapshot.json',import.meta.url),'utf8'))
const d={...raw,tasks:[],branches:[],messages:[],integrations:[],main:[],warnings:[],trend:[],diffs:[]}

test('项目登记按本地路径生成标识，用户输入不能改变配置位置',()=>{
 const save=(id,repo,{base})=>({repo,primary:base||'main'})
 const entry=registerFromPage({repo:process.cwd(),base:'release'},save)
 assert.match(entry.id,/^[a-z0-9][a-z0-9_-]{0,47}$/)
 assert.equal(entry.primary,'release')
 for(const input of [{repo:'../relative'},{repo:'//server/share'},{repo:process.cwd(),id:'../escape'},
  {repo:process.cwd(),id:'default'},{repo:process.cwd(),mail:'../mail'},{repo:process.cwd(),extra:1}]){
  assert.throws(()=>registerFromPage(input,save))
 }
})
test('多项目的采集、计划和收信控制互相隔离，未登记的标识不可用',async()=>{
 const seen=[],items=[{id:'default',repo:'one',primary:'dev'}]
 const registry={list:()=>items,add:entry=>{items.push(entry);return entry}}
 const app=await start({port:0,idle:0,registry,dbFile:':memory:',planFile:':memory:',
  wake:{status:()=>({enabled:true}),action:()=>assert.fail('操作了默认信箱')},
  scan:async id=>{
   seen.push(id)
   const item=items.find(x=>x.id===id)
   return {data:{...d,repo:item.repo,projectId:id,primary:item.primary},dirs:[]}
  }})
 const headers={origin:new URL(app.url).origin,'X-Fox-Post':'1','Content-Type':'application/json'}
 const req=(route,init={})=>fetch(app.url+route,init)
 const post=(route,data,extra={})=>req(route,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(data)})
 const read=async route=>await (await req(route)).json()
 try{
  assert.equal((await req('p/other/state')).status,404)
  assert.equal((await post('projects',{}, {origin:'https://example.org'})).status,403)
  assert.equal((await post('projects',{}, {'X-Fox-Post':''})).status,403)
  assert.equal((await post('projects',{id:'other',repo:'two',primary:'main'})).status,201)
  assert.equal((await read('projects')).items.length,2)
  const [one,two]=await Promise.all([read('p/other/ready'),read('p/other/state')])
  assert.equal(one.projectId,'other')
  assert.equal(two.data.primary,'main')
  assert.deepEqual(seen,['default','other'])
  assert.equal((await post('p/other/watch/pause',{})).status,404)
  const input={repo:'two',revision:0,action:{op:'ask',id:'trial',text:'测试隔离'}}
  assert.equal((await post('p/other/v3/plan',input)).status,200)
  assert.equal((await post('v3/plan',input)).status,400)
  assert.equal((await read('p/other/v3/plan')).result.revision,1)
  assert.equal((await read('v3/plan')).result.revision,0)
  assert.equal((await read('state')).data.repo,'one')
  assert.equal((await read('p/default/state')).data.repo,'one')
 }finally{app.stop()}
})
test('历史去重、项目隔离、回看和保留最近 100 次变化',()=>{
 const db=openHistory(':memory:')
 try{
  const first=db.save(d)
  assert(first.changed)
  assert(!db.save({...d,generated:d.generated+10}).changed)
  assert.deepEqual(db.get(d.repo,first.id),d)
  assert.equal(db.get('other',first.id),null)
  for(let i=1;i<=100;i++)db.save({...d,generated:d.generated+i,warnings:[String(i)]})
  assert.equal(db.list(d.repo).length,100)
  assert.equal(db.get(d.repo,first.id),null)
 }finally{db.close()}
})
test('回环服务、访问范围、SSE 通知与历史接口',async()=>{
 let state=d
 const app=await start({port:0,dbFile:':memory:',idle:0,scan:async()=>({data:state,dirs:[]})})
 const u=app.url,origin=new URL(u).origin
 const post={method:'POST',headers:{origin,'X-Fox-Post':'1'}}
 try{
  assert.equal((await fetch(origin+'/state')).status,403)
  assert.equal((await fetch(u+'state',{headers:{origin:'https://example.com'}})).status,403)
  assert.equal((await fetch(u+'history.sqlite')).status,404)
  assert.equal((await fetch(u+'art/private.png')).status,404)
  const page=await (await fetch(u)).text()
  for(const name of ['huhu-team-lineup','codex','claude','gemini','huhu-team-human-lineup','codex-human','claude-human','gemini-human']){
   const src='art/'+name+'.png'
   const result=await fetch(u+src)
   assert.ok(page.includes('"'+src+'"'),src)
   assert.equal(result.status,200)
   assert.match(result.headers.get('content-type'),/^image\/png/)
   assert.deepEqual(Buffer.from(await result.arrayBuffer()),readFileSync(new URL('./'+src,import.meta.url)))
  }
  assert.equal((await fetch(u+'refresh',{method:'POST'})).status,403)
  assert.equal((await fetch(u+'source',{...post,body:'file:///C:/other.md'})).status,404)
  const feed=await fetch(u+'events',{signal:AbortSignal.timeout(15000)})
  const reader=feed.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value),/event: snapshot/)
  state={...d,generated:d.generated+100,warnings:['test']}
  assert.equal((await fetch(u+'refresh',post)).status,202)
  assert.match(new TextDecoder().decode((await reader.read()).value),/event: snapshot/)
  await reader.cancel()
  const {history,data}=await (await fetch(u+'state')).json()
  assert.deepEqual(data,state)
  assert.equal(history.length,2)
  assert.deepEqual(await (await fetch(u+'history/'+history[1].id)).json(),d)
 }finally{app.stop()}
})

test('形象选择只接受本机的两个选项，不混入历史或项目数据',async()=>{
 const app=await start({port:0,dbFile:':memory:',idle:0,scan:async()=>({data:d,dirs:[]})})
 try{
  const u=app.url,headers={origin:new URL(u).origin,'x-fox-post':'1'}
  const page=async()=>await (await fetch(u)).text()
  const change=(value,h=headers)=>fetch(u+'crew/'+value,{method:'POST',headers:h})
  assert.match(await page(),/name="crew-mode" content="animal"/)
  assert.equal((await change('human',{})).status,403)
  assert.equal((await change('other')).status,404)
  assert.equal((await change('human')).status,204)
  assert.match(await page(),/name="crew-mode" content="human"/)
  const state=await (await fetch(u+'state')).json()
  assert.equal(state.history.length,1)
  assert.equal('crewMode' in state.data,false)
  assert.equal((await change('animal')).status,204)
  assert.match(await page(),/name="crew-mode" content="animal"/)
 }finally{app.stop()}
})
test('页面计划只写当前项目，拒绝越权和过期操作，批准与前置都满足才能开始',async()=>{
 const letter={markers:[{id:'art',text:'使用哪一稿',state:'pending'}],title:'插画',to:'Claude',from:'Codex',when:'2026-12-12 11:00'}
 let fail=false
 const app=await start({port:0,dbFile:':memory:',planFile:':memory:',idle:0,
   scan:async()=>{if(fail)throw Error('test offline');return {data:{...d,messages:[letter]},dirs:[]}}})
 const url=app.url+'v3/plan'
 const headers={origin:new URL(url).origin,'X-Fox-Post':'1','Content-Type':'application/json'}
 const get=async()=> (await (await fetch(url)).json()).result
 const send=async(action,revision,overrides={},repo=d.repo)=>fetch(url,{method:'POST',headers:{...headers,...overrides},
   body:JSON.stringify({action,revision,repo})})
 const ask={op:'ask',id:'one',text:'检查中文内容'}
 try{
  assert.equal((await get()).revision,0)
  assert.equal((await send(ask,0,{origin:'https://example.org'})).status,403)
  assert.equal((await send(ask,0,{'X-Fox-Post':''})).status,403)
  assert.equal((await send(ask,0,{'Content-Type':'text/plain'})).status,415)
  assert.equal((await send(ask,0,{},'another')).status,400)
  assert.equal((await send({...ask,text:'测'.repeat(6000)},0)).status,413)
  for(const attack of [{op:'unmark-tree',id:'main'}, {...ask,id:['test']}, {...ask,owner:'other'},
   {op:'adopt',id:'art',generated:0}, {op:'assign',id:'job',after:'test'}]){
   assert.equal((await send(attack,0)).status,400)
  }
  assert.equal((await get()).revision,0)
  assert.equal((await send({op:'adopt',id:'art',generated:d.generated},0)).status,200)
  assert.equal((await send(ask,0)).status,409)
  const job={op:'assign',text:'核对插画',owner:'Gemini',id:'draw'}
  const writes=await Promise.all([send(job,1),send(ask,1)])
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409])
  if(writes[1].ok)assert.equal((await send(job,2)).status,200)
  else assert.equal((await send(ask,2)).status,200)
  assert.equal((await send(ask,3)).status,422)
  const next=async(action,revision)=>{
   const res=await send(action,revision)
   assert.equal(res.status,200)
   return res.json()
  }
  const review={...job,id:'review',owner:'Claude',needs:'art',after:['draw']}
  const waiting=await next(review,3)
  assert.equal(waiting.tasks[1].blockers.length,2)
  assert.equal((await send({op:'begin',id:'review'},4)).status,422)
  await next({op:'reassign',id:'review',owner:'Codex'},4)
  await next({op:'approve',id:'art',text:'采用第二稿'},5)
  await next({op:'begin',id:'draw'},6)
  const ready=await next({op:'finish',id:'draw',text:'交稿'},7)
  assert.equal(ready.tasks[1].state,'ready')
  assert.equal(ready.tasks[1].owner,'Codex')
  await next({op:'decline',id:'one',text:'暂缓'},8)
  await next({op:'cancel',id:'review',text:'延期'},9)
  const end=await get()
  assert.equal(end.revision,10)
  assert.equal(end.questions[0].origin.title,'插画')
  assert.equal(end.questions[1].state,'declined')
  assert.equal((await (await fetch(app.url+'v3/queue')).json()).result[1].state,'cancelled')
  assert.equal((await (await fetch(app.url+'v3/decisions')).json()).result.mail.counts.pending,1)
  assert.equal((await (await fetch(app.url+'state')).json()).history.length,1)
  fail=true
  await app.refresh()
  assert.equal((await send({op:'ask',id:'stale',text:'旧数据'},10)).status,409)
  assert.equal((await get()).revision,10)
 }finally{app.stop()}
})

test('桌面启动先读缓存，刷新前禁止写入，关闭时取消在途扫描',async()=>{
 let fulfill
 const fresh={...d,generated:d.generated+2000, warnings:['new']}
 const scan=()=>new Promise(resolve=>{fulfill=()=>resolve({data:fresh,dirs:[]})})
 const app=await start({port:0,dbFile:':memory:',planFile:':memory:',idle:0,preview:()=>d,scan})
 const state=async()=>(await fetch(app.url+'state')).json()
 try{
  const preview=await state()
  assert(preview.starting&&preview.stale)
  assert.equal(preview.history.length,0)
  assert.equal(preview.data.generated,d.generated)
  const headers={origin:new URL(app.url).origin,'X-Fox-Post':'1','Content-Type':'application/json'}
  for(const route of ['v3/plan','inspect','source']){
   const r=await fetch(app.url+route,{method:'POST',headers,body:'{}'})
   assert([404,409].includes(r.status))
  }
  fulfill()
  const result=await state()
  assert(!result.starting&&!result.stale)
  assert.equal(result.data.generated,fresh.generated)
  assert.equal(result.history.length,1)
 }finally{app.stop()}
 const controller=new AbortController()
 controller.abort()
 await assert.rejects(start({signal:controller.signal}),/窗口已关闭/)
})

test('工作进程能读取本机实际来源',async()=>{
 const app=await start({port:0,dbFile:':memory:',idle:0})
 try{
  const {data}=await (await fetch(app.url+'state')).json()
  const {config}=await import('./projects.mjs')
  const primary=config('default').primary
  assert.equal(data.primary,primary)
  assert(data.main.some(b=>b.name===primary))
  assert(data.project)
  assert.equal((await fetch(app.url)).status,200)
 }finally{app.stop()}
})
