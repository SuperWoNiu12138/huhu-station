// 供收件人的现有会话调用。无网络、无自动回信、无启动 AI 进程的能力。
import {parseArgs} from 'node:util'
import {config,selectedProject} from './projects.mjs'
import {monitor,receive,receiptFile,waitForMail} from './delivery.mjs'
import {recipients} from './partners.mjs'
import {ownerName} from './mailbox.mjs'
import {deliver} from './correspondence.mjs'
import {listDuties} from './duties.mjs'

const usage='node postman.mjs partners|roles|check|watch|ack|working [伙伴名] [信件编号…] [--project 项目标识]（watch 支持 --once 和 --minutes 分钟数）\nnode postman.mjs note|report 署名 标题 [--reply 原信编号] [--project 项目标识]（正文从标准输入读取，只投给站长）'
try{
 const {positionals,values}=parseArgs({allowPositionals:true,options:{project:{type:'string'},minutes:{type:'string'},once:{type:'boolean'},reply:{type:'string'},help:{type:'boolean'}}})
 const [op,to,...ids]=positionals
 if(values.help){console.log(usage);process.exit(0)}
 const {mail,repo}=config(selectedProject())
 if(values.reply!==undefined&&!['note','report'].includes(op))throw Error(usage)
 if(op==='roles'){
  const names=recipients(mail)
  if(ids.length||to!==undefined&&!names.includes(to)||values.once||values.minutes!==undefined)throw Error(usage)
  console.log(JSON.stringify(listDuties(repo,to?[to]:names)))
 }else if(op==='note'||op==='report'){
  if(!mail||!recipients(mail).includes(to)||ids.length!==1||values.once||values.minutes!==undefined||process.stdin.isTTY)throw Error(usage)
  process.stdin.setEncoding('utf8')
  let body=''
  for await(const part of process.stdin){body+=part;if(body.length>12500)throw Error('信件过长')}
  console.log(JSON.stringify(deliver(mail,{from:to,to:ownerName,kind:op,body,title:ids[0],replyTo:values.reply})))
 }else if(op==='partners'){
  if(!mail||to||values.once||values.minutes!==undefined)throw Error('请检查信箱配置和参数')
  console.log(JSON.stringify(recipients(mail)))
 }else if(op==='watch'){
  const minutes=Number(values.minutes??60)
  if(ids.length||!Number.isInteger(minutes)||minutes<1||minutes>1440)throw Error('请用 --minutes 指定 1 到 1440 分钟')
  const options={mail,to,dbFile:receiptFile}
  if(values.once){
   const event=await waitForMail(options,minutes*60000)
   if(event?.unread)console.log(JSON.stringify(event))
   else if(event){
    console.error(JSON.stringify(event))
    process.exitCode=1
   }
  }else{
   const stop=monitor({...options,notify:event=>console.log(JSON.stringify(event))})
   const timer=setTimeout(stop,minutes*60000)
   const close=()=>{stop();clearTimeout(timer)}
   process.once('SIGINT',close)
   process.once('SIGTERM',close)
  }
 }else{
  if(!['check','ack','working'].includes(op)||values.once||values.minutes!==undefined)throw Error(usage)
  console.log(JSON.stringify(receive({mail,to,op,ids})))
 }
}catch(error){console.error(error.message);process.exitCode=1}
