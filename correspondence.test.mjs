import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {config} from './projects.mjs'
import {openHistory} from './history.mjs'
import {start} from './server.mjs'
import {addPartner,recipients} from './partners.mjs'
import {inbox,letterId} from './delivery.mjs'
import {deliver,viewLetter,letterKind,markPersonalRead} from './correspondence.mjs'
import {ownerName,parseLetters} from './mailbox.mjs'
import {readFields,replyIndex} from './markers.mjs'
import {listDuties} from './duties.mjs'

function fixture(t){
 const mail=path.join(process.env.HUHU_TEST_DIR??path.resolve('local/tests'),'ai-board','exchange-test')
 fs.mkdirSync(mail)
 t.after(()=>{
  for(const file of fs.readdirSync(mail))fs.unlinkSync(path.join(mail,file))
  fs.rmdirSync(mail)
 })
 const file=name=>path.join(mail,'给'+name+'.md')
 for(const name of ['Claude','Gemini','Codex'])fs.writeFileSync(file(name),'\uFEFF# 给 '+name+'（新消息在最上面）\r\n\r\n')
 const db=path.join(mail,'delivery.sqlite'),history=path.join(mail,'history.sqlite')
 const send=(to,body='请看一下',overrides={})=>deliver(mail,{from:ownerName,to,title:'问候',body,...overrides},db)
 const report=(from,body='完成了',overrides={})=>deliver(mail,{from,to:ownerName,title:'新汇报',body,kind:'report',...overrides},db)
 const messages=()=>[...recipients(mail),ownerName].flatMap(to=>!fs.existsSync(file(to))?[]:
  parseLetters(fs.readFileSync(file(to),'utf8'),recipients(mail)).map(m=>({
   to,from:m.from,title:m.title,unread:m.unread,when:m.when,deliveryId:letterId(to,m),kind:letterKind(m.original),
   ...readFields(m.original.split(/\r?\n/).slice(1))
  })))
 return {mail,file,db,history,send,report,messages}
}

