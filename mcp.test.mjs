import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Client} from '@modelcontextprotocol/client'
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio'
import {config} from './projects.mjs'
import {openHistory} from './history.mjs'
import {ownerName} from './mailbox.mjs'
import {addPartner,recipients} from './partners.mjs'
import {inbox,deliveryView} from './delivery.mjs'
import {deliver,viewLetter} from './correspondence.mjs'
import {projectStatus} from './mcp-status.mjs'
import {parseOptions,clientConfig} from './mcp.mjs'

function fixture(t){
 const base=path.join(process.env.HUHU_TEST_DIR??path.resolve('local/tests'),'ai-board')
 fs.mkdirSync(base,{recursive:true})
 const root=path.join(base,'mcp-test')
 fs.mkdirSync(root)
 const mail=path.join(root,'示例信箱')
 fs.mkdirSync(mail)
 const file=name=>path.join(mail,'给'+name+'.md')
 for(const name of recipients(mail))fs.writeFileSync(file(name),'\uFEFF# 给 '+name+'（新消息在最上面）\r\n\r\n')
 addPartner(mail,'小星')
 const dbFile=path.join(root,'delivery.sqlite'),historyFile=path.join(root,'history.sqlite')
 const snapshot=path.join(root,'export.json')
 const project={id:'spring',repo:path.join(root,'demo'),primary:'main',mail}
 const ctx={project,dbFile,historyFile,snapshot,partner:'Claude',allowSend:true,readOnly:false}
 const clients=[],stores=[]
 const openStore=()=>{const db=openHistory(historyFile);stores.push(db);return db}
 t.after(async()=>{
  for(const c of clients)await c.close()
  for(const store of stores)store.close()
  for(const dir of [mail,root]){
   for(const entry of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,entry))
   fs.rmdirSync(dir)
  }
 })
 async function connect(opts={}){
  const script=path.join(root,'app-'+clients.length+'.mjs')
  fs.writeFileSync(script,'import {startStdio} from '+JSON.stringify(new URL('./mcp.mjs',import.meta.url).href)+'\nstartStdio('+JSON.stringify({...ctx,...opts})+')\n')
  const transport=new StdioClientTransport({command:process.execPath,args:['--no-warnings',script],cwd:root})
  const client=new Client({name:'huhu-test',version:'1.0'})
  clients.push(client)
  await client.connect(transport)
  const call=(name,args={})=>client.callTool({name,arguments:args})
  const ok=async(name,args)=>{
   const out=await call(name,args)
   assert(!out.isError,JSON.stringify(out.content))
   assert.deepEqual(JSON.parse(out.content[0].text),out.structuredContent)
   return out.structuredContent
  }
  const error=async(name,args)=>{
   const out=await call(name,args)
   assert(out.isError,JSON.stringify(out))
   assert(!JSON.stringify(out).includes('示例信箱'))
   return out.content[0].text
  }
  return {client,call,ok,error,tools:async()=>(await client.listTools()).tools.map(t=>t.name)}
 }
 const send=(to,title,body)=>deliver(mail,{to,from:ownerName,title,body},dbFile).id
 return {mail,file,send,connect,ctx,openStore}
}

test('启动时明确指定身份和项目，不接受路径、重复身份或站长身份',()=>{
 const args=['--partner','小星','--project','spring','--allow-send']
 const config=JSON.parse(clientConfig(parseOptions(args))).mcpServers['huhu-station']
 assert.equal(config.command,process.execPath)
 assert.deepEqual(config.args.slice(2),args)
 assert(clientConfig(parseOptions([...args,'--print-config','toml'])).includes('[mcp_servers.huhu-station]'))
 for(const other of [[],['--partner',ownerName],['--partner','Claude','--project','../x'],[...args,'--partner','Claude'],[...args,'--read-only'],[...args,'--root','x']]){
  assert.throws(()=>parseOptions(other))
 }
})

