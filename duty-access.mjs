import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {ownerName} from './mailbox.mjs'
import {applyChanges,changesFor,initDuties,invalid,logDuty,profiles,transact} from './duties.mjs'

const fields='id,at,kind,actor,subject,note,origin,targets'
const resolution="SELECT kind FROM duty_events WHERE repo=? AND origin=? AND kind IN ('approve','deny')"
const pending="kind='request' AND NOT EXISTS (SELECT 1 FROM duty_events r WHERE r.repo=e.repo AND r.origin=e.id AND r.kind IN ('approve','deny'))"
const unpack=e=>({...e,targets:JSON.parse(e.targets)})
function getEvent(db,repo,id){
 if(!Number.isSafeInteger(id)||id<1)invalid('分工记录编号无效。')
 const row=db.prepare('SELECT '+fields+',changes FROM duty_events WHERE repo=? AND id=?').get(repo,id)
 if(!row)invalid('当前项目没有这条分工记录。')
 return {...unpack(row),changes:JSON.parse(row.changes)}
}
function grant(db,repo,name){
 const latest=db.prepare("SELECT id,kind FROM duty_events WHERE repo=? AND subject=? AND kind IN ('grant','revoke') ORDER BY id DESC LIMIT 1").get(repo,name)
 return {name,admin:latest?.kind==='grant',revision:latest?.id??0}
}
export function dutyState(db,repo,names){
 return {profiles:profiles(db,repo,names),grants:names.map(n=>grant(db,repo,n)),
  latest:db.prepare('SELECT max(id) AS latest FROM duty_events WHERE repo=?').get(repo).latest??0,
  pending:db.prepare('SELECT '+fields+' FROM duty_events e WHERE repo=? AND '+pending+' ORDER BY id DESC').all(repo).map(unpack)}
}
export function dutyLog(db,repo,before=Number.MAX_SAFE_INTEGER){
 if(!Number.isSafeInteger(before)||before<1)invalid('请检查记录编号。')
 const list=db.prepare('SELECT '+fields+' FROM duty_events WHERE repo=? AND id<? ORDER BY id DESC LIMIT 26').all(repo,before)
 return {items:list.slice(0,25).map(unpack),more:list.length>25}
}
export function dutyDetail(db,repo,names,id){
 const row=getEvent(db,repo,id)
 const current=profiles(db,repo,row.targets)
 const active=row.targets.every(n=>names.includes(n))
 const decision=row.kind==='request'?db.prepare(resolution).get(repo,id)?.kind:null
 const stale=!active||!names.includes(row.actor)||row.changes.some(({before},i)=>!isDeepStrictEqual(before,current[i]))
 // 恢复永远新建一个版本，不退回版本号。界面要预览的是“当前内容 → 历史改动前”。
 const restore=active&&['edit','self','admin','approve','restore'].includes(row.kind)?
  row.changes.map(({before},i)=>({before:current[i],after:{...before,revision:current[i].revision+1}})):[]
 return {...row,decision:decision??null,stale:row.kind==='request'&&stale,restore}
}

// 唯一的授权管理入口只接到站长页面。权限版本来自最近一次授权变动，独立于分工版本。
export function ownerAction(db,repo,names,input){
 return transact(db,()=>{
  const {action,name,revision,id,revisions}=input??{}
  const record=details=>({eventId:logDuty(db,repo,{kind:action,actor:ownerName,...details})})
  if(action==='grant'||action==='revoke'){
   if(!names.includes(name))invalid('请指定本项目的伙伴。')
   const state=grant(db,repo,name)
   if(state.revision!==revision||state.admin===(action==='grant'))invalid('权限已变化，请刷新后核对。')
   return record({subject:name})
  }
  const row=dutyDetail(db,repo,names,id)
  if(action==='approve'||action==='deny'){
   if(row.kind!=='request'||row.decision)invalid('这份申请已经处理或不存在。')
   if(action==='approve'){
    if(row.stale)invalid('分工或伙伴已变化，整批未应用。请让伙伴按最新版本重新提交。')
    applyChanges(db,repo,row.changes)
   }
   return record({subject:row.actor,origin:id,changes:row.changes,note:row.note})
  }
  if(action==='restore'){
   if(!row.restore.length||!isDeepStrictEqual(revisions,row.restore.map(c=>c.before.revision)))invalid('分工已变化或不能恢复，请重新预览。')
   applyChanges(db,repo,row.restore)
   return record({origin:id,changes:row.restore})
  }
  invalid('无法识别这个分工操作。')
 })
}

// MCP 身份由启动参数固定，工具调用不能指定申请人、批准人或授权状态。
export function proposeDuties(file,repo,names,actor,inputs,reason=''){
 if(!names.includes(actor)||actor===ownerName)invalid('当前伙伴未登记。')
 const db=new DatabaseSync(file)
 try{
  db.exec('PRAGMA busy_timeout=5000')
  initDuties(db)
  return transact(db,()=>{
   const changes=changesFor(db,repo,names,inputs)
   const self=changes.every(c=>c.before.name===actor)
   const kind=self?'self':grant(db,repo,actor).admin?'admin':'request'
   if(kind==='request'){
    const prior=db.prepare('SELECT id FROM duty_events e WHERE repo=? AND actor=? AND changes=? AND note=? AND '+pending).get(repo,actor,JSON.stringify(changes),reason.trim())
    if(prior)return {status:'pending',requestId:prior.id}
   }else applyChanges(db,repo,changes)
   const eventId=logDuty(db,repo,{kind,actor,changes,note:reason})
   return kind==='request'?{status:'pending',requestId:eventId}:
    {status:'applied',eventId,revisions:changes.map(({after})=>({name:after.name,revision:after.revision}))}
  })
 }finally{db.close()}
}
export function roleAccess(file,repo,actor,requestId){
 const empty={admin:false}
 if(!fs.existsSync(file)&&requestId===undefined)return empty
 const db=new DatabaseSync(file,{readOnly:true})
 try{
  db.exec('PRAGMA busy_timeout=3000')
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='duty_events'").get()){
   if(requestId!==undefined)invalid('没有该申请。')
   return empty
  }
  const result={admin:grant(db,repo,actor).admin}
  if(requestId!==undefined){
   const row=getEvent(db,repo,requestId)
   if(row.kind!=='request'||row.actor!==actor)invalid('只能查询本人在本项目提交的申请。')
   const kind=db.prepare(resolution).get(repo,requestId)?.kind
   result.request={id:requestId,status:kind==='approve'?'applied':kind==='deny'?'denied':'pending'}
  }
  return result
 }finally{db.close()}
}
