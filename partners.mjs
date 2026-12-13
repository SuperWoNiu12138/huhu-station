// 伙伴归属于信箱目录。只识别本工具创建的额外信箱，其他 Markdown 文件保持私有。
import fs from 'node:fs'
import path from 'node:path'
import {mailboxes,validPartner} from './mailbox.mjs'

const heading=name=>'# 给 '+name+'（新消息在最上面） <!-- huhu-mail:partner -->'
export function recipients(mail){
 if(!mail||!fs.existsSync(mail))return [...mailboxes]
 const names=new Set(mailboxes.map(n=>n.toLowerCase()))
 const added=[]
 for(const item of fs.readdirSync(mail,{withFileTypes:true})){
  const name=item.name.slice(1,-3)
  if(!item.isFile()||item.name!=='给'+name+'.md'||!validPartner(name)||names.has(name.toLowerCase()))continue
  const file=path.join(mail,item.name)
  let fd
  try{
   if(fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase())continue
   fd=fs.openSync(file,'r')
   const head=Buffer.alloc(256)
   const n=fs.readSync(fd,head,0,head.length,0)
   if(head.toString('utf8',0,n).replace(/^\uFEFF/,'').split(/\r?\n/,1)[0]!==heading(name))continue
   names.add(name.toLowerCase())
   added.push(name)
  }catch{/* 文件已被移动或当前不可读，下一轮重查。 */}
  finally{if(fd!==undefined)fs.closeSync(fd)}
 }
 const byName=new Intl.Collator('zh',{numeric:true})
 return [...mailboxes,...added.sort(byName.compare)]
}

export function addPartner(mail,name){
 if(!mail||!validPartner(name))throw Error('无效的信箱或名字')
 if(fs.realpathSync.native(mail).toLowerCase()!==path.resolve(mail).toLowerCase())throw Error('请检查信箱目录')
 if(recipients(mail).some(n=>n.toLowerCase()===name.toLowerCase()))throw Error('伙伴已存在')
 // 只能创建新信箱。任何同名文件（包括链接或未识别的私人文件）都不能覆盖或追加。
 fs.writeFileSync(path.join(mail,'给'+name+'.md'),heading(name)+'\n\n',{flag:'wx'})
}
