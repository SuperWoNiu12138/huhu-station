import {dataRoot} from './data-root.mjs'
// 仅使用 FlowUs 数据库查询接口。访问凭据只在请求时从本机文件读取。
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {config,selectedProject} from './projects.mjs'
import {branchMentions} from './branch-evidence.mjs'

const local=path.join(dataRoot,'local')
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const running=new Map()
const fail=message=>{throw Object.assign(Error(message),{safe:message})}

function cacheFile(cfg,folder){
 if(!/^[a-z0-9][a-z0-9_-]*$/.test(cfg.id)||!uuid.test(cfg.flowus.databaseId))fail('请检查 FlowUs 配置。')
 return path.join(folder,'flowus-'+cfg.id+'.json')
}
function selected(p){
 if(!p||!['select','status'].includes(p.type))fail('FlowUs 审核或状态列已变化，请核对表结构。')
 const value=p[p.type]?.name
 return typeof value==='string'?value.slice(0,64):''
}
export function reduceRecord(row){
 const props=row.properties
 if(!uuid.test(row.id)||props?.['分支和提交']?.type!=='rich_text'||!Array.isArray(props['分支和提交'].rich_text))
  fail('无法识别 FlowUs 任务表的分支列。')
 const text=props['分支和提交'].rich_text.map(r=>r.plain_text??r.text?.content??'').join('')
 // 丢弃原始文本、成员、任务说明和审核意见。
 return {id:row.id,review:selected(props['审核']),status:selected(props['状态']),refs:branchMentions(text)}
}
export async function queryFlow(dbId,token,request=fetch,signal){
 if(!uuid.test(dbId))fail('FlowUs 表编号无效。')
 const url='https://api.flowus.cn/v2/databases/'+dbId+'/query'
 const rows=new Map(),seen=new Set()
 let cursor
 for(;;){
  if(seen.has(cursor)||seen.size>=100)fail('FlowUs 分页异常，未采用不完整结果。')
  seen.add(cursor)
  const body=JSON.stringify({page_size:100,start_cursor:cursor})
  let res
  for(let attempt=0;attempt<2;attempt++){
   try{
    res=await request(url,{method:'POST',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])]),
     headers:{'content-type':'application/json',authorization:'Bearer '+token},body})
   }catch{
    if(signal?.aborted||attempt)fail('暂时无法连接 FlowUs。')
    await wait(650,undefined,{signal})
    continue
   }
   if(res.ok)break
   await res.body?.cancel()
   if(!attempt&&[429,502,503,504].includes(res.status)){await wait(1300,undefined,{signal});continue}
   fail([401,403].includes(res.status)?'FlowUs 无读取权限，请核对凭据和任务表授权。':'FlowUs 查询失败（HTTP '+res.status+'）。')
  }
  const page=await res.json()
  if(!Array.isArray(page.results)||typeof page.has_more!=='boolean')fail('FlowUs 返回格式异常。')
  for(const row of page.results){
   if(row.in_trash||row.archived)continue
   const clean=reduceRecord(row)
   rows.set(clean.id,clean)
  }
  if(!page.has_more)return [...rows.values()]
  cursor=page.next_cursor
  if(!cursor||typeof cursor!=='string')fail('FlowUs 未返回下一页编号。')
  if(request===fetch)await wait(360,undefined,{signal})
 }
}

export function flowCache(cfg,folder=local){
 if(!cfg.flowus)return null
 let data={}
 try{
  const saved=JSON.parse(fs.readFileSync(cacheFile(cfg,folder),'utf8'))
  if(saved.version===1&&saved.databaseId===cfg.flowus.databaseId&&saved.repo===cfg.repo&&Array.isArray(saved.rows))data=saved
 }catch{/* 首次使用无缓存，界面提示同步。 */}
 const {rows=[],fetched=0,attempted=0,problem=''}=data
 return {rows,meta:{fetched,attempted,problem,count:rows.length}}
}

async function refresh(cfg,folder,request,signal){
 const {databaseId,tokenFile}=cfg.flowus
 const file=cacheFile(cfg,folder)
 const previous=flowCache(cfg,folder)
 let rows=previous.rows,fetched=previous.meta.fetched,problem=''
 try{
  if(!path.isAbsolute(tokenFile)||!fs.lstatSync(tokenFile).isFile()||fs.statSync(tokenFile).size>16384)fail('请检查 FlowUs 凭据文件。')
  const token=fs.readFileSync(tokenFile,'utf8').trim()
  if(!/^[A-Za-z0-9._~+/-]+=*$/.test(token))fail('请核对 FlowUs 凭据格式。')
  rows=await queryFlow(databaseId,token,request,signal)
  fetched=Date.now()
 }catch(e){problem=e.safe||'FlowUs 读取失败，请检查配置和网络。'}
 if(signal?.aborted)throw Error('已停止同步')
 const attempted=Date.now()
 fs.mkdirSync(folder,{recursive:true})
 const tmp=file+'.'+randomUUID()+'.tmp'
 try{
  fs.writeFileSync(tmp,JSON.stringify({version:1,databaseId,repo:cfg.repo,rows,fetched,attempted,problem}),{flag:'wx'})
  fs.renameSync(tmp,file)
 }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
 return {fetched,attempted,problem,count:rows.length}
}
export function refreshFlow(cfg,{folder=local,request=fetch,signal,manual=false}={}){
 const key=cacheFile(cfg,folder)
 if(running.has(key))return running.get(key)
 const {meta}=flowCache(cfg,folder)
 if(!manual&&meta.attempted&&Date.now()-meta.attempted<600000)return Promise.resolve(meta)
 const task=refresh(cfg,folder,request,signal).finally(()=>running.delete(key))
 running.set(key,task)
 return task
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const cfg=config(selectedProject())
 if(!cfg.flowus)throw Error('本项目未配置 FlowUs。')
 const result=await refreshFlow(cfg,{manual:true})
 console.log(JSON.stringify(result))
 if(result.problem)process.exitCode=1
}
