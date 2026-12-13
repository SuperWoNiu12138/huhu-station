import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {inbox,receive,deliveryView,monitor,waitForMail} from './delivery.mjs'
import {partnerStatus,heartbeatMs,recoveryText} from './presence.mjs'
import {mailboxes,letterText,parseLetters} from './mailbox.mjs'
import {addPartner,recipients} from './partners.mjs'
import {readFields,replyIndex} from './markers.mjs'
import {start} from './server.mjs'
import {config} from './projects.mjs'

const to='Claude'
const sample=(title='甲',text='测试正文')=>'## 2026-12-13 01:02 · 未读 · Codex · '+title+'\n'+text+'\n'
function fixture(t,content=sample()){
 const mail=path.join(process.env.HUHU_TEST_DIR??path.resolve('local/tests'),'ai-board','postman-check')
 fs.mkdirSync(path.dirname(mail),{recursive:true})
 fs.mkdirSync(mail)
 const file=path.join(mail,'给Claude.md'),dbFile=path.join(mail,'delivery.sqlite')
 const write=text=>fs.writeFileSync(file,'# 来信\n\n'+text)
 write(content)
 t.after(()=>{
  for(const f of [file,dbFile,dbFile+'-journal',file+'.tmp'])if(fs.existsSync(f))fs.unlinkSync(f)
  fs.rmdirSync(mail)
 })
 const action=(op,ids=[],now=100)=>receive({mail,to,op,ids,now,dbFile})
 const messages=()=>inbox(mail,to).map(m=>({...m,to,deliveryId:m.id}))
 return {mail,file,dbFile,write,action,messages,view:()=>deliveryView(mail,messages(),dbFile)}
}

test('收件人由当前信箱登记，兼容多位伙伴、署名、信件详情和签收，不能覆盖文件',t=>{
 const f=fixture(t)
 const names=['小星','Kimi','A-3','test_4','NOVA','小乐','m8','xx','other','Test9','my_helper']
 const file=name=>path.join(f.mail,'给'+name+'.md')
 const keep=file('私信')
 const body=sample('非驿站文件')
 fs.writeFileSync(keep,body)
 try{
  for(const name of names)addPartner(f.mail,name)
  const list=recipients(f.mail)
  assert.deepEqual(new Set(list),new Set([...mailboxes,...names]))
  assert.throws(()=>inbox(f.mail,'私信'))
  for(const name of ['new','Claude','claude','kIMi','私信','__proto__','constructor','C:','..','../fake','..\\file','a\nb','a'.repeat(33)])assert.throws(()=>addPartner(f.mail,name))
  assert.equal(fs.readFileSync(keep,'utf8'),body)
  const raw=sample('星星').replace('Codex','小星')
  fs.appendFileSync(file('Kimi'),raw)
  const [letter]=inbox(f.mail,'Kimi')
  assert.equal(letter.from,'小星')
  assert.equal(parseLetters(raw)[0].from,undefined)
  assert.match(letterText(raw,letter,list),/测试正文/)
  const opts={mail:f.mail,to:'Kimi',dbFile:f.dbFile}
  assert.equal(receive({...opts,op:'check',now:10}).unread[0].id,letter.id)
  receive({...opts,op:'ack',ids:[letter.id],now:20})
  const view=deliveryView(f.mail,[{deliveryId:letter.id,to:'Kimi'}],f.dbFile)
  assert.equal(view.checks.Kimi,10)
  assert.equal(view.receipts[letter.id].received,20)
  assert.deepEqual(recipients(null),mailboxes)
 }finally{for(const name of [...names,'私信'])if(fs.existsSync(file(name)))fs.unlinkSync(file(name))}
})