test('简报只读，不传出信件或路径，身份与项目固定',async t=>{
 const {file,ctx,connect}=fixture(t)
 const mail='# 给 Claude\n\n## 2026-12-13 04:33 · 未读 · Codex · SECRET_TITLE\nSECRET_BODY\n'
 fs.writeFileSync(file('Claude'),mail)
 const d={projectId:'spring',repo:ctx.project.repo,generated:100,main:[],integrations:[],tasks:[],branches:[],warnings:[],diffs:[],
  messages:[{when:'2026-12-13 04:20',to:'Gemini',from:'Claude',title:'SECRET_MARKER',decisions:['SECRET_QUESTION']}]}
 fs.writeFileSync(ctx.snapshot,JSON.stringify(d))
 const c=await connect()
 const b=await c.ok('get_briefing')
 assert.equal(b.partner,'Claude')
 assert.equal(b.project,'spring')
 assert.equal(b.unread,1)
 assert.equal(b.decisions.pending,1)
 assert(b.team.some(p=>p.name==='小星'))
 assert(!/SECRET_|示例信箱|demo/.test(JSON.stringify(b)))
 assert.equal(fs.readFileSync(file('Claude'),'utf8'),mail)
 assert(!fs.existsSync(ctx.dbFile)&&!fs.existsSync(ctx.historyFile))
 for(const arg of [{partner:'Codex'},{project:'other'},{cwd:'C:/priv'}])await c.error('get_briefing',arg)
 fs.writeFileSync(ctx.snapshot,JSON.stringify({...d,projectId:'other'}))
 fs.writeFileSync(file('Claude'),'')
 const ro=await connect({readOnly:true,allowSend:false})
 const unavailable=await ro.ok('get_briefing')
 assert.equal(unavailable.decisions,null)
 assert.equal(unavailable.unread,null)
})

test('stdio 发现工具、查阅职责和项目摘要，不返回其他收信人或过期项目的私有内容',async t=>{
 const {ctx,connect}=fixture(t)
 const db=openHistory(ctx.historyFile)
 const names=recipients(ctx.project.mail)
 const [role]=db.duties(ctx.project.repo,names)
 db.setDuties(ctx.project.repo,names,{...role,mission:'协调插画',models:[{name:'模型甲',scope:'梳理需求'}]})
 const d={projectId:'spring',project:'春天',repo:ctx.project.repo,primary:'main',generated:100,main:[],integrations:[],tasks:[],
  messages:[{to:'Gemini',title:'PRIVATE_MAIL',unread:true}],warnings:['PRIVATE_WARNING'],diffs:[],
  branches:[{name:'feat/x',records:[{commit:'a',review:true}],sha:'b',dev:false}]}
 db.save(d);db.close()
 fs.writeFileSync(ctx.snapshot,JSON.stringify({...d,projectId:'other',generated:900}))
 const c=await connect()
 assert.deepEqual((await c.tools()).sort(),['ack_mail','check_mail','get_briefing','get_project_status','get_roles','list_partners','read_mail','send_mail','set_roles','submit_report'])
 const access=await c.ok('list_partners')
 assert.equal(access.partner,'Claude')
 assert.equal(access.project,'spring')
 assert(access.partners.includes('小星')&&!access.partners.includes(ownerName))
 assert.equal((await c.ok('get_roles',{name:'Claude'})).roles[0].mission,'协调插画')
 await c.error('get_roles',{name:ownerName})
 const status=await c.ok('get_project_status')
 assert.equal(status.source,'history')
 assert.equal(status.reviewOnOlderCommit,1)
 assert(!/PRIVATE_|示例信箱|demo/.test(JSON.stringify(status)))
 fs.writeFileSync(ctx.snapshot,JSON.stringify({...d,generated:200}))
 assert.equal((await c.ok('get_project_status')).source,'export')
 assert.equal(projectStatus({...ctx,project:{...ctx.project,repo:'other'}}).available,false)
})

test('同一进程完整读信后才能签收，保留并发新信和字节格式，幂等回执不改变首次签收时间',async t=>{
 const {mail,file,send,connect,ctx}=fixture(t)
 const a=send('Claude','第一封','收到后请核对')
 const b=send('Claude','第二封','另一封')
 fs.writeFileSync(path.join(mail,'使用说明.md'),'先读后签收。')
 const c=await connect()
 const page=await c.ok('check_mail',{limit:1})
 assert.equal(page.total,2)
 assert.equal(page.guide,'先读后签收。')
 assert.equal(page.nextAfter,b)
 assert.equal((await c.ok('check_mail',{after:b})).unread[0].id,a)
 assert(!JSON.stringify(page).includes('另一封'))
 await c.error('ack_mail',{id:a})
 const view=await c.ok('read_mail',{id:a})
 assert.equal(view.body,'收到后请核对')
 assert(view.fullyRead&&view.unread)
 const later=send('Claude','后来的一封','并发写入的信')
 const original=fs.readFileSync(file('Claude'),'utf8')
 await c.ok('ack_mail',{id:a})
 assert.equal(fs.readFileSync(file('Claude'),'utf8'),original.replace('未读 · '+ownerName+' · 第一封','已读 · '+ownerName+' · 第一封'))
 assert.deepEqual(inbox(mail,'Claude').filter(x=>x.unread).map(x=>x.id),[later,b])
 const receipt=()=>deliveryView(mail,[{to:'Claude',deliveryId:a}],ctx.dbFile).receipts[a]
 const at=receipt().received
 await c.ok('ack_mail',{id:a})
 assert.equal(receipt().received,at)
 await c.ok('read_mail',{id:b})
 fs.writeFileSync(file('Claude'),fs.readFileSync(file('Claude'),'utf8').replace('另一封','已有修订'))
 await c.error('ack_mail',{id:b})
 assert(inbox(mail,'Claude').find(x=>x.title==='第二封').unread)
})