test('收件人与作者分开，群发幂等，保留换行、原件与回信关联',t=>{
 const f=fixture(t)
 addPartner(f.mail,'七七')
 const token=randomUUID()
 const {id}=f.send('Claude','第一行\n第二行',{token})
 assert.equal(f.send('Claude','第一行\n第二行',{token}).id,id)
 assert.throws(()=>f.send('Claude','已修改',{token}))
 assert.notEqual(f.send('七七','第一行\n第二行',{token}).id,id)
 assert.equal(inbox(f.mail,'Claude').length,1)
 assert.equal(inbox(f.mail,'七七')[0].from,ownerName)
 assert(!recipients(f.mail).includes(ownerName))
 assert.throws(()=>inbox(f.mail,ownerName))
 const text=fs.readFileSync(f.file('Claude'),'utf8')
 assert(text.startsWith('\uFEFF# 给 Claude（'))
 assert(!text.replaceAll('\r\n','').includes('\n'))
 const response=f.report('Claude','开发结果',{replyTo:id})
 assert.equal(viewLetter(f.mail,ownerName,response.id).body,'开发结果')
 assert.equal(replyIndex(f.messages()).get(id).deliveryId,response.id)
 assert.equal(f.messages().find(m=>m.deliveryId===response.id).kind,'report')
 assert.throws(()=>f.send('七七','冒用',{replyTo:response.id}))
 const sent=f.send('Claude','看到了',{replyTo:response.id})
 assert.equal(replyIndex(f.messages()).get(response.id).deliveryId,sent.id)
 assert(fs.readFileSync(f.file('Claude'),'utf8').endsWith(text.slice(text.indexOf('## '))))
})
test('按内容编号读取和标记，保留并发新信，不改 AI 的未读状态',t=>{
 const f=fixture(t)
 const a=f.report('Claude'),b=f.report('Claude','另一封',{kind:'note'})
 assert.notEqual(a.id,b.id)
 assert(viewLetter(f.mail,ownerName,a.id).unread)
 const c=f.report('Gemini')
 markPersonalRead(f.mail,a.id,f.db)
 markPersonalRead(f.mail,a.id,f.db)
 assert.deepEqual(f.messages().filter(m=>m.unread).map(m=>m.deliveryId),[c.id,b.id])
 assert(!viewLetter(f.mail,ownerName,a.id).unread)
 const sent=f.send('Codex')
 assert.throws(()=>markPersonalRead(f.mail,sent.id,f.db))
 assert(inbox(f.mail,'Codex')[0].unread)
 const path=f.file(ownerName)
 fs.writeFileSync(path,fs.readFileSync(path,'utf8').replace('另一封','已修改'))
 assert.throws(()=>markPersonalRead(f.mail,b.id,f.db))
})
test('拒绝越界、伪造标题、未知身份和超限，异常时原件不变',t=>{
 const f=fixture(t)
 const before=fs.readFileSync(f.file('Claude'))
 for(const payload of [{title:'a\nb'},{body:' \t '},{from:'Gemini'},{title:'x'.repeat(121)},{kind:'report'},
  {body:'abc\n## 2026-01-01 01:23 · 未读 · Claude · 额外的信'}, {body:'回复编号：'+'a'.repeat(24)}]){
  assert.throws(()=>f.send('Claude','正文',payload))
 }
 assert.throws(()=>f.send('../private'))
 assert.throws(()=>f.report('unknown'))
 assert.deepEqual(fs.readFileSync(f.file('Claude')),before)
 assert(!fs.existsSync(f.file(ownerName)))
 fs.writeFileSync(f.file('Claude'),'# 给 Claude（新消息在最上面）\n\n'+'a'.repeat(511900))
 assert.throws(()=>f.send('Claude','b'.repeat(1000)))
 fs.writeFileSync(f.file('Gemini'),'不属于驿站的文件')
 assert.throws(()=>f.send('Gemini'))
 assert.equal(fs.readFileSync(f.file('Gemini'),'utf8'),'不属于驿站的文件')
})
test('按仓库保存模型和子代理分工，版本冲突、重复和空白不覆盖',t=>{
 const f=fixture(t),names=recipients(f.mail),db=openHistory(f.history)
 try{
  const [base]=db.duties('one',names)
  const p={...base,mission:'协调',models:[{name:'A',scope:'查文档'}],delegates:[{name:'核对员',scope:'验证'}],report:'只需结果'}
  const saved=db.setDuties('one',names,p)
  assert.equal(listDuties('one',names,f.history)[0].mission,'协调')
  assert.deepEqual(db.duties('two',names)[0],base)
  assert.throws(()=>db.setDuties('one',names,p))
  for(const changes of [{name:ownerName},{models:[...p.models,...p.models]},{delegates:[{name:'X',scope:' '}]},{mission:''}])
   assert.throws(()=>db.setDuties('one',names,{...saved,...changes}))
  assert.deepEqual(db.duties('one',names)[0],saved)
  assert.equal(f.messages().length,0)
  assert.equal(db.list('one').length,0)
 }finally{db.close()}
})
test('页面只能以本人身份写信、标记自己的信，禁用跨站请求，不自动派工',async t=>{
 const f=fixture(t)
 const report=f.report('Claude')
 const data=()=>({repo:'one',projectId:'default',mailConfigured:true,mailboxes:recipients(f.mail),generated:100,main:[],branches:[],integrations:[],tasks:[],messages:f.messages()})
 const app=await start({port:0,idle:0,dbFile:f.history,planFile:':memory:',deliveryFile:f.db,mailDir:f.mail,scan:async()=>({data:data(),dirs:[]})})
 try{
  const headers={origin:new URL(app.url).origin,'x-fox-post':'1','Content-Type':'application/json'}
  const post=(route,obj,h=headers)=>fetch(app.url+route,{method:'POST',headers:h,body:JSON.stringify(obj)})
  const msg={to:'Claude',title:'收到',body:'谢谢',replyTo:report.id,token:randomUUID()}
  for(const route of ['mail/send','mail/read','mail/view','duties'])assert.equal((await post(route,msg,{})).status,403)
  assert.equal((await post('mail/send',{...msg,from:'Codex'})).status,400)
  assert.equal((await post('mail/send',{...msg,to:ownerName})).status,409)
  assert.equal((await post('mail/send',msg)).status,200)
  assert.equal((await post('mail/send',msg)).status,200)
  await app.refresh()
  const list=inbox(f.mail,'Claude')
  assert.equal(list.length,1)
  assert.equal((await post('mail/read',{to:'Claude',id:list[0].id})).status,403)
  const ref={to:ownerName,id:report.id}
  assert.equal((await (await post('mail/view',ref)).json()).unread,true)
  assert.equal((await post('mail/read',ref)).status,200)
  assert.equal((await (await post('mail/view',ref)).json()).unread,false)
  const [base]=await (await fetch(app.url+'duties')).json()
  assert.equal((await post('duties',{...base,mission:'职责 A'})).status,200)
  assert.equal((await post('duties',base)).status,409)
  assert.equal(f.messages().length,2)
 }finally{app.stop()}
})
