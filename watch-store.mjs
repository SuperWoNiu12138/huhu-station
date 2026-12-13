// 只存绑定和提醒记录。信件本身、查收回执仍由 delivery.mjs 管理。
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {scope,receiptFile,initDelivery} from './delivery.mjs'
import {heartbeatMs} from './presence.mjs'

export const validThread=id=>typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
export function watchStore(mail,dbFile=receiptFile){
 const box=scope(mail)
 function use(write,fn,init=false){
  if(!init&&!existsSync(dbFile))return null
  const db=new DatabaseSync(dbFile,{readOnly:!write})
  try{
   db.exec('PRAGMA busy_timeout=2000')
   if(write)db.exec('BEGIN IMMEDIATE')
   if(init)initDelivery(db)
   if(init)db.exec(
    'CREATE TABLE IF NOT EXISTS codex_watch(box TEXT PRIMARY KEY, thread TEXT, enabled INTEGER, owner TEXT, beat INTEGER, problem TEXT);'+
    'CREATE TABLE IF NOT EXISTS codex_alerts(box TEXT,id TEXT,state TEXT,at INTEGER,PRIMARY KEY(box,id))')
   else if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='codex_watch'").get())return null
   const row=db.prepare('SELECT * FROM codex_watch WHERE box=?').get(box)
   const result=fn(db,row)
   if(write)db.exec('COMMIT')
   return result
  }finally{db.close()}
 }
 const fresh=row=>!!row?.owner&&row.beat>Date.now()-heartbeatMs
 function bind(id){
  if(!validThread(id))throw Error('请提供本机 Codex 会话 ID')
  use(true,(db,row)=>{
   if(row?.thread!==id&&row?.enabled)throw Error('请先暂停原会话的监听')
   db.prepare('INSERT INTO codex_watch VALUES(?,?,1,NULL,NULL,NULL) ON CONFLICT(box) DO UPDATE SET thread=excluded.thread,enabled=1').run(box,id)
  },true)
 }
 function action(op){
  return use(true,(db,row)=>{
   if(!row)throw Error('未绑定 Codex')
   if(op==='pause')db.prepare('UPDATE codex_watch SET enabled=0,owner=NULL,beat=NULL WHERE box=?').run(box)
   else if(op==='resume')db.prepare('UPDATE codex_watch SET enabled=1 WHERE box=?').run(box)
   else if(op==='retry'&&row.enabled)db.prepare("DELETE FROM codex_alerts WHERE box=? AND state='failed'").run(box)
   else throw Error('不支持的控制操作')
   return true
  })
 }
 function status(currentThread){
  return use(false,(db,row)=>{
   if(!row)return null
   const stats=db.prepare(`SELECT max(CASE WHEN a.state='queued' THEN a.at END) queuedAt,
    count(CASE WHEN a.state='failed' AND r.id IS NULL THEN 1 END) failed,
    count(CASE WHEN a.state='uncertain' AND r.id IS NULL THEN 1 END) uncertain
    FROM codex_alerts a LEFT JOIN receipts r ON r.box=a.box AND r.id=a.id AND r.recipient='Codex'
    WHERE a.box=?`).get(box)
   const result={target:row.thread.slice(-8),enabled:!!row.enabled,running:fresh(row),problem:row.problem,...stats}
   // 仅调用方主动提供当前会话时做完整匹配。页面只显示尾号，不返回绑定编号。
   if(currentThread!==undefined)result.current=validThread(currentThread)?currentThread===row.thread:null
   return result
  })
 }
 // 抢占和每批信件认领都在写事务内。过期进程即使恢复也无法再发新通知。
 function acquire(){
  const owner=randomUUID()
  return use(true,(db,row)=>{
   if(!row?.enabled||fresh(row))return null
   db.prepare("UPDATE codex_alerts SET state='uncertain' WHERE box=? AND state='sending'").run(box)
   db.prepare('UPDATE codex_watch SET owner=?,beat=?,problem=NULL WHERE box=?').run(owner,Date.now(),box)
   return owner
  })
 }
 function pulse(owner,problem=null){
  return use(true,db=>db.prepare('UPDATE codex_watch SET beat=?,problem=? WHERE box=? AND owner=?').run(Date.now(),problem,box,owner).changes===1)
 }
 function owns(owner){return use(false,(_,row)=>row?.owner===owner)}
 function release(owner){
  use(true,db=>db.prepare('UPDATE codex_watch SET owner=NULL,beat=NULL WHERE box=? AND owner=?').run(box,owner))
 }
 function claim(owner,ids){
  return use(true,(db,row)=>{
   if(row?.owner!==owner||!row.enabled)return null
   const ack=db.prepare("SELECT 1 FROM receipts WHERE box=? AND recipient='Codex' AND id=?")
   const insert=db.prepare("INSERT OR IGNORE INTO codex_alerts VALUES(?,?,'sending',?)")
   const now=Date.now()
   const batch=ids.filter(id=>!ack.get(box,id)&&insert.run(box,id,now).changes>0)
   return batch.length?{ids:batch,thread:row.thread}:null
  })
 }
 function finish(ids,state){
  use(true,db=>{
   const update=db.prepare("UPDATE codex_alerts SET state=?,at=? WHERE box=? AND id=? AND state IN ('sending','uncertain')")
   for(const id of ids)update.run(state,Date.now(),box,id)
  })
 }
 return {bind,action,status,acquire,pulse,owns,release,claim,finish}
}
