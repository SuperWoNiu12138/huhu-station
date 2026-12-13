import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {parseArgs,isDeepStrictEqual} from 'node:util'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {parse as toml} from 'smol-toml'
import {parseTree,getNodeValue,modify,applyEdits} from 'jsonc-parser'
import {dataRoot} from './data-root.mjs'
import {config,selectedProject} from './projects.mjs'
import {recipients} from './partners.mjs'

const key='huhu-station'
// JSONC 和 TOML 的解析器可能使用无原型对象。只比较数据和字段类型。
const same=(a,b)=>isDeepStrictEqual(a,b,true)
const clients={codex:['Codex','.codex/config.toml'],claude:['Claude','.claude.json'],gemini:['Gemini','.gemini/config/mcp_config.json']}
const digest=s=>createHash('sha256').update(s).digest('hex')
function refuse(msg){throw Object.assign(Error(msg),{safe:msg})}
function regular(file){
 const info=fs.lstatSync(file,{throwIfNoEntry:false})
 if(!info)return null
 if(!info.isFile()||info.nlink!==1||info.size>16*1024*1024||path.relative(fs.realpathSync.native(file),file))refuse('配置文件类型或路径异常。')
 return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(fs.readFileSync(file))
}
function parse(text,format){
 if(text===null)return {}
 try{
  const raw=text.replace(/^\uFEFF/,'')
  if(format==='toml')return toml(raw)
  const errors=[],tree=parseTree(raw,errors,{allowTrailingComma:true})
  if(errors.length||tree?.type!=='object')throw Error()
  function walk(node){
   if(node.type==='object'){
    const a=node.children.map(x=>x.children[0].value)
    if(new Set(a).size!==a.length||a.includes('__proto__'))throw Error()
   }
   for(const child of node.children??[])walk(child)
  }
  walk(tree)
  return getNodeValue(tree)
 }catch{refuse('配置有语法错误或重复字段，已停止。')}
}
function safeTable(source,field){
 const table=source[field]??{}
 if(typeof table!=='object'||Array.isArray(table)||source[field]===null)refuse('客户端 MCP 字段异常。')
 return table
}
function rewrite(text,format,field,value,removeParent){
 const before=parse(text,format),table=safeTable(before,field),raw=text??(format==='toml'?'':'{}')
 const eol=raw.includes('\r\n')?'\r\n':'\n'
 let next
 if(format==='toml'){
  let rest=raw
  if(table[key]){
   // 仅修改明确的三行独立小节，带额外选项或注释的条目需人工核对。
   const pattern=/^\[mcp_servers\.huhu-station\][ \t]*\r?\ncommand = [^\r\n]+\r?\nargs = \[[^\r\n]*\][ \t]*(?:\r?\n|$)/gm
   const parts=[...raw.matchAll(pattern)]
   if(parts.length!==1||!same(toml(parts[0][0]).mcp_servers[key],table[key]))refuse('已有 TOML 条目含自定义内容。')
   rest=raw.replace(pattern,'')
  }
  if(value)rest+=(rest&&!rest.endsWith('\n')?eol:'')+['[mcp_servers.huhu-station]','command = '+JSON.stringify(value.command),'args = '+JSON.stringify(value.args),''].join(eol)
  next=rest
 }else{
  const bom=raw.startsWith('\uFEFF')?'\uFEFF':'',s=raw.slice(bom.length)
  const keys=removeParent&&!value&&Object.keys(table).length===1?[field]:[field,key]
  next=bom+applyEdits(s,modify(s,keys,value??undefined,{formattingOptions:{insertSpaces:true,tabSize:2,eol}}))
 }
 if(value)table[key]=value
 else delete table[key]
 if(!Object.keys(table).length&&(removeParent||format==='toml'))delete before[field]
 else before[field]=table
 if(!same(parse(next,format),before))refuse('配置复核未通过，未写入。')
 return next
}
function write(file,next,original){
 const tmp=file+'.huhu-'+randomUUID()
 fs.mkdirSync(path.dirname(file),{recursive:true})
 try{
  if(next!==null)fs.writeFileSync(tmp,next,{flag:'wx',mode:0o600})
  if(regular(file)!==original)refuse('配置已变化，请重新预览。')
  if(next===null)fs.unlinkSync(file)
  else fs.renameSync(tmp,file)
 }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
export function plan({client,project='default',access='read',undo=false},home=os.homedir(),root=dataRoot){
 if(!Object.hasOwn(clients,client)||!['read','receive','send'].includes(access))refuse('请选择 codex、claude 或 gemini，权限用 read、receive 或 send。')
 const [partner,relative]=clients[client],file=path.join(home,relative)
 const format=client==='codex'?'toml':'json',field=client==='codex'?'mcp_servers':'mcpServers'
 const prior=regular(file),doc=parse(prior,format),table=safeTable(doc,field)
 const old=table[key]??null
 if(Object.hasOwn(table,key)&&!old)refuse('现有配置无法识别。')
 const script=path.join(root,'mcp.mjs')
 const entry=(p,level)=>({...(client==='claude'?{type:'stdio',env:{}}:client==='gemini'?{disabled:false}:{}),
  command:process.execPath,args:['--no-warnings',script,'--partner',partner,'--project',p,...(level==='read'?['--read-only']:level==='send'?['--allow-send']:[])]})
 const journal=path.join(root,'local','connections',client+'.json')
 const saved=regular(journal),history=saved?JSON.parse(saved):[]
 let target=entry(project,access),removeParent=false,created=false
 if(undo){
  const h=history.at(-1)
  if(!h||h.file!==file||!same(h.applied,old))refuse('没有可恢复的记录，或驿站条目已被其他人修改。')
  target=h.previous
  removeParent=h.removeParent
  created=h.created
 }
 const own=obj=>obj===null||['read','receive','send'].some(level=>typeof obj?.args?.[5]==='string'&&/^[a-z0-9][a-z0-9_-]{0,47}$/.test(obj.args[5])&&same(obj,entry(obj.args[5],level)))
 const managed=own(old)&&own(target)
 const change=!managed?'conflict':same(old,target)?'unchanged':undo?'restore':old?'replace':'add'
 const describe=obj=>obj?{project:obj.args[5],access:obj.args.includes('--allow-send')?'send':obj.args.includes('--read-only')?'read':'receive'}:null
 const result={client,partner,configFound:prior!==null,change,current:managed?describe(old):'unmanaged',proposed:managed?describe(target):null}
 if(!managed||change==='unchanged')return {result}
 let next=rewrite(prior,format,field,target,removeParent)
 if(created&&!next.trim().replace(/^\{\s*\}$/,''))next=null
 const revision=digest(JSON.stringify([file,prior,next,saved,undo])).slice(0,24)
 result.revision=revision
 result.target=file
 return {result,apply(code){
  if(code!==revision||regular(journal)!==saved)refuse('请先预览并使用当前的 revision。')
  if(undo)history.pop()
  else history.push({file,applied:target,previous:old,removeParent:!Object.hasOwn(doc,field),created:prior===null})
  write(file,next,prior)
  try{
   if(regular(file)!==next)refuse('客户端已更新设置，请重新核对。')
   write(journal,JSON.stringify(history),saved)
  }catch(e){
   if(regular(file)===next)write(file,prior,next)
   throw e
  }
  return {...result,applied:true}
 }}
}

async function verify(partner,project){
 const {Client}=await import('@modelcontextprotocol/client')
 const {StdioClientTransport}=await import('@modelcontextprotocol/client/stdio')
 const client=new Client({name:'huhu-preflight',version:'1.0.0'})
 const transport=new StdioClientTransport({command:process.execPath,args:['--no-warnings',path.join(dataRoot,'mcp.mjs'),'--partner',partner,'--project',project,'--read-only'],stderr:'ignore'})
 try{
  await client.connect(transport,{timeout:15000})
  const result=(await client.callTool({name:'list_partners',arguments:{}})).structuredContent
  if(result?.partner!==partner||result?.project!==project||result.canSend||result.canAck)refuse('握手身份或权限不符。')
  const brief=(await client.callTool({name:'get_briefing',arguments:{}})).structuredContent
  if(brief?.project!==project||brief.partner!==partner)refuse('简报核对失败。')
  return {project,partner,verified:true,mode:'read-only',scope:'local-stdio'}
 }finally{await client.close()}
}
async function main(){
 const {positionals,values:v,tokens}=parseArgs({tokens:true,allowPositionals:true,options:{client:{type:'string'},project:{type:'string'},access:{type:'string'},apply:{type:'string'}}})
 const [op]=positionals
 if(positionals.length!==1||tokens.length!==1+Object.keys(v).length||!['doctor','connect','undo','verify'].includes(op)||op!=='doctor'&&!v.client||
  v.apply!==undefined&&!['connect','undo'].includes(op))refuse('用法 agent.mjs doctor | connect | verify | undo [--client codex|claude|gemini] [--project 标识] [--access read|receive|send] [--apply revision]')
 const project=selectedProject(),cfg=op==='undo'?null:config(project)
 const list=v.client?[v.client]:Object.keys(clients)
 const results=[]
 for(const client of list){
  try{
   if(!Object.hasOwn(clients,client))refuse('不支持此客户端。')
   const partner=clients[client][0]
   if(cfg&&!recipients(cfg.mail).includes(partner))refuse('请先登记伙伴。')
   if(op==='verify'){results.push(await verify(partner,project));continue}
   const action=plan({client,project,access:v.access,undo:op==='undo'})
   const {result}=action
   if(op==='doctor'){
    delete result.revision
    delete result.target
    result.mailReady=!!cfg.mail&&fs.existsSync(path.join(cfg.mail,'给'+partner+'.md'))
    result.clientDirectory=fs.existsSync(path.join(os.homedir(),'.'+client))
    if(result.change==='conflict')result.reason='已有其他安装目录或自定义条目，未修改。'
    results.push(result)
   }else if(result.change==='conflict')refuse('已有其他驿站路径或自定义设置，已保留原条目。')
   else results.push(v.apply!==undefined&&action.apply?action.apply(v.apply):result)
  }catch(e){if(op!=='doctor')throw e;results.push({client,error:e.safe||'无法核对配置。'})}
 }
 if(op==='doctor'){
  let git=false
  try{git=execFileSync('git',['--version'],{windowsHide:true,encoding:'utf8'}).trim()}catch{}
  return {node:process.versions.node,git,project,repository:fs.existsSync(cfg.repo),clients:results}
 }
 return results[0]
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 main().then(result=>console.log(JSON.stringify(result,null,2))).catch(e=>{
  console.error(e.safe||'未能完成接入，请核对当前项目、客户端路径和配置权限。')
  process.exitCode=1
 })
}
