import {DatabaseSync} from 'node:sqlite'
import {profiles,saveDuties,initDuties} from './duties.mjs'
import {dutyState,dutyLog,dutyDetail,ownerAction} from './duty-access.mjs'
import {ownerName} from './mailbox.mjs'
import {createHash} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import fs from 'node:fs'

function describe(before,after){
 if(!before)return ['首次采集本机状态']
 const changes=[]
 function compare(left,right,key,signature,name){
  const old=new Map(left.map(x=>[key(x),x]))
  for(const b of right){
   const a=old.get(key(b))
   old.delete(key(b))
   if(!a||signature(a)!==signature(b))changes.push(name(b,a))
  }
  if(old.size)changes.push('本次不再收录 '+old.size+' 项 · '+[...old.keys()].slice(0,3).join('、'))
 }
 const refs=d=>[...d.main,...d.integrations,...d.branches]
 compare(refs(before),refs(after),b=>b.name,b=>JSON.stringify([b.sha,b.tracking,b.flow,b.devVersion,b.records.map(r=>[r.commit,r.verdict,r.tests])]),
   (b,a)=>b.name+' · '+(!a?'新分支':a.sha!==b.sha?a.sha.slice(0,9)+' → '+b.sha.slice(0,9):'登记或报告更新'))
 compare(before.messages,after.messages,m=>JSON.stringify([m.to,m.from,m.when,m.title]),m=>m.unread,
   (m,a)=>(a?(m.unread?'标为未读':'已读'):'新信')+' · 给 '+m.to+' · '+m.title)
 if(before.flowus?.attempted!==after.flowus?.attempted&&after.flowus)changes.push(after.flowus.problem?'FlowUs 同步失败':'FlowUs 已同步')
 compare(before.tasks,after.tasks,t=>t.id,t=>[t.start,t.done,t.status,t.code,t.quiet,t.hasReport].join('/'),
   t=>t.id+' · '+({normal:'正常退出',error:'异常退出',open:'无结束标记',unknown:'退出码未知'})[t.status])
 if(!changes.length)changes.push('来源文件或任务日志有更新')
 return changes
}
// 给没有打开桌面服务的调用方读取快照，不建表、不写入本机历史。
export function lastStoredSnapshot(file,repo){
 if(!fs.existsSync(file))return null
 const db=new DatabaseSync(file,{readOnly:true})
 try{
  db.exec('PRAGMA busy_timeout=1200')
  const row=db.prepare('SELECT content FROM snapshots WHERE project=? ORDER BY id DESC LIMIT 1').get(repo)
  return row?JSON.parse(gunzipSync(row.content).toString('utf8')):null
 }finally{db.close()}
}
export function chooseSnapshot(project,repo,stored,exported){
 return [stored,exported].filter(x=>x?.repo===repo&&(x.projectId??'default')===project&&
  Number.isFinite(x.generated)&&['main','branches','integrations','tasks','messages','warnings','diffs'].every(k=>Array.isArray(x[k])))
  .sort((a,b)=>b.generated-a.generated)[0]
}
export function openHistory(file){
 const db=new DatabaseSync(file)
 db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS snapshots(
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, generated INTEGER NOT NULL,
  fingerprint TEXT NOT NULL, changes TEXT NOT NULL, content BLOB NOT NULL
 );
 CREATE INDEX IF NOT EXISTS idx_project_snapshots ON snapshots(project,id);`)
 initDuties(db)
 const decode=row=>row?JSON.parse(gunzipSync(row.content).toString('utf8')):null
 const last=db.prepare('SELECT * FROM snapshots WHERE project=? ORDER BY id DESC LIMIT 1')
 const get=db.prepare('SELECT content FROM snapshots WHERE project=? AND id=?')
 const list=db.prepare('SELECT id,generated,changes FROM snapshots WHERE project=? ORDER BY id DESC')
 const write=db.prepare('INSERT INTO snapshots(project,generated,fingerprint,changes,content) VALUES(?,?,?,?,?)')
 const trim=db.prepare('DELETE FROM snapshots WHERE project=? AND id NOT IN (SELECT id FROM snapshots WHERE project=? ORDER BY id DESC LIMIT 100)')
 return {
  // 桌面版重开端口会变，形象偏好与来源快照分别保存。
  duties:(repo,names)=>profiles(db,repo,names),
  setDuties:(repo,names,input)=>saveDuties(db,repo,names,input,ownerName),
  dutyState:(repo,names)=>dutyState(db,repo,names),
  dutyLog:(repo,cursor)=>dutyLog(db,repo,cursor),
  dutyDetail:(repo,names,id)=>dutyDetail(db,repo,names,id),
  ownerAction:(repo,names,input)=>ownerAction(db,repo,names,input),
  crewMode:()=>db.prepare("SELECT value FROM ui_preferences WHERE key='crew'").get()?.value==='human'?'human':'animal',
  setCrewMode(mode){
   if(mode!=='animal'&&mode!=='human')throw Error('未知的伙伴形象')
   db.prepare("INSERT INTO ui_preferences VALUES('crew',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(mode)
  },
  portraits(repo,names){
   const getImage=db.prepare('SELECT value FROM ui_preferences WHERE key=?')
   return names.flatMap(name=>['animal','human'].flatMap(mode=>{
    const src=getImage.get(JSON.stringify(['avatar',repo,name,mode]))?.value
    return src?[{name,mode,src}]:[]
   }))
  },
  setPortrait(repo,name,mode,src){
   const key=JSON.stringify(['avatar',repo,name,mode])
   if(!src)db.prepare('DELETE FROM ui_preferences WHERE key=?').run(key)
   else db.prepare('INSERT INTO ui_preferences VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,src)
  },
  get:(repo,id)=>decode(get.get(repo,id)),
  list:repo=>list.all(repo).map(r=>({...r,changes:JSON.parse(r.changes)})),
  save(data){
   const {repo,generated,captured,...state}=data
   const fingerprint=createHash('sha256').update(JSON.stringify(state)).digest('hex')
   const old=last.get(repo)
   if(old?.fingerprint===fingerprint)return {id:old.id,changed:false}
   const diff=describe(decode(old),data)
   db.exec('BEGIN IMMEDIATE')
   try{
    const result=write.run(repo,generated,fingerprint,JSON.stringify(diff),gzipSync(JSON.stringify(data)))
    trim.run(repo,repo)
    db.exec('COMMIT')
    return {id:result.lastInsertRowid,changed:true}
   }catch(err){db.exec('ROLLBACK');throw err}
  },
  close:()=>db.close()
 }
}
