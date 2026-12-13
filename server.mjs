import {dataRoot} from './data-root.mjs'
import http from 'node:http'
import {randomBytes} from 'node:crypto'
import {fork,spawn} from 'node:child_process'
import fs from 'node:fs'
import {artwork,renderArt} from './art.mjs'
import {addPartner,recipients} from './partners.mjs'
import {validPartner,ownerName} from './mailbox.mjs'
import {deliver,viewLetter,markPersonalRead} from './correspondence.mjs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {openHistory,chooseSnapshot} from './history.mjs'
import {deliveryView,receiptFile} from './delivery.mjs'
import {openPlan,planView} from './planner.mjs'
import {parsePlanInput} from './plan-input.mjs'
import {readRoute} from './queries.mjs'
import {refreshFlow} from './flowus.mjs'
import {selectedProject,config,snapshotFile,projectList,registerFromPage} from './projects.mjs'

const root=import.meta.dirname
function readScan(project, full=false, onProgress, signal){
 return new Promise((resolve,reject)=>{
  // 多批审查并行时，普通采集的 Git 和文件读取也可能排队。
  const started=Date.now(),timeout=full?1200000:300000
  const child=fork(path.join(root,'scan.mjs'),['--project', project,...(full?['--full']:[])],{silent:true,windowsHide:true,timeout,signal,execArgv:[]})
  let error=''
  child.stdout.resume()
  child.stderr.on('data',b=>{error+=String(b).slice(0,2048)})
  child.on('message',msg=>{if(msg.progress)onProgress?.(msg.progress);else resolve(msg)})
  child.once('error',reject)
  child.once('close',(code,signal)=>{
   const ms=Date.now()-started
   const reason=child.killed&&ms>=timeout?'采集超时':'采集进程退出 '+(signal||code)
   reject(Error(error||reason+'，耗时 '+ms+' ms'))
  })
 })
}
function allowedFiles(d){
 const branches=[...d.main,...d.branches,...d.integrations]
 const entries=[d.board,...d.messages.map(m=>m.source),...branches.flatMap(b=>b.records.flatMap(r=>[r.source,r.extra])),...d.tasks.flatMap(t=>t.sources)]
 return new Map(entries.filter(s=>s?.file?.endsWith('.md')).map(s=>[s.url,s]))
}
// 优先显示该项目最近的可用记录。缓存只作启动预览，不写入历史，不当作本次采集。
export function previewFor(project,db){
 const {repo}=config(project)
 let stored,exported
 try{
  const last=db.list(repo)[0]
  if(last)stored=db.get(repo,last.id)
 }catch{}
 try{exported=JSON.parse(fs.readFileSync(snapshotFile(project),'utf8'))}catch{}
 return chooseSnapshot(project,repo,stored,exported)
}
// 每个项目独立维护快照、可预览文件、订阅者和采集任务。切换不会改变其他窗口的项目。
async function openBoard({dbFile=path.join(dataRoot,'history.sqlite'),project,planFile,scan,mailDir,deliveryFile=receiptFile,interval=60000,preview,signal,wake}){
 // 外部注入的测试采集器不读本机信箱。
 const cfg=scan?null:config(project)
 if(cfg&&mailDir===undefined)mailDir=cfg.mail
 const controller=new AbortController()
 const abort=()=>controller.abort()
 if(signal?.aborted)throw Error('窗口已关闭')
 signal?.addEventListener('abort',abort,{once:true})
 scan??=((name,full,progress)=>readScan(name,full,progress,controller.signal))
 const db=openHistory(dbFile)
 const clients=new Set(),watchers=new Map()
 const assets=new Map([['',['text/html','live.html']],['app.js',['text/javascript','app.js']],['style.css',['text/css','style.css']]])
 for(const file of artwork)assets.set(file,['image/png',file])
 let current,files=new Map(),timer,again=false,active=false,closed=false,lastSeen=Date.now(),lastRead=0,stale=false
 // 手动检查只返回该次的独立快照。并发请求共享一次扫描，不覆盖实时数据或历史。
 let inspection,plan,starting=false,receiptTimer,dutyTimer
 const historyPath=dbFile===':memory:'?null:path.resolve(dbFile)
 function delivery(){
  try{
   const view=deliveryView(mailDir,current.messages,deliveryFile,current.mailboxes)
   if(view&&wake)view.wake=wake.status()
   return view
  }
  catch{return {unavailable:true}}
 }
 const publish=(kind,payload)=>{for(const c of clients)c.write('event: '+kind+'\ndata: '+JSON.stringify(payload)+'\n\n')}
 function queue(delay=550){
  if(closed||timer)return
  timer=setTimeout(()=>{timer=undefined;refresh()},delay)
 }
 function watch(dirs){
  const wanted=new Set([...dirs,root])
  if(historyPath)wanted.add(path.dirname(historyPath))
  for(const [p,w] of watchers)if(!wanted.has(p)){w.close();watchers.delete(p)}
  for(const p of wanted){
   if(watchers.has(p))continue
   try{
    const w=fs.watch(p,(kind,file)=>{
     const f=String(file||'')
     // 外部 MCP 和本地写入共用历史库。只推送刷新信号，不在事件里携带分工。
     if(historyPath&&p===path.dirname(historyPath)){
      const filePath=path.join(p,f)
      if(filePath===historyPath||filePath===historyPath+'-wal'){
       clearTimeout(dutyTimer)
       dutyTimer=setTimeout(()=>{if(!closed&&clients.size)publish('duties',{})},120)
       return
      }
      if(filePath.startsWith(historyPath+'-'))return
     }
     // 回执独立于 Git 快照，查信不会新增历史，也不用等一轮 Git 采集。
     if(mailDir&&p===path.dirname(deliveryFile)&&f.startsWith(path.basename(deliveryFile)+'-'))return
     if(mailDir&&path.join(p,f)===deliveryFile){
      clearTimeout(receiptTimer)
      receiptTimer=setTimeout(()=>{if(!closed)publish('delivery',delivery())},180)
      return
     }
     if(p===root&&f==='plan.sqlite'&&!planFile){publish('plan',{});return}
     if(p===root&&!['settings.json','evidence.json'].includes(f))return
     if(p===current?.jobs&&!/^(codex-run|code-review-|video-pilot)/.test(f))return
     if(f.endsWith('.lock')||f==='index'||f==='FETCH_HEAD')return
     if(f==='run.log'){queue(Math.max(600,12000-(Date.now()-lastRead)));return}
     if(kind==='rename'||/\.md$|^done\.txt$|^prompt\.txt$|^packed-refs$/.test(f)||p.includes(path.sep+'refs'))queue()
    })
    w.on('error',()=>{w.close();watchers.delete(p)})
    watchers.set(p,w)
   }catch{/* 目录被移动或临时不可读时，由定时复查补足。 */}
  }
 }
 async function refresh(){
  if(closed)return
  if(active){again=true;return}
  active=true
  try{
   const {data,dirs}=await scan(project)
   if(closed)return
   const record=db.save(data)
   current=data
   files=allowedFiles(data)
   watch(dirs)
   lastRead=Date.now()
   stale=false
   starting=false
   publish('snapshot',{id:record.id,generated:data.generated})
  }catch(error){
   if(closed)return
   stale=true
   starting=false
   console.error('[scan]',error.message)
   publish('unavailable',{})
   if(!current)throw error
  }finally{
   active=false
   if(again){again=false;queue()}
  }
 }
 async function handle(req,res,route){
  lastSeen=Date.now()
  function reply(status,value='',type='text/plain'){
   res.writeHead(status,{'Content-Type':type+'; charset=utf-8'})
   res.end(value)
  }
  const json=v=>reply(200,JSON.stringify(v),'application/json')
  try{
   if(req.method==='POST'){
    if(route==='refresh'){queue(10);return reply(202)}
    if(route==='flowus/refresh'||route==='flowus/sync'){
     if(!cfg?.flowus)return reply(404)
     const meta=await refreshFlow(cfg,{manual:route==='flowus/refresh',signal:controller.signal})
     if(meta.attempted!==current?.flowus?.attempted)queue(10)
     return json(meta)
    }
    if(['duties','duties/action','mail/send','mail/view','mail/read'].includes(route)){
     if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return reply(415)
     const chunks=[]
     let size=0
     for await(const chunk of req){
      if((size+=chunk.length)>65536)return reply(413)
      chunks.push(chunk)
     }
     if(closed||stale||starting)return reply(409,'项目还未完成同步，请稍后再试。')
     let input
     try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return reply(400)}
     if(!input||typeof input!=='object'||Array.isArray(input))return reply(400)
     try{
      if(route==='duties'||route==='duties/action'){
       const saved=route==='duties'?db.setDuties(current.repo,recipients(mailDir),input):db.ownerAction(current.repo,recipients(mailDir),input)
       publish('duties',{})
       return json(saved)
      }
      if(!mailDir)return reply(409,'本项目没有配置信箱。')
      const {to,title,body,replyTo,token,id}=input
      if(route==='mail/send'){
       if(!token||Object.keys(input).some(k=>!['to','title','body','replyTo','token'].includes(k)))return reply(400)
       const result=deliver(mailDir,{from:ownerName,to,title,body,replyTo,token},deliveryFile)
       queue(10)
       return json(result)
      }
      if(!id||!current.messages.some(m=>m.to===to&&m.deliveryId===id))return reply(409,'信件已变动，请稍后刷新。')
      if(route==='mail/view')return json(viewLetter(mailDir,to,id))
      if(to!==ownerName)return reply(403)
      const result=markPersonalRead(mailDir,id,deliveryFile)
      queue(10)
      return json(result)
     }catch(e){return reply(409,e.publicMessage||'操作未确认，请检查当前信箱或分工后再试。')}
    }
    if(route==='partners'||route==='portraits'){
     if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return reply(415)
     const chunks=[]
     let size=0
     for await(const chunk of req){
      if((size+=chunk.length)>(route==='partners'?512:256*1024))return reply(413)
      chunks.push(chunk)
     }
     if(closed||stale||starting)return reply(409)
     let payload
     try{payload=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return reply(400)}
     const {name,mode,src}=payload??{}
     if(!validPartner(name))return reply(400)
     if(route==='partners'){
      if(!mailDir||Object.keys(payload).length!==1)return reply(400)
      try{addPartner(mailDir,name)}catch{return reply(409)}
      queue(10)
      return reply(201)
     }
     if(!recipients(mailDir).includes(name)||!['animal','human'].includes(mode)||typeof src!=='string')return reply(400)
     if(src){
      if(!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(src))return reply(400)
      const png=Buffer.from(src.slice(22),'base64')
      if(png.length<45||png.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452'||
       png.readUInt32BE(16)!==192||png.readUInt32BE(20)!==192||png.toString('hex',png.length-12)!=='0000000049454e44ae426082')return reply(400)
     }
     db.setPortrait(current.repo,name,mode,src)
     publish('portraits',{})
     return reply(204)
    }
    if(route==='crew/animal'||route==='crew/human'){
     if(req.headers['transfer-encoding']||Number(req.headers['content-length']??0)!==0)return reply(400)
     db.setCrewMode(route.slice(5))
     publish('crew',db.crewMode())
     return reply(204)
    }
    if(wake&&['watch/pause','watch/resume','watch/retry'].includes(route)){
     // 桌面端只提供固定操作，目标会话只能在本机命令行绑定。
     if(req.headers['transfer-encoding']||Number(req.headers['content-length']??0)!==0)return reply(400)
     try{wake.action(route.slice(6))}catch{return reply(409)}
     const view=delivery()
     publish('delivery',view)
     return json(view)
    }
    if(route==='inspect'){
     if(starting)return reply(409)
     inspection??=Promise.resolve().then(()=>scan(project,true,p=>publish('inspection',p))).finally(()=>{inspection=undefined})
     const {data}=await inspection
     if(!data.workspace?.scope.full||data.repo!==current.repo||data.projectId!==current.projectId)return reply(409)
     return json(data)
    }
    if(route==='v3/plan'){
     if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return reply(415)
     const chunks=[]
     let total=0
     for await(const chunk of req){
      if((total+=chunk.length)>16384)return reply(413)
      chunks.push(chunk)
     }
     if(closed||stale)return reply(409)
     const input=parsePlanInput(Buffer.concat(chunks).toString('utf8'),current)
     if(!input)return reply(400)
     // 仅第一次手动保存时打开可写数据库。复核版本和落库在同一事务里。
     plan??=openPlan(planFile)
     let state
     try{state=plan.apply(current,input.action,Date.now(),input.revision)}
     catch(error){
      if(error.code==='PLAN_CONFLICT')return reply(409)
      if(error.code)throw error
      return reply(422,error.message)
     }
     publish('plan',{revision:state.history.length})
     return json(planView(state))
    }
    if(route!=='source')return reply(404)
    let body=''
    for await(const chunk of req){body+=chunk;if(body.length>8192)return reply(413)}
    const entry=files.get(body)
    if(!entry)return reply(404)
    const p=fileURLToPath(entry.url)
    if(path.resolve(fs.realpathSync.native(p)).toLowerCase()!==path.resolve(p).toLowerCase())return reply(403)
    const st=fs.lstatSync(p)
    if(!st.isFile()||Math.round(st.mtimeMs)!==entry.mtime)return reply(409)
    if(st.size>1024*1024)return reply(413)
    return reply(200,fs.readFileSync(p,'utf8'))
   }
   if(req.method!=='GET')return reply(405)
   if(route==='ready')return json({projectId:project})
   if(route==='duties')return json(db.duties(current.repo,recipients(mailDir)))
   if(route==='duties/state')return json(db.dutyState(current.repo,recipients(mailDir)))
   if(/^duties\/history(?:\?before=\d{1,16})?$/.test(route)){
    const cursor=route.split('=')[1]
    return json(db.dutyLog(current.repo,cursor?Number(cursor):undefined))
   }
   if(/^duties\/detail\/\d{1,16}$/.test(route)){
    try{return json(db.dutyDetail(current.repo,recipients(mailDir),Number(route.split('/')[2])))}
    catch(e){if(e.publicMessage)return reply(404);throw e}
   }
   if(route==='portraits')return json(db.portraits(current.repo,recipients(mailDir)))
   if(assets.has(route)){
    const [type,file]=assets.get(route)
    if(type==='image/png'&&!fs.existsSync(path.join(root,file)))return reply(404)
    if(file==='live.html'){
     const output=renderArt(fs.readFileSync(path.join(root,file),'utf8'),false,db.crewMode())
     return reply(200,output,type)
    }
    return reply(200,fs.readFileSync(path.join(root,file)),type)
   }
   if(route==='state')return json({data:current,history:db.list(current.repo),stale,starting,delivery:delivery()})
   if(/^history\/[0-9]+$/.test(route)){
    const row=db.get(current.repo,Number(route.split('/')[1]))
    return row?json(row):reply(404)
   }
   if(route.startsWith('v2/')||route.startsWith('v3/')){
    function* snapshots(){
     for(const {id} of db.list(current.repo).reverse()){
      const snapshot=db.get(current.repo,id)
      if(snapshot)yield snapshot
     }
    }
    const result=readRoute(route,current,stale,{planFile,plan,snapshots})
    return result?json(result):reply(404)
   }
   if(route==='events'){
    res.writeHead(200,{'Content-Type':'text/event-stream',Connection:'keep-alive'})
    res.write('retry: 2000\nevent: snapshot\ndata: '+JSON.stringify({generated:current.generated})+'\n\n')
    clients.add(res)
    res.once('close',()=>{clients.delete(res);lastSeen=Date.now()})
    return
   }
   reply(404)
  }catch{if(!res.headersSent)reply(500);else res.end()}
 }
 try{
  current=preview?.(project,db)
  if(current){starting=true;stale=true}
  else await refresh()
  if(controller.signal.aborted)throw Error('窗口已关闭')
 }catch(e){
  closed=true;abort();signal?.removeEventListener('abort',abort)
  for(const w of watchers.values())w.close()
  db.close()
  throw e
 }
 const recheck=setInterval(()=>{if(clients.size)queue(0)},interval)
 const heartbeat=setInterval(()=>{
  for(const c of clients)c.write(': keepalive\n\n')
 },10000)
 function stop(){
  if(closed)return
  closed=true
  signal?.removeEventListener('abort',abort)
  abort()
  clearTimeout(dutyTimer);clearTimeout(receiptTimer);clearTimeout(timer);clearInterval(recheck);clearInterval(heartbeat)
  for(const w of watchers.values())w.close()
  for(const c of clients)c.end()
  plan?.close()
  db.close()
 }
 if(starting)queue(0)
 return {handle,refresh,stop,unused:()=>clients.size||inspection?0:Date.now()-lastSeen}
}

