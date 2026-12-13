// 本地只读看板原型。只向工具自身目录写快照。
import fs from 'node:fs'
import {parseLetters,ownerName} from './mailbox.mjs'
import {letterKind} from './correspondence.mjs'
import {recipients} from './partners.mjs'
import {readFields} from './markers.mjs'
import {letterId} from './delivery.mjs'
import path from 'node:path'
import {config,gitAt,selectedProject} from './projects.mjs'
import {parseWorktrees,scanWorkspaces,taskWorkMatcher} from './workspaces.mjs'
import {capture,commitGraph} from './graph.mjs'
import {attachEvidence} from './branch-evidence.mjs'
import {flowCache} from './flowus.mjs'
import {reportFile} from './task-scope.mjs'
import {verifiedIndex,matchReports,matchLetters} from './verified.mjs'
import {pathToFileURL} from 'node:url'
import {parseHeader, classify, makeTrend} from './core.mjs'
const cfg=config(selectedProject()), {repo,jobs,mail,quietMinutes,primary,id:projectId}=cfg, warnings=[]
const git=(...args)=>gitAt(repo,...args)
const lines=s=>s?s.split(/\r?\n/):[]
const {initial,worktrees:treeText,captured}=capture(git)
const heads=lines(initial).map(s=>s.split('\t')).filter(r=>!r[3]).map(([ref,sha,time])=>({ref,sha,time:Number(time)*1000,name:ref.replace(/^refs\/(heads|remotes)\//,''),remote:ref.startsWith('refs/remotes/'),records:[]}))
const byName=new Map(heads.map(b=>[b.name,b]))
if(byName.size!==heads.length)throw Error('分支同名，请核对本地和远端跟踪分支')
const dev=byName.get(primary),master=byName.get('master'),origin=byName.get('origin/'+primary)
if(!dev)throw Error('未找到基线分支，请检查项目配置')
const integrations=heads.filter(b=>b!==dev&&(b.name===cfg.integration||!cfg.integration&&b.name.startsWith('integ/')))
const integ=integrations.find(b=>b.name===cfg.integration) || integrations[0]
if(cfg.integration&&integ?.name!==cfg.integration)warnings.push('未找到指定集成分支，当前使用 '+(integ?.name||'空目标')+'。可在 settings.json 更换。')
const main=heads.filter(b=>!integrations.includes(b)&&[primary,'master','origin/'+primary,'origin/master'].includes(b.name))
const branches=heads.filter(b=>!main.includes(b)&&!integrations.includes(b))
const trees=parseWorktrees(treeText)
const workHint=taskWorkMatcher(repo,trees,cfg.worktreeSiblings===true)
for(const tree of trees){
 const b=byName.get(tree.branch)
 if(b)b.work=tree.path
}
const {merged,ancestry,paths,commits}=commitGraph(repo,heads)
for(const [key,t] of Object.entries({integration:integ,dev,master})){
 const set=t?merged(t.sha):null
 for(const b of heads)b[key]=set?.has(b.ref)??null
}
const flow=flowCache(cfg)
attachEvidence(heads,flow?.rows??[],primary==='dev'?{devChain:ancestry(dev.sha),commits,
 mergeLog:git('log',dev.sha,'--merges','--no-show-signature','--format=%H%x09%ct%x09%s')}:undefined)
function compare(base,tip){
 if(!base||!tip||base===tip)return null
 const [behind,ahead]=git('rev-list','--left-right','--count',base.sha+'...'+tip.sha).split(/\s+/).map(Number)
 const log=(l,r)=>lines(git('log','-1000','--format=%H%x09%ct',l.sha+'..'+r.sha)).map(s=>{const [sha,time]=s.split('\t');return {sha,time:Number(time)*1000}})
 return {base:base.name,tip:tip.name,behind,ahead,added:ahead?log(base,tip):[],missing:behind?log(tip,base):[]}
}
const release=heads.find(b=>b.name.startsWith('release/'))
const diffs=[compare(dev,integ),compare(origin,dev),compare(master,dev),compare(byName.get('origin/master'),master),
 ...integrations.filter(b=>b!==integ).map(b=>compare(dev,b)), compare(master,release)].filter(Boolean)
let trend=[]
if(integ){
 const base=git('merge-base',dev.sha,integ.sha),span=base+'..'+integ.sha
 trend=makeTrend(branches,merged(base),base,lines(git('rev-list','--reverse','--first-parent','--merges',span)),lines(git('rev-list','--parents',span)),integ.sha)
}
const stat=f=>{try{const st=fs.lstatSync(f);return !st.isSymbolicLink()?st:null}catch{return null}}
const folders=dir=>stat(dir)?.isDirectory()?fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()&&!d.isSymbolicLink()).map(d=>d.name):[]
function read(f,limit=65536){
 if(!stat(f)?.isFile())return ''
 const fd=fs.openSync(f,'r')
 try{const bytes=Buffer.alloc(limit),n=fs.readSync(fd,bytes)
 return bytes.toString(bytes[0]===255&&bytes[1]===254?'utf16le':'utf8',0,n).replace(/^\uFEFF/,'')
 }finally{fs.closeSync(fd)}
}
function link(f){
 const s=stat(f)
 if(!s?.isFile()||!/\.(md|txt|log)$/i.test(f))return null
 return {file:path.basename(f),url:pathToFileURL(f).href,mtime:Math.round(s.mtimeMs)}
}
const board=mail&&path.join(mail,'进行中.md')
const unlinked=[]
for(const l of lines(read(board))){
 const row=l.split('|').slice(1,-1).map(x=>x.trim().replaceAll('`',''))
 if(row.length!==4||row[0]==='分支'||/^[-:]+$/.test(row[0]))continue
 const [,scope,owner,progress]=row
 for(const label of row[0].split('、').map(s=>s.trim())){
  const b=byName.get(label)
  if(b)b.tracking={scope,owner,progress}
  else unlinked.push({label,owner,scope,progress})
 }
}
if(board&&!link(board))warnings.push('没有读到进行中.md，负责人和登记状态留空。')
if(jobs&&!stat(jobs)?.isDirectory())warnings.push('任务根目录不可用。')
// 不收录任务正文、最后回复或日志内容。只取退出码、时间、对应目录和本地报告链接。
const reports=new Set(),tasks=[],now=Date.now()
const gitDir=git('rev-parse','--path-format=absolute','--git-common-dir')
const watchDirs=new Set([jobs,mail,gitDir,path.join(gitDir,'worktrees'),path.join(gitDir,'refs')].filter(Boolean))
function watchRefs(p){
 if(!stat(p)?.isDirectory())return
 watchDirs.add(p)
 for(const n of folders(p))watchRefs(path.join(p,n))
}
watchRefs(path.join(gitDir,'refs','heads'))
watchRefs(path.join(gitDir,'refs','remotes','origin'))
function collect(dir,group,depth){
 watchDirs.add(dir)
 const files=fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isFile()).map(d=>d.name)
 const at=file=>path.join(dir,file)
 for(const f of files.filter(f=>/\.md$/i.test(f)))reports.add(at(f))
 if(files.includes('done.txt')||files.includes('run.log')||files.includes('prompt.txt')&&files.includes('last.txt')){
  const start=stat(at('prompt.txt'))?.mtimeMs??stat(at('run.log'))?.birthtimeMs
  const done=stat(at('done.txt')),log=stat(at('run.log'))
  const status=classify({done:done?.mtimeMs,exit:read(at('done.txt'),512),log:log?.mtimeMs,start},now,quietMinutes)
   const work=workHint(read(at('prompt.txt'),16384))
   const docs=files.filter(reportFile)
   const hasReport=docs.some(f=>{
    const info=stat(at(f))
    return info?.size>0&&info.mtimeMs>=(start||0)
   })
  tasks.push({group,name:path.basename(dir),id:path.relative(jobs,dir).split(path.sep).join('/'),...status,work:work||null,start:Math.round(start||0),done:Math.round(done?.mtimeMs||0),log:Math.round(log?.mtimeMs||0),changed:Math.round(Math.max(done?.mtimeMs||0,log?.mtimeMs||0,start||0)),hasReport,sources:['done.txt',...docs,'last.txt','run.log'].map(f=>link(at(f))).filter(Boolean)})
 }
 if(depth>0)for(const d of folders(dir)){
  if(/^(wt(?:-|$)|node_modules|\.git|build|dist|logs?|shots?|userdata|cache|\.cache|node-compile-cache|chrome|profile|tmp|temp|out$)/i.test(d))continue
  collect(at(d),group,depth-1)
 }
}
for(const group of folders(jobs).filter(n=>/^(codex-run|code-review-\d[\w-]*|video-pilot)$/.test(n)))collect(path.join(jobs,group),group,group.startsWith('code-review-')?2:1)
tasks.sort((a,b)=>b.changed-a.changed)
let verified={}
try{verified=verifiedIndex(cfg)}catch{warnings.push('本机核对记录不可用，本轮只显示直接采集的证据。')}
const matched=matchReports(verified,jobs,reports,byName,link,warnings)
for(const f of reports){
 if(matched.has(f))continue
 const rec=parseHeader(read(f,4096))
 if(!rec)continue
 const b=byName.get(rec.name),src=link(f)
 if(!b||!src)continue
 const review=rec.type?rec.type==='审查':/(?:^|[\\/])(?:code-review-[^\\/]+|review|rv\d?-out[^\\/]*)[\\/]|(?:review|codex|rv[\w-]*)\.md$/i.test(path.relative(jobs,f))
 b.records.push({...rec,review,kind:review?'审查报告':'任务报告',source:src})
}
const workspace=await scanWorkspaces({repo,trees,branches,base:dev,full:process.argv.includes('--full'),paths,
 onProgress:progress=>{if(process.connected&&process.send)process.send({progress})}})
const messages=[]
const mailboxes=recipients(mail)
for(const to of mail?[...mailboxes,ownerName]:[]){
 const f=path.join(mail,'给'+to+'.md')
 if(to===ownerName&&!fs.existsSync(f))continue
 const source=link(f)
 if(!source){warnings.push('未读取到给 '+to+' 的信箱。');continue}
 if(stat(f)?.size>512000)warnings.push('给 '+to+' 的信箱超过读取上限，仅收录前 512000 字节中的完整信件。')
 const raw=read(f,512000)
 const letters=parseLetters(raw,mailboxes)
 if(stat(f)?.size>512000)letters.pop()
 for(const {original,...envelope} of letters){
  const body=lines(original).slice(1)
  const fields=readFields(body)
  const related=heads.filter(b=>!main.includes(b)&&body.some(l=>l.includes('`'+b.name+'`'))).map(b=>b.name)
  const item={...envelope,to,source,...fields,related,deliveryId:letterId(to,{...envelope,original})}
  if(to===ownerName)item.kind=letterKind(original)
  messages.push(item)
 }
}
matchLetters(verified,messages,byName)
for(const b of heads){
 const stale=b.records.filter(r=>r.review&&r.commit!==b.sha)
 if(stale.length){
  const chain=ancestry(b.sha)
  for(const r of stale)r.delta=chain.has(r.commit)?chain.size-ancestry(r.commit).size:null
 }
 b.records.sort((a,b)=>Number(!!a.historical)-Number(!!b.historical)||b.source.mtime-a.source.mtime)
}
const sortTime=m=>m.when.match(/^\d{4}-\d\d-\d\d(?: \d\d:\d\d)?/)[0]
messages.sort((a,b)=>sortTime(b).localeCompare(sortTime(a)))
const data={projectId,flowus:flow?.meta,primary,captured,workspace,messages,mailboxes,mailConfigured:!!mail,generated:Date.now(),repo,project:path.basename(repo),integration:integ?.name??null,quietMinutes,branches,integrations,main,tasks,trend,diffs,warnings,board:link(board),unlinked,jobs}
export {data,watchDirs}