test('添加伙伴只在选定信箱创建新文件，头像接口不接受外部网址、无效图片或未登记伙伴',async t=>{
 const f=fixture(t)
 const app=await start({port:0,idle:0,dbFile:':memory:',planFile:':memory:',deliveryFile:f.dbFile,mailDir:f.mail,scan:async()=>({
  data:{repo:'sample',generated:101,main:[],branches:[],integrations:[],tasks:[],messages:[],mailboxes:recipients(f.mail)},dirs:[f.mail]})})
 const headers={origin:new URL(app.url).origin,'x-fox-post':'1','Content-Type':'application/json'}
 const post=(route,data,h=headers)=>fetch(app.url+route,{method:'POST',headers:h,body:JSON.stringify(data)})
 const file=path.join(f.mail,'给七七.md')
 try{
  for(const route of ['portraits','partners'])assert.equal((await post(route,{name:'七七'},{})).status,403)
  assert.equal((await post('partners',{name:'七七',mail:'other'})).status,400)
  assert.equal((await post('partners',{name:'七七'})).status,201)
  assert.deepEqual(inbox(f.mail,'七七'),[])
  assert.equal((await post('partners',{name:'七七'})).status,409)
  const image={name:'七七',mode:'human',src:''}
  for(const src of ['data:image/png;base64,aaaa','https://example.org/1.png','file:///secret'])
   assert.equal((await post('portraits',{...image,src})).status,400)
  assert.equal((await post('portraits',{...image,name:'unknown'})).status,400)
  assert.equal((await post('portraits',{...image,mode:'unknown'})).status,400)
  assert.equal((await post('portraits',image)).status,204)
  assert.deepEqual(await (await fetch(app.url+'portraits')).json(),[])
 }finally{app.stop();if(fs.existsSync(file))fs.unlinkSync(file)}
})

test('查信列出全部未读，未确认不显示已查收，查看和登记不改原件',t=>{
 const f=fixture(t,sample()+sample('乙')+sample('丙').replace('未读','已读'))
 const original=fs.readFileSync(f.file)
 assert.deepEqual(f.view(),{checks:{},receipts:{}})
 assert(!fs.existsSync(f.dbFile))
 const {unread}=f.action('check')
 assert.deepEqual(unread.map(m=>m.title),['甲','乙'])
 assert(!JSON.stringify(unread).includes('测试正文'))
 assert.deepEqual(f.view(),{checks:{Claude:100},receipts:{}})
 const ids=unread.map(m=>m.id)
 assert.throws(()=>f.action('ack',[ids[0],'missing']))
 assert.deepEqual(f.view().receipts,{})
 f.action('ack',ids,200)
 f.action('working',[ids[0]],300)
 f.action('ack',[ids[0]],400)
 assert.deepEqual(f.view().receipts[ids[0]],{received:200,working:300})
 assert.deepEqual(f.view().receipts[ids[1]],{received:200,working:null})
 assert.deepEqual(deliveryView(f.mail+'-copy',f.messages(),f.dbFile),{checks:{},receipts:{}})
 assert.deepEqual(deliveryView(f.mail,[],f.dbFile).receipts,{})
 assert.deepEqual(fs.readFileSync(f.file),original)
 assert(!fs.readFileSync(f.dbFile).includes('测试正文'))
})

test('回执按收件人与内容绑定，读标记和换行可变，重名、伪造标题和过期编号安全处理',t=>{
 const f=fixture(t)
 const [m]=f.messages()
 f.action('ack',[m.id])
 f.write(sample().replace('未读','已读').replaceAll('\n','\r\n'))
 assert.equal(f.messages()[0].id,m.id)
 assert.equal(f.view().receipts[m.id].received,100)
 f.write(sample('甲','更正')+'~~~md\n'+sample('示例')+'~~~\n')
 assert.equal(f.messages().length,1)
 assert.notEqual(f.messages()[0].id,m.id)
 assert.throws(()=>f.action('ack',[m.id]))
 assert.deepEqual(f.view().receipts,{})
 assert.throws(()=>inbox(f.mail,'../Claude'))
 f.write(sample()+sample())
 assert.throws(()=>f.action('check'),/重复/)
 fs.writeFileSync(f.file,'')
 assert.throws(()=>f.action('check'),/为空/)
})

test('回信必须明确引用且收发人和时间吻合，代码示例、错误署名或重复原信不算',t=>{
 const [m]=fixture(t).messages()
 const tag='回复编号：'+m.id
 const response={from:to,to:m.from,when:'2026-12-13 01:03',...readFields([tag])}
 assert.equal(replyIndex([m,response]).get(m.id),response)
 for(const r of [{...response,from:'Gemini'},{...response,to:'Gemini'},{...response,when:'2026-12-13 01:01'},
 {from:to,to:m.from,when:response.when,...readFields(['~~~',tag,'~~~','> '+tag])}]){
  assert.equal(replyIndex([m,r]).size,0)
 }
 assert.equal(replyIndex([m,m,response]).size,0)
})

