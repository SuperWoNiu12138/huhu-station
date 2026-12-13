// 桌面页面、postman 与 MCP 共享写信校验。原件保留在 Markdown，正文不进快照。
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {ownerName,parseLetters} from './mailbox.mjs'
import {recipients} from './partners.mjs'
import {letterId,receiptFile,initDelivery,recordReceipt} from './delivery.mjs'

const limit=512000
const tag=/^<!-- huhu:(note|report) ([0-9a-f-]{36}) -->$/
const idPattern=/^[a-f0-9]{24}$/
function requireInput(ok,message='请检查收件人、标题和正文。'){
 if(!ok)throw Object.assign(Error(message),{publicMessage:message})
}
function meta(raw){return raw.split(/\r?\n/,2)[1]?.match(tag)}
export const letterKind=raw=>meta(raw)?.[1]??(/^## [^\n]+ · 【工作汇报】/.test(raw)?'report':'note')
const normalize=s=>s.replace(/\r\n?/g,'\n').trim()
function target(mail,to,names){
 requireInput(mail&&typeof to==='string'&&(to===ownerName||names.includes(to)),'未登记这个收件人。')
 const dir=path.resolve(mail)
 requireInput(fs.realpathSync.native(dir).toLowerCase()===dir.toLowerCase(),'请检查信箱路径。')
 return path.join(dir,'给'+to+'.md')
}
function read(file,allowNew=false){
 if(allowNew&&!fs.existsSync(file))return null
 const st=fs.lstatSync(file)
 requireInput(st.isFile()&&st.nlink===1&&st.size<=limit&&fs.realpathSync.native(file).toLowerCase()===file.toLowerCase(),
  '信箱文件异常或已满，请检查原件。')
 const bytes=fs.readFileSync(file)
 requireInput(bytes.length<=limit&&Buffer.from(bytes.toString('utf8')).equals(bytes),'请检查信箱大小和 UTF-8 编码。')
 return bytes
}
function unique(raw,names,to,id){
 requireInput(typeof id==='string'&&idPattern.test(id),'信件编号无效。')
 const matches=parseLetters(raw,names).filter(m=>letterId(to,m)===id)
 requireInput(matches.length===1,'原信已变化或编号重复，请刷新后核对。')
 return matches[0]
}
// 仅在第一次列出未读时附带本信箱收信说明。不能通过工具指定读取任意文件。
export function mailboxGuide(mail){
 const file=path.join(path.resolve(mail),'使用说明.md')
 if(!fs.existsSync(file))return null
 requireInput(fs.lstatSync(file).size<=16384,'信箱使用说明过长，请在本机核对。')
 return read(file).toString('utf8').replace(/^\uFEFF/,'')
}
export function viewLetter(mail,to,id){
 const names=recipients(mail)
 const m=unique(read(target(mail,to,names)).toString('utf8'),names,to,id)
 const lines=m.original.split(/\r?\n/).slice(1)
 if(meta(m.original)){
  lines.shift()
  if(/^回复编号：[0-9a-f]{24}$/.test(lines[0]))lines.shift()
 }
 const reply=m.original.match(/^回复编号[：:]\s*([0-9a-f]{24})\s*$/m)
 return {from:m.from,when:m.when,title:m.title,unread:m.unread,replyTo:reply?.[1]??null,body:lines.join('\n').trim()}
}

// 让多个窗口及 CLI 串行写入。替换前再逐字节核对原件，外部编辑冲突交给用户重试。
function edit(mail,to,dbFile,allowNew,change){
 const db=new DatabaseSync(dbFile)
 try{
  db.exec('PRAGMA busy_timeout=2000; BEGIN IMMEDIATE')
  initDelivery(db)
  const names=recipients(mail),file=target(mail,to,names),before=read(file,allowNew)
  const raw=before===null?'# 给 '+to+'（新消息在最上面）\n\n':before.toString('utf8')
  const {next,result,verify}=change(raw,names)
  if(next!==undefined){
   const bytes=Buffer.from(next)
   requireInput(bytes.length<=limit,'信箱空间不足，请先归档旧信。')
   if(before===null)fs.writeFileSync(file,bytes,{flag:'wx',flush:true})
   else{
    const tmp=file+'.'+randomUUID()+'.tmp'
    try{
     fs.writeFileSync(tmp,bytes,{flag:'wx',flush:true,mode:fs.statSync(file).mode})
     requireInput(read(file).equals(before),'有并发新信，请核对后重试。')
     fs.renameSync(tmp,file)
    }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
   }
  }
  if(verify)verify(read(file).toString('utf8'),db)
  db.exec('COMMIT')
  return result
 }finally{db.close()}
}
function markRead(mail,to,id,dbFile,ack){
 return edit(mail,to,dbFile,false,(raw,names)=>{
  if(ack)requireInput(names.includes(to),'只能签收登记伙伴自己的信。')
  const m=unique(raw,names,to,id)
  const verify=(saved,db)=>{
   requireInput(!unique(saved,names,to,id).unread,'无法确认已读状态。')
   if(ack)recordReceipt(db,mail,to,id,Date.now())
  }
  if(!m.unread)return {result:{id},verify}
  const index=raw.indexOf(m.original)
  requireInput(index>=0&&index===raw.lastIndexOf(m.original),'原文无法唯一定位。')
  const next=raw.slice(0,index)+m.original.replace(/^(## [^·\r\n]+·\s*)未读(?=\s*·)/,'$1已读')+raw.slice(index+m.original.length)
  requireInput(!unique(next,names,to,id).unread,'无法确认已读状态。')
  return {next,result:{id},verify}
 })
}
export const markPersonalRead=(mail,id,dbFile=receiptFile)=>markRead(mail,ownerName,id,dbFile,false)
export const acknowledgeLetter=(mail,to,id,dbFile=receiptFile)=>markRead(mail,to,id,dbFile,true)

export function deliver(mail,message,dbFile=receiptFile){
 return writeLetter(mail,message,dbFile,false)
}
export function deliverFromPartner(mail,partner,message,dbFile=receiptFile){
 return writeLetter(mail,{...message,from:partner},dbFile,true)
}
function writeLetter(mail,{from,to,title,body,replyTo='',kind='note',token=randomUUID()},dbFile,asPartner){
 const personal=to===ownerName
 requireInput(from!==to&&(personal?['note','report'].includes(kind):kind==='note'&&(asPartner||from===ownerName)))
 requireInput(typeof token==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token))
 requireInput(typeof title==='string'&&typeof body==='string'&&typeof replyTo==='string')
 title=title.trim().replace(/[ \t]*·[ \t]*/g,' · ');body=normalize(body)
 requireInput(title&&title.length<=120&&!/[\x00-\x1f\u2028\u2029]/.test(title)&&body&&body.length<=12000&&!body.includes('\0'))
 requireInput(!/^回复编号[：:]/m.test(body)&&!/^<!-- huhu:/m.test(body),'请使用回复按钮关联原信，正文里不要填写信件编号字段。')
 return edit(mail,to,dbFile,true,(raw,names)=>{
  if(personal||asPartner)requireInput(names.includes(from),'发件伙伴未登记。')
  if(!personal)requireInput(names.includes(to),'收件伙伴未登记。')
  const stamp='<!-- huhu:'+kind+' '+token+' -->'
  const text=stamp+'\n'+(replyTo?'回复编号：'+replyTo+'\n':'')+'\n'+body
  const prior=parseLetters(raw,names)
  const old=prior.find(m=>meta(m.original)?.[2]===token)
  if(old){
   requireInput(old.from===from&&old.title===title&&normalize(old.original.slice(old.original.indexOf('\n')+1))===text,'这封信已发送，请核对发件箱。')
   return {result:{id:letterId(to,old),to}}
  }
  if(replyTo){
   const origin=viewLetter(mail,from,replyTo)
   requireInput(origin.from===to,'回复对象与原信不一致。')
  }
  const head=raw.match(/^\uFEFF?# [^\r\n]+(?:\r?\n|$)/)
  requireInput(head&&head[0].includes('给 '+to+'（'),'信箱首行格式不符，已保留原件。')
  const when=new Date().toLocaleString('sv-SE').slice(0,16)
  const nl=raw.includes('\r\n')?'\r\n':'\n'
  const start=head[0].replace(/\r?\n$/,'')+nl+nl
  const note='## '+when+' · 未读 · '+from+' · '+title+'\n'+text+'\n\n'
  const next=start+note.replaceAll('\n',nl)+raw.slice(head[0].length).replace(/^(?:\r?\n)*/,'')
  const [first,...rest]=parseLetters(next,names)
  requireInput(first?.from===from&&first.title===title&&normalize(first.original)===normalize(note)&&
    rest.length===prior.length&&prior.every((m,i)=>m.original===rest[i].original),
    '正文会改变信件边界，请检查信件标题或未闭合的代码块。')
  const id=letterId(to,first)
  return {next,result:{id,to},verify:saved=>unique(saved,names,to,id)}
 })
}