test('长信不能跳页，读取记录按连接隔离，签收只操作本人信箱',async t=>{
 const {mail,file,send,connect}=fixture(t)
 fs.appendFileSync(file('Claude'),'## 2026-12-13 11:43 · 未读 · Gemini · 旧长信\n\n'+'春'.repeat(11999)+'🌸完')
 const id=inbox(mail,'Claude')[0].id
 const other=send('Gemini','另一位伙伴','私人信')
 const c=await connect()
 await c.error('read_mail',{id:other})
 await c.error('read_mail',{id,offset:12000})
 const start=await c.ok('read_mail',{id})
 assert(!start.fullyRead&&start.body.endsWith('🌸'))
 await c.error('ack_mail',{id})
 assert.equal((await c.ok('read_mail',{id,offset:start.nextOffset})).body,'完')
 const second=await connect()
 await second.error('ack_mail',{id})
 await second.error('check_mail',{to:'Gemini'})
 await second.error('read_mail',{id,path:'../other'})
 await c.ok('ack_mail',{id})
 assert(inbox(mail,'Gemini')[0].unread)
})

test('伙伴互寄、回复、站长汇报，固定身份，失败重试不重复投递',async t=>{
 const {mail,connect,send}=fixture(t)
 const a=await connect()
 const b=await connect({partner:'小星'})
 const args={to:'小星',title:'春日',body:'请看看画面',requestId:'spring-001'}
 for(const field of [{from:'Codex'},{partner:'Gemini'},{project:'other'},{to:'../bad'},{to:'Claude'},{kind:'report'}])
  await a.error('send_mail',{...args,...field})
 const first=await a.ok('send_mail',args)
 assert.equal((await a.ok('send_mail',args)).id,first.id)
 assert.equal(inbox(mail,'小星').length,1)
 await a.error('send_mail',{...args,body:'另一封'})
 const m=await b.ok('read_mail',{id:first.id})
 assert.equal(m.from,'Claude')
 await b.ok('ack_mail',{id:first.id})
 const r=await b.ok('send_mail',{to:'Claude',title:'回复',body:'收到',replyTo:first.id,requestId:'spring-002'})
 assert.equal((await a.ok('read_mail',{id:r.id})).replyTo,first.id)
 await b.error('send_mail',{...args,to:'Gemini',replyTo:first.id})
 const id=send('Claude','请汇报','请说明结果')
 const report=await a.ok('submit_report',{title:'结果',body:'完成',replyTo:id,requestId:'report-01'})
 assert.equal(report.to,ownerName)
 assert.equal(viewLetter(mail,ownerName,report.id).from,'Claude')
 await a.error('read_mail',{id:report.id})
 await a.error('submit_report',{...args,to:'Gemini'})
})

test('只读连接不记查信时间，默认不发信，无信箱项目不借用默认信箱',async t=>{
 const {ctx,connect,send}=fixture(t)
 const id=send('Claude','测试','示例')
 const c=await connect({readOnly:true,allowSend:false})
 assert.deepEqual((await c.tools()).sort(),['check_mail','get_briefing','get_project_status','get_roles','list_partners','read_mail'])
 const before=deliveryView(ctx.project.mail,[],ctx.dbFile)
 await c.ok('check_mail');await c.ok('read_mail',{id})
 assert.deepEqual(deliveryView(ctx.project.mail,[],ctx.dbFile),before)
 const standard=await connect({allowSend:false})
 assert(!(await standard.tools()).includes('send_mail'))
 const none=await connect({project:{...ctx.project,mail:null}})
 assert.deepEqual((await none.tools()).sort(),['get_briefing','get_project_status','get_roles','list_partners','set_roles'])
 const b=await none.ok('get_briefing')
 assert.equal(b.unread,null)
 assert.equal(b.mailConfigured,false)
 assert.equal(b.decisions,null)
})