test('监听首次汇总积压，不重复催收，替换同数目未读也通知，不在通知中泄露信件内容',async t=>{
 const f=fixture(t,sample()+sample('乙'))
 const events=[]
 const stop=monitor({mail:f.mail,to,interval:60,debounce:12,notify:e=>events.push(e)})
 try{
  assert.deepEqual(events,[{to,unread:2}])
  f.write(sample()+sample('乙'))
  await wait(150)
  assert.equal(events.length,1)
  fs.writeFileSync(f.file+'.tmp','# 来信\n'+sample()+sample('替换'))
  fs.renameSync(f.file+'.tmp',f.file)
  await wait(180)
  assert.deepEqual(events,[{to,unread:2},{to,unread:2}])
  f.write(sample().replace('未读','已读')+sample('替换'))
  await wait(160)
  assert.equal(events.length,2)
  fs.unlinkSync(f.file)
  await wait(180)
  assert.deepEqual(events.slice(2),[{to,unavailable:true}])
  f.write(sample('恢复'))
  await wait(150)
  assert.deepEqual(events.slice(3),[{to,unread:1}])
  assert(!fs.existsSync(f.dbFile))
 }finally{stop()}
 f.write(sample('退出后'))
 await wait(110)
 assert.equal(events.length,4)
})

test('单次等信有积压立即返回总数，写入新信触发一次，超时静默且不代收',async t=>{
 const f=fixture(t,sample()+sample('乙'))
 const opts={mail:f.mail,to,dbFile:f.dbFile,debounce:15,interval:100}
 assert.deepEqual(await waitForMail(opts,2000),{to,unread:2})
 assert.equal(f.view().ended?.Claude,true)
 f.write(sample().replace('未读','已读'))
 assert.equal(await waitForMail(opts,80),null)
 assert.equal(f.view().ended?.Claude,true)
 const pending=waitForMail(opts,2500)
 await wait(50)
 assert.equal(f.view().ended?.Claude,undefined)
 f.write(sample('新来信'))
 assert.deepEqual(await pending,{to,unread:1})
 assert.equal(f.view().ended?.Claude,true)
 assert.deepEqual(f.view().receipts,{})
 assert.deepEqual(f.view().checks,{})
 fs.unlinkSync(f.file)
 assert.deepEqual(await waitForMail(opts,500),{to,unavailable:true})
})

test('单次等信容忍偶发心跳写库失败并在恢复后继续等信，持续不可写才报错退出',async t=>{
 const f=fixture(t,sample().replace('未读','已读'))
 const badDb=path.join(f.mail,'bad-db-dir')
 const transient=path.join(f.mail,'transient.sqlite')
 fs.mkdirSync(badDb)
 fs.mkdirSync(transient)
 try{
  // 1. 持续不可写（目录占位）：连续 3 次心跳失败后仍上报 receiptUnavailable
  assert.deepEqual(
   await waitForMail({mail:f.mail,to,dbFile:badDb,interval:30,heartbeatInterval:20,maxRecordErrors:3},1500),
   {to,receiptUnavailable:true}
  )
  // 2. 偶发 1 次失败（启动时目标为目录，随后恢复为正常数据库文件）：不中断单次等信，新信到达仍正常唤醒
  const pending=waitForMail({mail:f.mail,to,dbFile:transient,debounce:15,interval:40,heartbeatInterval:35,maxRecordErrors:3},2500)
  await wait(55)
  fs.rmdirSync(transient)
  await wait(60)
  f.write(sample('恢复后来信'))
  assert.deepEqual(await pending,{to,unread:1})
  assert(deliveryView(f.mail,f.messages(),transient).watches?.Claude>0)
 }finally{
  if(fs.existsSync(badDb))fs.rmdirSync(badDb)
  for(const p of [transient,transient+'-journal']){
   if(!fs.existsSync(p))continue
   if(fs.statSync(p).isDirectory())fs.rmdirSync(p)
   else fs.unlinkSync(p)
  }
 }
})

test('监听脚本成功检查的时间与收件人查信、确认回执各自独立',t=>{
 const f=fixture(t)
 const events=[]
 const stop=monitor({mail:f.mail,to,dbFile:f.dbFile,notify:e=>events.push(e)})
 try{
  const view=f.view()
  assert(view.watches.Claude>0)
  assert.deepEqual(view.checks,{})
  assert.deepEqual(view.receipts,{})
  assert.deepEqual(events,[{to,unread:1}])
  f.action('check')
  assert.equal(f.view().watches.Claude,view.watches.Claude)
  assert.equal(f.view().checks.Claude,100)
 }finally{stop()}
})

