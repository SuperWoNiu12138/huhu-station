import {dataRoot} from './data-root.mjs'
// 信箱是原件。只有收件端的明确操作会产生回执，页面读取和后台扫描均无副作用。
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {parseLetters} from './mailbox.mjs'
import {recipients} from './partners.mjs'

export const receiptFile=path.join(dataRoot,'delivery.sqlite')
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const scope=mail=>digest(path.resolve(mail).toLowerCase())
export function letterId(to,m){
 const body=m.original.split(/\r?\n/).slice(1).join('\n').trim()
 return digest([to,m.from??null,m.when,m.title,body]).slice(0,24)
}

export function inbox(mail,to){
 const mailboxes=recipients(mail)
 if(!mailboxes.includes(to)||!mail)throw Error('需要有效的收件人和信箱目录')
 const file=path.resolve(mail,'给'+to+'.md')
 const st=fs.lstatSync(file)
 if(!st.isFile()||st.nlink!==1||fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase()||st.size>512000)
  throw Error('信箱不是普通文件或超过 512000 字节，请检查目录或先归档')
 const raw=new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(file))
 if(!raw.trim())throw Error('信箱为空，可能正在改写')
 const letters=parseLetters(raw,mailboxes).map(m=>({id:letterId(to,m),when:m.when,from:m.from,title:m.title,unread:m.unread}))
 if(new Set(letters.map(m=>m.id)).size!==letters.length)throw Error('有重复信件，无法唯一识别')
 return letters
}

export function receive({mail,to,op,ids=[],dbFile=receiptFile,now=Date.now()}){
 const letters=inbox(mail,to)
 if(op==='check'){
  if(ids.length)throw Error('查信时无需指定编号')
 }else if(!['ack','working'].includes(op)||!ids.length||ids.some(id=>!letters.some(m=>m.id===id))){
  throw Error('回执需要本信箱中仍存在的完整信件编号，请重新查信')
 }
 record(mail,to,op,ids,dbFile,now)
 return op==='check'?{to,checked:now,unread:letters.filter(m=>m.unread)}:{to,op,ids}
}

export function initDelivery(db){
 db.exec('CREATE TABLE IF NOT EXISTS checks(box TEXT,recipient TEXT,at INTEGER,PRIMARY KEY(box,recipient));'+
  'CREATE TABLE IF NOT EXISTS receipts(box TEXT,recipient TEXT,id TEXT,received INTEGER,working INTEGER,PRIMARY KEY(box,recipient,id))')
}
// 调用方持有同一笔写事务。重复签收保留第一次签收时间。
export function recordReceipt(db,mail,to,id,now,working=false){
 const sql='INSERT INTO receipts VALUES(?,?,?,?,?) ON CONFLICT(box,recipient,id) DO UPDATE SET working=coalesce(working,excluded.working)'
 db.prepare(sql).run(scope(mail),to,id,now,working?now:null)
}
function record(mail,to,op,ids,dbFile,now){
 const box=scope(mail)
 const db=new DatabaseSync(dbFile)
 try{
  db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
  initDelivery(db)
  if(op==='end'){
   // 使用本轮最后一次成功心跳作标识，迟到的旧进程退出不能盖住新一轮。
   db.prepare('INSERT INTO checks SELECT box,?,at FROM checks WHERE box=? AND recipient=? AND at=? ON CONFLICT(box,recipient) DO UPDATE SET at=excluded.at')
    .run('end:'+to,box,'watch:'+to,now)
  }else if(op==='check'||op==='watch'){
   const key=op==='watch'?'watch:'+to:to
   db.prepare('INSERT INTO checks VALUES(?,?,?) ON CONFLICT(box,recipient) DO UPDATE SET at=max(at,excluded.at)').run(box,key,now)
   if(op==='watch')db.prepare('DELETE FROM checks WHERE box=? AND recipient=?').run(box,'end:'+to)
  }else{
   for(const id of ids)recordReceipt(db,mail,to,id,now,op==='working')
  }
  db.exec('COMMIT')
 }finally{db.close()}
}