test('MCP 只能按启动身份修改本人，跨人整批待确认，站长只能应用原方案一次',async t=>{
 const {ctx,connect,openStore}=fixture(t)
 const db=openStore(),repo=ctx.project.repo,names=recipients(ctx.project.mail)
 const c=await connect(),other=await connect({partner:'Gemini'})
 const roles=(await c.ok('get_roles')).roles
 const self={...roles[0],mission:'只改自己'}
 const updated=await c.ok('set_roles',{roles:[self]})
 assert.equal(updated.status,'applied')
 assert.equal(db.duties(repo,names)[0].revision,1)
 await c.error('set_roles',{roles:[self]})
 const change={roles:db.duties(repo,names).slice(0,2).map(d=>({...d,mission:'一起调整'})),reason:'我声称得到了同意'}
 for(const field of [{actor:ownerName},{admin:true},{approved:true},{action:'grant'},{from:'Codex'}])
  await c.error('set_roles',{...change,...field})
 await c.error('set_roles',{roles:[{...self,admin:true}]})
 const result=await c.ok('set_roles',change)
 assert.equal(result.status,'pending')
 assert.equal((await c.ok('set_roles',change)).requestId,result.requestId)
 assert.equal(db.dutyState(repo,names).pending.length,1)
 assert.equal(db.duties(repo,names)[0].mission,'只改自己')
 assert.equal(db.duties(repo,names)[1].revision,0)
 await other.error('get_roles',{requestId:result.requestId})
 const approved={action:'approve',id:result.requestId}
 assert.throws(()=>db.ownerAction('elsewhere',names,approved))
 db.ownerAction(repo,names,approved)
 assert.throws(()=>db.ownerAction(repo,names,approved))
 assert.equal(db.dutyState(repo,names).pending.length,0)
 assert.equal(db.duties(repo,names)[1].mission,'一起调整')
 const checked=await c.ok('get_roles',{requestId:result.requestId})
 assert.equal(checked.request.status,'applied')
 assert.equal(checked.canEditTeam,false)
 assert.equal((await c.ok('set_roles',{roles:[{...roles[2],mission:'下次申请'}]})).status,'pending')
 const readOnly=await connect({readOnly:true})
 assert(!(await readOnly.tools()).includes('set_roles'))
})
test('分工管理员只能由站长授予，多人可共存，撤销立即生效，操作记录能恢复并保留冲突保护',async t=>{
 const {ctx,connect,openStore}=fixture(t)
 const db=openStore(),repo=ctx.project.repo,names=recipients(ctx.project.mail)
 const c=await connect(),b=await connect({partner:'Codex'})
 for(const name of ['Claude','Codex']){
  const input={action:'grant',name,revision:0}
  db.ownerAction(repo,names,input)
  assert.throws(()=>db.ownerAction(repo,names,input))
 }
 assert.equal(db.dutyState('elsewhere',names).grants.some(g=>g.admin),false)
 assert.equal(db.dutyState(repo,names).grants.filter(g=>g.admin).length,2)
 assert((await c.ok('get_roles')).canEditTeam)
 const initial=db.duties(repo,names)
 const changed=initial.slice(2).map(r=>({...r,mission:'一起修改'}))
 const result=await c.ok('set_roles',{roles:changed})
 assert.equal(result.status,'applied')
 const record=db.dutyDetail(repo,names,result.eventId)
 assert.equal(record.actor,'Claude')
 assert.equal(record.kind,'admin')
 assert.equal(record.changes.length,2)
 assert.deepEqual(record.changes[0].before,initial[2])
 assert.equal(record.changes[0].after.mission,'一起修改')
 const grant=db.dutyState(repo,names).grants[0]
 db.ownerAction(repo,names,{action:'revoke',name:grant.name,revision:grant.revision})
 assert.equal((await c.ok('get_roles')).canEditTeam,false)
 assert((await b.ok('get_roles')).canEditTeam)
 const pending=await c.ok('set_roles',{roles:[{...initial[1],mission:'待确认'}]})
 assert.equal(pending.status,'pending')
 db.ownerAction(repo,names,{action:'deny',id:pending.requestId})
 assert.equal((await c.ok('get_roles',{requestId:pending.requestId})).request.status,'denied')
 assert.throws(()=>db.ownerAction(repo,names,{action:'approve',id:pending.requestId}))
 const restore={action:'restore',id:result.eventId,revisions:[1,1]}
 db.setDuties(repo,names,{...db.duties(repo,names)[2],mission:'新的修改'})
 assert.throws(()=>db.ownerAction(repo,names,restore))
 assert.equal(db.duties(repo,names)[3].revision,1)
 db.ownerAction(repo,names,{...restore,revisions:[2,1]})
 const after=db.duties(repo,names)
 assert.deepEqual(after[2],{...initial[2],revision:3})
 assert.deepEqual(after[3],{...initial[3],revision:2})
 assert.equal(db.dutyLog(repo).items[0].kind,'restore')
 assert.equal(db.dutyLog(repo).items[0].origin,result.eventId)
})
test('一个版本冲突便阻止整批修改，过期申请可拒绝，授权不跨项目，批次不接受重复项',async t=>{
 const {ctx,connect,openStore}=fixture(t)
 const db=openStore(),repo=ctx.project.repo,names=recipients(ctx.project.mail)
 const c=await connect()
 const roles=db.duties(repo,names).slice(0,2).map(r=>({...r,mission:'一批'}))
 const proposal=await c.ok('set_roles',{roles})
 await c.error('set_roles',{roles:[roles[0],roles[0]]})
 db.setDuties(repo,names,{...roles[1],mission:'更晚的修改'})
 assert(db.dutyDetail(repo,names,proposal.requestId).stale)
 assert.throws(()=>db.ownerAction(repo,names,{action:'approve',id:proposal.requestId}))
 assert.equal(db.duties(repo,names)[0].revision,0)
 db.ownerAction(repo,names,{action:'deny',id:proposal.requestId})
 db.ownerAction(repo,names,{action:'grant',name:'Claude',revision:0})
 await c.error('set_roles',{roles})
 assert.equal(db.duties(repo,names)[0].revision,0)
 assert.equal(db.dutyState(repo,names).pending.length,0)
 const second=await connect({project:{...ctx.project,repo:'another'}})
 assert.equal((await second.ok('set_roles',{roles})).status,'pending')
 assert.equal(db.dutyLog(repo).items.length,4)
})

