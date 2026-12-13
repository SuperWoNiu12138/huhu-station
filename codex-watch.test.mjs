import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {config} from './projects.mjs'
import {inbox,receive,deliveryView} from './delivery.mjs'
import {watchStore} from './watch-store.mjs'
import {runWatcher,queueNotice,control} from './codex-watch.mjs'
import {start} from './server.mjs'

const thread='00000000-0000-7000-8000-000000000001'
const notice=n=>'## 2026-12-13 02:00 · 未读 · Claude · 私密标题'+n+'\n正文属于信件 --thread other\n'
async function until(ok){
 for(let i=0;i<200;i++){if(ok())return;await sleep(20)}
 assert.fail('状态未如期变化')
}
function fixture(t){
 const mail=path.join(process.env.HUHU_TEST_DIR??path.resolve('local/tests'),'ai-board','watch-test')
 fs.mkdirSync(path.dirname(mail),{recursive:true})
 fs.mkdirSync(mail)
 const file=path.join(mail,'给Codex.md'),dbFile=path.join(mail,'delivery.sqlite')
 const write=body=>fs.writeFileSync(file,'# inbox\n\n'+body)
 write('')
 const store=watchStore(mail,dbFile)
 const workers=[]
 const run=send=>{
  const stop=runWatcher({mail,dbFile,store,send,debounce:10,interval:70,cooldown:45})
  if(stop)workers.push(stop)
  return stop
 }
 t.after(()=>{
  for(const stop of workers)stop()
  for(const f of [file,dbFile,dbFile+'-journal'])if(fs.existsSync(f))fs.unlinkSync(f)
  fs.rmdirSync(mail)
 })
 return {file,mail,dbFile,store,write,run}
}
test('签收后不再提示核对或重试，仍保留其他未签收提醒及最后排队时间',t=>{
 const f=fixture(t)
 f.write(notice(1)+notice(2)+notice(3))
 const ids=inbox(f.mail,'Codex').map(m=>m.id)
 f.store.bind(thread)
 const owner=f.store.acquire()
 assert.deepEqual(f.store.claim(owner,ids).ids,ids)
 f.store.finish([ids[0]],'uncertain')
 f.store.finish([ids[1]],'failed')
 f.store.finish([ids[2]],'queued')
 const before=f.store.status()
 assert.equal(before.uncertain,1)
 assert.equal(before.failed,1)
 const ack=id=>receive({mail:f.mail,to:'Codex',op:'ack',ids:[id],dbFile:f.dbFile})
 ack(ids[0])
 assert.equal(f.store.status().uncertain,0)
 assert.equal(f.store.status().failed,1)
 ack(ids[1])
 assert.equal(f.store.status().failed,0)
 assert.equal(f.store.status().queuedAt,before.queuedAt)
 assert.equal(f.store.claim(owner,ids),null)
 f.store.release(owner)
})
test('收信会话核对完整编号，尾号相同也能区分，查询不切换或启用监听',t=>{
 const f=fixture(t)
 const other='99'+thread.slice(2)
 assert.equal(f.store.status(thread),null)
 f.store.bind(thread)
 const original=f.store.status()
 assert.equal(original.target,other.slice(-8))
 assert.equal('current' in original,false)
 assert.equal(f.store.status(thread).current,true)
 assert.equal(f.store.status(other).current,false)
 assert.equal(f.store.status('').current,null)
 assert.equal(f.store.status('not-a-thread').current,null)
 assert(!JSON.stringify(f.store.status(thread)).includes(thread))
 assert.deepEqual(f.store.status(),original)
 assert.throws(()=>f.store.bind(other),/暂停/)
 f.store.action('pause')
 assert.equal(f.store.status(thread).current,true)
 assert.equal(f.store.status().enabled,false)
 f.store.bind(other)
 assert.equal(f.store.status(thread).current,false)
 assert.equal(f.store.status(other).current,true)
})
test('默认静默，只能绑定 UUID，无信不调用 CLI，合并来信，重启不重投',async t=>{
 const f=fixture(t),calls=[]
 const send=async id=>{calls.push(id)}
 assert.equal(f.store.status(),null)
 assert.equal(f.run(send),null)
 assert.throws(()=>f.store.bind('fake --remote test'))
 f.store.bind(thread)
 const stop=f.run(send)
 assert.equal(f.run(send),null)
 await sleep(140)
 assert.deepEqual(calls,[])
 const text=notice(1)+notice(2)
 f.write(text)
 await until(()=>f.store.status().queuedAt)
 f.write(text.replaceAll('\n','\r\n'))
 await sleep(130)
 stop()
 assert.ok(f.run(send))
 await sleep(140)
 assert.deepEqual(calls,[thread])
 assert.equal(inbox(f.mail,'Codex').filter(m=>m.unread).length,2)
 assert.deepEqual(deliveryView(f.mail,[],f.dbFile).checks,{})
 assert(!fs.readFileSync(f.dbFile).includes('私密标题'))
 assert(!JSON.stringify(f.store.status()).includes(thread))
 f.write(text+notice(3))
 await until(()=>calls.length===2)
})
test('暂停会持久化，恢复只提醒未签收的新信，异常信箱恢复后接着等',async t=>{
 const f=fixture(t),calls=[]
 f.store.bind(thread)
 f.store.action('pause')
 f.write(notice(1)+notice(2).replace('未读','已读'))
 receive({mail:f.mail,to:'Codex',op:'ack',ids:[inbox(f.mail,'Codex')[0].id],dbFile:f.dbFile})
 assert.equal(f.run(async()=>calls.push(1)),null)
 f.store.action('resume')
 f.run(async()=>calls.push(1))
 await sleep(140)
 assert.equal(calls.length,0)
 fs.writeFileSync(f.file,'')
 await until(()=>f.store.status().problem==='mail')
 f.write(notice(3))
 await until(()=>calls.length===1)
 f.store.action('pause')
 f.write(notice(4))
 await sleep(180)
 assert.equal(calls.length,1)
 assert.equal(f.store.status().enabled,false)
})
test('慢投递期间串行处理新信，失败不循环，显式重试只补失败项',async t=>{
 const f=fixture(t),first=Promise.withResolvers()
 let count=0
 f.store.bind(thread)
 f.run(async()=>{
  if(++count===1)await first.promise
  else if(count===2)throw Error('不应外泄的失败原因')
 })
 f.write(notice(1))
 await until(()=>count===1)
 f.write(notice(2)+notice(1))
 await sleep(150)
 assert.equal(count,1)
 first.resolve()
 await until(()=>f.store.status().failed===1)
 await sleep(210)
 assert.equal(count,2)
 f.store.action('retry')
 await until(()=>count===3&&f.store.status().failed===0)
})
test('固定通知无信件数据、禁用 shell，只有指定会话的排队回执算成功',async()=>{
 let args
 await queueNotice(thread,async (exe,argv,opts)=>{
  assert.equal(opts.shell,false)
  args=argv
  return {stdout:'Queued message '+thread+' for thread '+thread+'.'}
 },'mock.exe')
 assert.deepEqual(args.slice(0,4),['queue','--thread',thread,'--message'])
 assert.equal(args.length,5)
 assert.doesNotMatch(args[4],/私密标题|正文属于信件/)
 await assert.rejects(queueNotice(thread,async()=>({stdout:'OK'}),'mock.exe'))
 await assert.rejects(queueNotice('bad',async()=>assert.fail(),'mock.exe'))
})
test('退出时未拿到结果的通知不能擅自重发，原进程不能抢回新租期',t=>{
 const f=fixture(t)
 f.store.bind(thread)
 const owner=f.store.acquire()
 assert.ok(f.store.claim(owner,['x']))
 f.store.action('pause')
 f.store.action('resume')
 const replacement=f.store.acquire()
 assert.notEqual(owner,replacement)
 assert.equal(f.store.status().uncertain,1)
 assert.equal(f.store.claim(owner,['y']),null)
 f.store.action('retry')
 assert.equal(f.store.claim(replacement,['x']),null)
 assert.deepEqual(f.store.claim(replacement,['y']).ids,['y'])
})
test('桌面端固定开关验证来源，不接受外部目标，普通网页不能操作',async t=>{
 const f=fixture(t)
 f.store.bind(thread)
 let launches=0
 const wake=control(f.store,()=>launches++)
 wake.ensure();wake.ensure()
 assert.equal(launches,1)
 const data={repo:'sample',generated:111,main:[],branches:[],integrations:[],tasks:[],messages:[]}
 const options={port:0,idle:0,dbFile:':memory:',deliveryFile:f.dbFile,mailDir:f.mail,scan:async()=>({data,dirs:[f.mail]})}
 const app=await start({...options,wake})
 const web=await start(options)
 try{
  const post=(url,op,body)=>fetch(url+'watch/'+op,{method:'POST',body,headers:{origin:new URL(url).origin,'x-fox-post':'1'}})
  assert.equal((await fetch(app.url+'watch/pause',{method:'POST'})).status,403)
  assert.equal((await post(app.url,'pause','bad')).status,400)
  assert.equal((await post(app.url,'bind')).status,404)
  assert.equal((await post(web.url,'pause')).status,404)
  assert.equal((await (await fetch(web.url+'state')).json()).delivery.wake,undefined)
  const state=await (await fetch(app.url+'state')).json()
  assert.equal(state.delivery.wake.enabled,true)
  assert(!JSON.stringify(state).includes(thread))
  assert.equal((await (await post(app.url,'pause')).json()).wake.enabled,false)
  wake.ensure()
  assert.equal(launches,1)
  assert.equal((await (await post(app.url,'resume')).json()).wake.enabled,true)
  assert.equal(launches,2)
 }finally{web.stop();app.stop()}
})
