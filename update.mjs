// 由便携包外层启动器使用。只更新版本目录，不下载或覆盖启动器和用户资料。
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID,verify} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
const owner='SuperWoNiu12138/huhu-station'
const releases='https://github.com/'+owner+'/releases/'
const limit=48*1024*1024
export const hash=data=>createHash('sha256').update(data).digest('hex')
function check(ok,msg){if(!ok)throw Error(msg)}
export function version(s){
 check(typeof s==='string'&&/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(s),'版本格式错误')
 return s
}
const rank=v=>version(v).split('.').reduce((a,n)=>a*1000000n+BigInt(n),0n)
function json(f){return JSON.parse(fs.readFileSync(f,'utf8'))}
const validFile=n=>/^(?:[a-z][a-z0-9-]*\.mjs|app\.js|style\.css|live\.html|logo\.png|art\/[a-z-]+\.png|portable\.json|package(?:-lock)?\.json|skills\/huhu-mail\/SKILL\.md)$/.test(n)
export function unpack(bytes,meta){
 check(bytes.length===meta.size&&bytes.length<=limit&&hash(bytes)===meta.sha256,'更新包校验失败')
 const list=JSON.parse(gunzipSync(bytes,{maxOutputLength:120*1024*1024}).toString('utf8'))
 check(Array.isArray(list)&&list.length<300,'更新包格式错误')
 const files=new Map()
 for(const [file,content] of list){
  check(typeof file==='string'&&validFile(file)&&!files.has(file)&&typeof content==='string','更新包路径无效')
  files.set(file,Buffer.from(content,'base64'))
 }
 for(const name of ['app.js','live.html','style.css','desktop.mjs','data-root.mjs','agent.mjs','mcp.mjs','server.mjs','station.mjs','portable.json','package.json']){
  check(files.get(name)?.length,'更新包缺少必要文件')
 }
 check(JSON.parse(files.get('portable.json')).version===meta.version&&JSON.parse(files.get('package.json')).version===meta.version,'包内版本不匹配')
 return files
}
export function authenticate(envelope,key){
 const {payload,signature}=envelope
 check(typeof payload==='string'&&typeof signature==='string'&&verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')),'无法验证发布签名')
 const meta=JSON.parse(payload)
 check(meta.product===owner&&meta.format===1&&version(meta.version)&&Number.isSafeInteger(meta.size)&&meta.size>0&&meta.size<=limit&&/^[0-9a-f]{64}$/.test(meta.sha256),'更新信息无效')
 return meta
}
async function download(url,max){
 const res=await fetch(url,{signal:AbortSignal.timeout(max>65536?45000:6000),redirect:'follow',headers:{'user-agent':'huhu-station'}})
 check(res.ok&&new URL(res.url).protocol==='https:','更新服务暂不可用')
 const parts=[]
 let count=0
 for await(const part of res.body){
  count+=part.length
  check(count<=max,'更新文件超过允许大小')
  parts.push(part)
 }
 return Buffer.concat(parts)
}
function preflight(dir){
 const checkScript="await import('./server.mjs');await import('./mcp.mjs');await import('./agent.mjs');await import('./projects.mjs')"
 execFileSync(process.execPath,['--no-warnings','--input-type=module','-e',checkScript],{cwd:dir,windowsHide:true,stdio:'pipe',timeout:30000})
 for(const file of ['desktop.mjs','app.js'])execFileSync(process.execPath,['--check',file],{cwd:dir,windowsHide:true,stdio:'pipe',timeout:12000})
}
export function updates(root=import.meta.dirname,request=download,probe=preflight){
 const stateFile=path.join(root,'update-state.json'),dir=path.join(root,'versions'),key=fs.readFileSync(path.join(root,'release.pub'),'utf8')
 const read=()=>json(stateFile)
 const folder=v=>path.join(dir,version(v))
 const active=()=>folder(read().current)
 function save(state){
  const tmp=stateFile+'.'+randomUUID()
  try{
   fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{flag:'wx'})
   fs.renameSync(tmp,stateFile)
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
 }
 function install(meta,bytes){
  const files=unpack(bytes,meta)
  check(!fs.lstatSync(dir).isSymbolicLink(),'版本目录无效')
  const target=folder(meta.version)
  if(fs.existsSync(target)){
   check(!fs.lstatSync(target).isSymbolicLink(),'版本目录不匹配')
   for(const [f,data] of files)check(fs.readFileSync(path.join(target,f)).equals(data),'已有版本内容不匹配')
  }else{
   const staging=path.join(dir,'.stage-'+randomUUID())
   fs.mkdirSync(staging)
   try{
    for(const [name,contents] of files){
     const dest=path.join(staging,name)
     fs.mkdirSync(path.dirname(dest),{recursive:true})
     fs.writeFileSync(dest,contents,{flag:'wx'})
    }
    probe(staging)
    fs.renameSync(staging,target)
    return
   }finally{if(fs.existsSync(staging))fs.rmSync(staging,{recursive:true})}
  }
  probe(target)
 }
 async function run(op){
  const state=read()
  version(state.current)
  if(op==='status')return state
  if(op==='auto'&&(!state.enabled||Date.now()-(state.checked??0)<86400000))return state
  const lock=stateFile+'.lock'
  const fd=fs.openSync(lock,'wx')
  try{
   check(JSON.stringify(read())===JSON.stringify(state),'更新状态有变化')
   if(op==='on'||op==='off'){
    state.enabled=op==='on'
    if(state.enabled)state.checked=0
   }else if(op==='rollback'){
    check(state.previous,'没有可恢复版本')
    probe(folder(state.previous))
    state.current=state.previous
    state.previous=null
    state.enabled=false
    state.last='已回退，自动更新已停用'
   }else{
    check(['check','install','auto'].includes(op),'支持 status / on / off / check / install / rollback')
    const manifest=await request(releases+'latest/download/huhu-latest.json',65536)
    const meta=authenticate(JSON.parse(manifest.toString('utf8')),key)
    state.checked=Date.now()
    const newer=rank(meta.version)>rank(state.current)
    if(newer&&op!=='check'){
     const bytes=await request(releases+'download/v'+meta.version+'/huhu-runtime.json.gz',meta.size)
     install(meta,bytes)
     state.previous=state.current
     state.current=meta.version
     state.last='已切换至验证通过的程序版本'
    }else{
     state.last=newer?'可更新至 '+meta.version:'当前版本无需更新'
     if(op==='check')return {...state,available:newer?meta.version:null}
    }
   }
   save(state)
   return state
  }catch(e){
   if(op==='auto'){state.checked=Date.now();state.last='自动检查或验证失败，已保留当前版本';save(state)}
   throw e
  }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
 }
 return {run,active}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{console.log(JSON.stringify(await updates().run(process.argv[2]??'status'),null,2))}
 catch(e){console.error('更新未完成。请在便携包中核对网络、更新锁、签名和版本状态。');process.exitCode=1}
}