test('开着的页面能收到外部写入通知，批准必须来自站长页面，旧授权版本不能重放',async t=>{
 const {ctx,mail,connect}=fixture(t)
 const {start}=await import('./server.mjs')
 const sample={repo:ctx.project.repo,projectId:'spring',mailConfigured:true,generated:123,main:[],branches:[],integrations:[],tasks:[],messages:[]}
 const app=await start({project:'spring',port:0,idle:0,dbFile:ctx.historyFile,deliveryFile:ctx.dbFile,mailDir:mail,planFile:':memory:',
  scan:async()=>({data:sample,dirs:[]})})
 const c=await connect()
 const controller=new AbortController()
 const timer=setTimeout(()=>controller.abort(),15000)
 try{
  const state=async()=>await (await fetch(app.url+'duties/state')).json()
  const post=(data,h={origin:new URL(app.url).origin,'x-fox-post':'1','content-type':'application/json'})=>
   fetch(app.url+'duties/action',{method:'POST',headers:h,body:JSON.stringify(data)})
  const reader=(await fetch(app.url+'events',{signal:controller.signal})).body.getReader()
  await reader.read()
  const initial=await state()
  const result=await c.ok('set_roles',{roles:[{...initial.profiles[1],mission:'新的分工说明'}]})
  assert.equal(result.status,'pending')
  let raw=''
  while(!raw.includes('event: duties'))raw+=new TextDecoder().decode((await reader.read()).value)
  assert(!raw.includes('新的分工说明'))
  assert.equal((await state()).pending[0].id,result.requestId)
  const payload={action:'approve',id:result.requestId}
  assert.equal((await post(payload,{})).status,403)
  assert.equal((await post(payload,{'x-fox-post':'1',origin:'https://example.org'})).status,403)
  assert.equal((await state()).profiles[1].revision,0)
  const view=await (await fetch(app.url+'duties/detail/'+result.requestId)).json()
  assert.equal(view.changes[0].after.mission,'新的分工说明')
  assert.equal((await post(payload)).status,200)
  assert.equal((await post(payload)).status,409)
  assert.equal((await state()).profiles[1].revision,1)
  assert.equal((await post({action:'grant',name:'Claude',revision:0})).status,200)
  assert.equal((await c.ok('get_roles')).canEditTeam,true)
  const current=await state()
  assert.equal((await post({action:'revoke',name:'Claude',revision:0})).status,409)
  assert.equal((await post({action:'revoke',name:'Claude',revision:current.grants[0].revision})).status,200)
  assert.equal((await c.ok('get_roles')).canEditTeam,false)
  const history=await (await fetch(app.url+'duties/history')).json()
  assert.deepEqual(history.items.map(x=>x.kind),['revoke','grant','approve','request'])
  assert.equal((await (await fetch(app.url+'state')).json()).history.length,1)
 }finally{clearTimeout(timer);controller.abort();app.stop()}
})