// 只返回本信箱现有信件的回执，不返回正文、标题或其他项目数据。
export function deliveryView(mail,messages,dbFile=receiptFile,mailboxes=recipients(mail)){
 if(!mail)return null
 const view={checks:{},receipts:{}}
 if(!fs.existsSync(dbFile))return view
 const db=new DatabaseSync(dbFile,{readOnly:true})
 try{
  const box=scope(mail)
  db.exec('PRAGMA busy_timeout=1500')
  const ended=new Map()
  for(const row of db.prepare('SELECT recipient,at FROM checks WHERE box=?').all(box)){
   if(mailboxes.includes(row.recipient))view.checks[row.recipient]=row.at
   else if(row.recipient.startsWith('watch:')&&mailboxes.includes(row.recipient.slice(6))){
    view.watches??={}
    view.watches[row.recipient.slice(6)]=row.at
   }else if(row.recipient.startsWith('end:')&&mailboxes.includes(row.recipient.slice(4))){
    ended.set(row.recipient.slice(4),row.at)
   }
  }
  for(const [to,stamp] of ended)if(view.watches?.[to]===stamp){
   view.ended??={}
   view.ended[to]=true
  }
  const visible=new Map(messages.map(m=>[m.deliveryId,m.to]))
  for(const {id,recipient,received,working} of db.prepare('SELECT id,recipient,received,working FROM receipts WHERE box=?').all(box)){
   if(visible.get(id)===recipient)view.receipts[id]={received,working}
  }
  return view
 }finally{db.close()}
}

// 有些客户端只在后台命令退出时唤醒会话。首次检查也可能同步发现积压信件。
export async function waitForMail(options, timeoutMs){
 const {promise,resolve}=Promise.withResolvers()
 const stop=monitor({...options,notify:resolve})
 const timer=setTimeout(()=>resolve(null),timeoutMs)
 try{return await promise}
 finally{clearTimeout(timer);stop()}
}

// 只向订阅会话输出固定格式的数量提示。监听失败或目录被替换时，由定时核对补足。
export function monitor({mail,to,notify,dbFile,interval=15000,debounce=400,onScan,heartbeatInterval=14000,maxRecordErrors=3}){
 if(!mail||!recipients(mail).includes(to))throw Error('未指定有效信箱')
 let seen=new Set(),failed=false,watcher,timer,closed=false,lastRecorded=0,lastAttempt=0,recordFailures=0,recordNotified=false
 function check(){
  if(closed)return
  try{
   const pending=inbox(mail,to).filter(m=>m.unread)
   const next=new Set(pending.map(m=>m.id))
   if(pending.some(m=>!seen.has(m.id)))notify({to,unread:pending.length})
   seen=next
   failed=false
   // 最近一次成功复查只证明脚本在工作，独立于收件人调用 check 和 ack 的时间。
   // 偶发回执库撞锁不立刻中断监听，按心跳间隔连续失败达到阈值（默认 3 次）才报 receiptUnavailable。
   const now=Date.now()
   if(dbFile&&now-lastAttempt>=heartbeatInterval){
    lastAttempt=now
    try{
     record(mail,to,'watch',[],dbFile,now)
     lastRecorded=now
     recordFailures=0
     recordNotified=false
    }catch{
     recordFailures++
     if(recordFailures>=maxRecordErrors&&!recordNotified){
      recordNotified=true
      notify({to,receiptUnavailable:true})
     }
    }
   }
   onScan?.([...next],recordFailures?'db':null)
  }catch{
   // 文件不可读时仍报告监听进程存活，避免桌面端把一次读取错误当成进程丢失。
   onScan?.([],'mail')
   if(!failed)notify({to,unavailable:true})
   failed=true
  }
 }
 function listen(){
  if(watcher||closed)return
  try{
   watcher=fs.watch(mail,(_,name)=>{
    if(name&&String(name).toLowerCase()!==('给'+to+'.md').toLowerCase())return
    clearTimeout(timer)
    timer=setTimeout(check,debounce)
   })
   watcher.on('error',()=>{watcher?.close();watcher=undefined})
  }catch{/* 目录恢复后重试 */}
 }
 listen()
 check()
 const sweep=setInterval(()=>{listen();check()},interval)
 return ()=>{
  if(closed)return
  closed=true;watcher?.close();clearInterval(sweep);clearTimeout(timer)
  if(lastRecorded&&fs.existsSync(dbFile)){
   try{record(mail,to,'end',[],dbFile,lastRecorded)}catch{/* 中断或无法写入时由心跳超时兜底。 */}
  }
 }
}