export async function start({port=8799,project='default',idle=120000,registry, ...opts}={}){
 const prefix='/'+randomBytes(18).toString('base64url')+'/'
 const pending=new Map(),boards=new Map()
 const controller=new AbortController()
 const directory=registry??(!opts.scan?{list:projectList,add:registerFromPage}:null)
 let authority,sweep
 function load(id){
  if(pending.has(id))return pending.get(id)
  const job=openBoard({...opts,project:id,signal:controller.signal,
   wake:id==='default'?opts.wake:undefined,mailDir:id===project?opts.mailDir:undefined})
   .then(board=>{
    if(controller.signal.aborted){board.stop();throw Error('服务已关闭')}
    boards.set(id,board)
    return board
   }).catch(error=>{pending.delete(id);throw error})
  pending.set(id,job)
  return job
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  function fail(status,msg=''){res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8'});res.end(msg)}
  const same=req.headers.origin==='http://'+authority
  if(req.headers.host!==authority||!req.url.startsWith(prefix)||req.headers.origin&&!same)return fail(403)
  if(req.method==='POST'&&(!same||req.headers['x-fox-post']!=='1'))return fail(403)
  const route=req.url.slice(prefix.length)
  try{
   if(directory&&route==='projects'){
    if(req.method==='GET'){
     res.setHeader('Content-Type','application/json')
     return res.end(JSON.stringify({initial:project,items:directory.list()}))
    }
    if(req.method!=='POST')return fail(405)
    if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return fail(415)
    let size=0
    const chunks=[]
    for await(const chunk of req){
     if((size+=chunk.length)>8192)return fail(413)
     chunks.push(chunk)
    }
    let item
    try{item=directory.add(JSON.parse(Buffer.concat(chunks).toString('utf8')))}
    catch(err){return fail(422,err.publicMessage||'请检查本机 Git 仓库路径、分支和可选目录。')}
    res.writeHead(201,{'Content-Type':'application/json'})
    return res.end(JSON.stringify(item))
   }
   const match=/^p\/([a-z0-9][a-z0-9_-]{0,47})\/(.+)$/.exec(route)
   const id=match?match[1]:project
   if(id!==project&&!pending.has(id)&&!directory?.list().some(p=>p.id===id))return fail(404)
   const board=await load(id)
   await board.handle(req,res,match?match[2]:route)
  }catch{if(!res.headersSent)fail(503);else res.end()}
 })
 function stop(){
  if(controller.signal.aborted)return
  opts.signal?.removeEventListener('abort',stop)
  controller.abort()
  clearInterval(sweep)
  for(const board of boards.values())board.stop()
  server.close()
  server.closeAllConnections()
 }
 if(opts.signal?.aborted)throw Error('窗口已关闭')
 opts.signal?.addEventListener('abort',stop,{once:true})
 try{
  const first=await load(project)
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok)})
  authority='127.0.0.1:'+server.address().port
  sweep=setInterval(()=>{
   for(const [id,board] of boards){
    if(id!==project&&board.unused()>30000){
     board.stop();boards.delete(id);pending.delete(id)
    }
   }
   if(idle&&pending.size===boards.size&&[...boards.values()].every(board=>board.unused()>idle))stop()
  },10000)
  return {url:'http://'+authority+prefix,stop,refresh:first.refresh}
 }catch(error){stop();throw error}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const app=await start({project:selectedProject(),preview:previewFor})
 console.log('[OK] Fox Post '+app.url+'\nCtrl+C to stop. Auto-stop after two minutes without a browser.')
 if(process.argv.includes('--open'))spawn('explorer.exe',[app.url],{windowsHide:true,stdio:'ignore'}).unref()
 process.once('SIGINT',app.stop)
 process.once('SIGTERM',app.stop)
}
