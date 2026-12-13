import {dataRoot} from './data-root.mjs'
import {parseArgs} from 'node:util'
import {fileURLToPath,pathToFileURL} from 'node:url'
import path from 'node:path'
import {dependencies} from './mcp-deps.mjs'
import {config,selectedProject,snapshotFile} from './projects.mjs'
import {receiptFile} from './delivery.mjs'
import {createStationServer} from './mcp-tools.mjs'
import {validPartner} from './mailbox.mjs'
import {recipients} from './partners.mjs'
const {serveStdio}=await dependencies()

const usage='node --no-warnings mcp.mjs --partner 伙伴名 [--project 项目标识] [--read-only | --allow-send] [--print-config json|toml]'
export function parseOptions(args){
 const {values,tokens}=parseArgs({args,tokens:true,options:{
  partner:{type:'string'},project:{type:'string'},'allow-send':{type:'boolean'},'read-only':{type:'boolean'},
  'print-config':{type:'string'},help:{type:'boolean'}
 }})
 if(values.help)return {help:true}
 const partner=values.partner,project=selectedProject(args),format=values['print-config']
 if(tokens.length!==Object.keys(values).length||!validPartner(partner)||values['allow-send']&&values['read-only']||
  format!==undefined&&!['toml','json'].includes(format))throw Error(usage)
 return {partner,project,format,allowSend:!!values['allow-send'],readOnly:!!values['read-only']}
}
export function clientConfig(options){
 const command=process.execPath
 const args=['--no-warnings',path.join(dataRoot,'mcp.mjs'),'--partner',options.partner,'--project',options.project]
 if(options.allowSend)args.push('--allow-send')
 if(options.readOnly)args.push('--read-only')
 return options.format==='toml'?'[mcp_servers.huhu-station]\ncommand = '+JSON.stringify(command)+'\nargs = '+JSON.stringify(args):
  JSON.stringify({mcpServers:{'huhu-station':{command,args}}},null,2)
}

export function startStdio(context){
 return serveStdio(()=>createStationServer(context),{onerror:()=>console.error('[huhu-station] MCP 通信出错，请核对客户端和协议版本。')})
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const options=parseOptions(process.argv.slice(2))
  if(options.help)console.log(usage)
  else{
   const project=config(options.project)
   if(!recipients(project.mail).includes(options.partner))throw Error(usage)
   if(options.format)console.log(clientConfig(options))
   else startStdio({...options,project,dbFile:receiptFile,historyFile:path.join(dataRoot,'history.sqlite'),snapshot:snapshotFile(project.id)})
  }
 }catch{
  console.error('无法启动狐狐驿站 MCP。请检查已登记的伙伴、项目和本机配置。\n'+usage)
  process.exitCode=1
 }
}
