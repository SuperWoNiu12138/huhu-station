import {dataRoot} from './data-root.mjs'
// 按仓库和伙伴保存人工说明。模型名与子代理名是用户填写的描述，不能用来启动进程。
import fs from 'node:fs'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'

function defaults(name){
 const mission=new Map([
  ['Claude','统筹项目，协调分支，复核改动和测试结果。'],
  ['Codex','梳理方案，负责开发、调试和代码复核。'],
  ['Gemini','设计视觉形象，打磨界面、文案与演示素材。']
 ])
 return {name,revision:0,mission:mission.get(name)??'',models:[],delegates:[],report:'说明完成了什么、如何验证、还有哪些问题。'}
}
const key=(repo,name)=>JSON.stringify(['duties',repo,name])
export function profiles(db,repo,names){
 const read=db.prepare('SELECT value FROM ui_preferences WHERE key=?')
 return names.map(name=>{
  const row=read.get(key(repo,name))
  return row?JSON.parse(row.value):defaults(name)
 })
}
export function listDuties(repo,names,file=path.join(dataRoot,'history.sqlite')){
 if(!fs.existsSync(file))return names.map(defaults)
 const db=new DatabaseSync(file,{readOnly:true})
 try{return profiles(db,repo,names)}finally{db.close()}
}
export function invalid(msg){throw Object.assign(new Error(msg),{publicMessage:msg})}
function clean(s,max=600,required=false){
 if(typeof s!=='string'||s.length>max||s.includes('\0')||(required&&!s.trim()))invalid('请填写完整的名称和职责，并检查字数。')
 return s.trim()
}
function rows(list){
 if(!Array.isArray(list))invalid('请检查分工列表。')
 const seen=new Set()
 return list.map(item=>{
  const name=clean(item?.name,80,true),scope=clean(item?.scope,400,true)
  if(seen.has(name.toLowerCase()))invalid('同一组里有重复名称，请合并职责或更换名称。')
  seen.add(name.toLowerCase())
  return {name,scope}
 })
}
function normalizeDuty(names,input){
 const {name,revision,mission,models,delegates,report}=input??{}
 if(!names.includes(name)||!Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(revision+1))invalid('请选择当前项目的伙伴并核对版本。')
 return {name,revision:revision+1,mission:clean(mission,600,true),models:rows(models),delegates:rows(delegates),report:clean(report)}
}
export function initDuties(db){
 db.exec(`CREATE TABLE IF NOT EXISTS ui_preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS duty_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,repo TEXT NOT NULL,at INTEGER NOT NULL,
  kind TEXT NOT NULL,actor TEXT NOT NULL,subject TEXT NOT NULL,note TEXT NOT NULL,
  origin INTEGER,targets TEXT NOT NULL,changes TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS duty_repo ON duty_events(repo,id);
 CREATE INDEX IF NOT EXISTS duty_origin ON duty_events(repo,origin);
 CREATE UNIQUE INDEX IF NOT EXISTS duty_once ON duty_events(origin) WHERE kind IN ('approve','deny');`)
}
export function transact(db,fn){
 db.exec('BEGIN IMMEDIATE')
 try{
  const result=fn()
  db.exec('COMMIT')
  return result
 }catch(e){db.exec('ROLLBACK');throw e}
}
export function changesFor(db,repo,names,inputs){
 if(!Array.isArray(inputs)||!inputs.length||inputs.length>names.length)invalid('请提交至少一位已登记伙伴的分工。')
 const next=inputs.map(item=>normalizeDuty(names,item))
 const targets=next.map(item=>item.name)
 if(new Set(targets).size!==targets.length)invalid('一批分工里不能重复指定同一位伙伴。')
 return profiles(db,repo,targets).map((before,i)=>{
  const after=next[i]
  if(before.revision+1!==after.revision)invalid(after.name+' 的分工已更新，请读取最新版本后再操作。')
  return {before,after}
 })
}
export function applyChanges(db,repo,changes){
 const put=db.prepare('INSERT INTO ui_preferences VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
 for(const {after} of changes)put.run(key(repo,after.name),JSON.stringify(after))
}
export function logDuty(db,repo,{kind,actor,subject='',note='',origin=null,changes=[]}){
 const targets=changes.map(c=>c.before.name)
 const write=db.prepare('INSERT INTO duty_events(repo,at,kind,actor,subject,note,origin,targets,changes) VALUES(?,?,?,?,?,?,?,?,?)')
 return write.run(repo,Date.now(),kind,actor,subject,clean(note),origin,JSON.stringify(targets),JSON.stringify(changes)).lastInsertRowid
}
export function saveDuties(db,repo,names,input,actor='本机'){
 initDuties(db)
 return transact(db,()=>{
  const changes=changesFor(db,repo,names,[input])
  applyChanges(db,repo,changes)
  logDuty(db,repo,{kind:'edit',actor,changes})
  return changes[0].after
 })
}