test('旧监听退出不能把更新的心跳标成已结束，不跨信箱',async t=>{
 const f=fixture(t)
 const listen=()=>monitor({mail:f.mail,to,dbFile:f.dbFile,notify:()=>{}})
 const older=listen()
 await wait(10)
 const newer=listen()
 try{
  older()
  assert.equal(f.view().ended?.Claude,undefined)
 }finally{newer();older()}
 assert.equal(f.view().ended.Claude,true)
 assert.deepEqual(deliveryView(f.mail+'-copy',f.messages(),f.dbFile),{checks:{},receipts:{}})
})

test('伙伴状态只根据本人的心跳判断，查信、未读和签收相互独立',()=>{
 const now=1000000
 const view={checks:{Gemini:now},watches:{Claude:now-1,Gemini:now-heartbeatMs},
  receipts:{one:{received:39,working:94},two:{received:51},elsewhere:{received:98},cc:{received:70}}}
 const messages=[{to:'Gemini',deliveryId:'two'},{to:'Claude',deliveryId:'cc'},{to:'Gemini',deliveryId:'one'},
  {to:'Gemini',unread:true,deliveryId:'new'}]
 const status=(to,options=view,at=now,synced=true)=>partnerStatus(to,options,messages,at,synced)
 const g=status('Gemini')
 assert.equal(g.state,'late')
 assert.equal(g.received,51)
 assert.equal(g.checked,now)
 assert.equal(g.unread,1)
 assert.equal(status('Claude').state,'active')
 assert.equal(status('Claude').received,70)
 assert.equal(status('Claude',view,now+heartbeatMs).state,'late')
 assert.equal(status('Codex').state,'none')
 assert.equal(status('Gemini',{checks:view.checks}).state,'none')
 assert.equal(status('Claude',{...view,ended:{Claude:true}}).state,'ended')
 assert.equal(status('Claude',{...view,unavailable:true}).state,'unknown')
 assert.equal(status('Claude',view,now,false).state,'unknown')
 assert.equal(status('Claude',view,now-5000).state,'unknown')
})

test('桌面暂停和异常优先于近期心跳，其他收件人不受影响',()=>{
 const status=(wake,to='Codex')=>partnerStatus(to,{watches:{Codex:99,Claude:99},wake},[],100,true)
 assert.equal(status({enabled:false}).state,'paused')
 assert.equal(status({enabled:true,running:true,problem:'mail'}).state,'error')
 assert.equal(status({enabled:true,running:true,failed:1}).state,'error')
 assert.equal(status({enabled:true,running:false}).state,'waiting')
 assert.equal(status({enabled:true,running:true}).state,'active')
 assert.equal(status({enabled:false},'Claude').state,'active')
 assert.match(recoveryText('Gemini','demo'),/demo/)
 assert.match(recoveryText('Claude',''),/默认/)
 assert.doesNotMatch(recoveryText('Claude',''),/1440|--minutes|自动授权/)
})

test('实时服务推送查信时间和回执，不写 Git 历史，不让网页操作回执或下载数据库',async t=>{
 const f=fixture(t)
 const data={repo:'sample',generated:111,main:[],branches:[],integrations:[],tasks:[],messages:f.messages()}
 const app=await start({port:0,idle:0,dbFile:':memory:',deliveryFile:f.dbFile,mailDir:f.mail,scan:async()=>({data,dirs:[f.mail]})})
 const controller=new AbortController()
 const timeout=setTimeout(()=>controller.abort(),5000)
 try{
  const u=app.url
  assert.equal((await fetch(u+'delivery.sqlite')).status,404)
  assert.equal((await fetch(u+'ack',{method:'POST',headers:{origin:new URL(u).origin,'x-fox-post':'1'}})).status,404)
  const feed=await fetch(u+'events',{signal:controller.signal})
  const reader=feed.body.getReader()
  await reader.read()
  const id=f.action('check').unread[0].id
  f.action('ack',[id],200)
  let raw=''
  while(!raw.includes('"received":200'))raw+=new TextDecoder().decode((await reader.read()).value)
  assert.match(raw,/event: delivery/)
  assert(!raw.includes('测试正文'))
  const state=await (await fetch(u+'state')).json()
  assert.equal(state.delivery.checks.Claude,100)
  assert.equal(state.delivery.receipts[id].received,200)
  assert.equal(state.history.length,1)
 }finally{clearTimeout(timeout);controller.abort();app.stop()}
})
