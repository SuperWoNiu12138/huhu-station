import {dataRoot} from './data-root.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {parseArgs} from 'node:util'
import {briefing,formatBriefing} from './briefing.mjs'
import {config,gitAt,projectList,selectedProject,snapshotFile} from './projects.mjs'
import {validPartner} from './mailbox.mjs'

function canonical(dir){
 const p=fs.realpathSync.native(dir)
 return process.platform==='win32'?p.toLowerCase():p
}
function common(dir){
 try{return canonical(gitAt(dir,'rev-parse','--path-format=absolute','--git-common-dir'))}
 catch{return null}
}
// 按实际 Git 仓库匹配，避免同名前缀、嵌套仓库或无关目录读到默认项目。
export function projectAt(cwd,entries=projectList()){
 if(!cwd||!path.isAbsolute(cwd)||/^[\\/]{2}/.test(cwd))return null
 const here=common(cwd)
 if(!here)return null
 const hits=entries.filter(p=>common(p.repo)===here)
 return hits.length===1?hits[0].id:null
}
export function briefingCLI(args){
 const {values:v,tokens}=parseArgs({args,tokens:true,options:{partner:{type:'string'},cwd:{type:'string'},
  project:{type:'string'},json:{type:'boolean'},'session-start':{type:'boolean'}}})
 const hook=v['session-start']
 if(!validPartner(v.partner)||tokens.length!==Object.keys(v).length||
  ['cwd','project','session-start'].filter(key=>key in v).length>1||hook&&v.json)
  throw Error('请指定 --partner，并从 --project、--cwd 和 --session-start 中选择一种定位方式。')
 try{
  const cwd=hook?JSON.parse(fs.readFileSync(0,'utf8')).cwd:v.cwd??process.cwd()
  const id=v.project!==undefined?selectedProject(args):projectAt(cwd)
  if(!id){
   if(hook)return
   throw Error('当前目录未匹配已登记的唯一项目。')
  }
  const b=briefing({project:config(id),partner:v.partner,historyFile:path.join(dataRoot,'history.sqlite'),snapshot:snapshotFile(id)})
  if(hook)return process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:formatBriefing(b)}}))
  console.log(v.json?JSON.stringify(b):formatBriefing(b))
 }catch(e){
  if(!hook)throw e
  // 不向无关项目注入任何信息，不因驿站缺失而打断客户会话。
 }
}
