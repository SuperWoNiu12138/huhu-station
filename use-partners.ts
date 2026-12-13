import {computed,ref,watch,shallowRef,type Ref} from 'vue'
import {boardFetch} from './project-api'
import {mailboxes as builtins,ownerName,validPartner} from './mailbox.mjs'

type Mode='animal'|'human'
type Portrait={name:string,mode:Mode,src:string}
const headers={'X-Fox-Post':'1','Content-Type':'application/json'}

// 只向本机服务发送缩小后的方形 PNG。保留长宽比、透明边缘，原文件和路径不写入偏好。
async function thumbnail(file:File){
 if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>10*1024*1024)throw Error('请选不超过 10 MB 的 PNG、JPG 或 WebP 图片。')
 let bitmap
 try{
  bitmap=await createImageBitmap(file)
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=192
  const ctx=canvas.getContext('2d')!
  const scale=192/Math.max(bitmap.width,bitmap.height)
  const w=bitmap.width*scale,h=bitmap.height*scale
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(bitmap,(192-w)/2,(192-h)/2,w,h)
  return canvas.toDataURL('image/png')
 }catch{throw Error('读不到这张图片，请换一张。')}
 finally{bitmap?.close()}
}

export function usePartners(current:Ref<{mailboxes?:string[]}>,selected:Ref<string>,mode:Ref<Mode>,fallback:string){
 const mailboxes=computed(()=>current.value?.mailboxes??builtins)
 const extra=computed(()=>mailboxes.value.filter(x=>!builtins.includes(x)).map(name=>({
  name,role:'协作伙伴',humanRole:'',note:'可以在这里查看来信。自动提醒需要在目标会话中单独接入。',tab:4,to:name
 })))
 const addingPartner=ref(false),newName=ref(''),partnerError=ref(''),partnerSaving=ref(false),added=ref('')
 const portraits=shallowRef<Portrait[]>([])
 const custom=(name:string,look:Mode)=>portraits.value.find(p=>p.name===name&&p.mode===look)?.src
 const portraitError=ref(''),portraitSaving=ref(false)
 let seq=0
 async function loadPortraits(){
  const id=++seq
  try{
   const res=await boardFetch('portraits',{cache:'no-store'})
   if(!res.ok)throw Error()
   const items=await res.json()
   if(id===seq)portraits.value=items
  }catch{if(id===seq)portraitError.value='未能加载自选头像，请检查驿站服务。'}
 }
 async function setPortrait(e?:Event){
  const name=selected.value,look=mode.value
  const input=e?.target as HTMLInputElement|undefined,file=input?.files?.[0]
  if(input)input.value=''
  if(e&&!file||portraitSaving.value||!mailboxes.value.includes(name))return
  portraitSaving.value=true;portraitError.value=''
  try{
   const src=file?await thumbnail(file):''
   const res=await boardFetch('portraits',{method:'POST',headers,body:JSON.stringify({name,mode:look,src})})
   if(!res.ok)throw Error('头像未保存，请确认本机服务可用。')
   await loadPortraits()
  }catch(err){portraitError.value=err instanceof Error?err.message:'保存失败，请重试。'}
  finally{portraitSaving.value=false}
 }
 function partnerAvatar(name:string,look:Mode,preset?:string){
  return custom(name,look)||preset||fallback
 }
 function showAddPartner(){
  addingPartner.value=!addingPartner.value
  newName.value='';partnerError.value='';added.value=''
 }
 async function addPartner(){
  const name=newName.value.trim()
  if(partnerSaving.value)return
  if(!validPartner(name)){partnerError.value='请用 1 到 32 个字、字母、数字、短横线或下划线，开头用文字或数字，避开保留名称。';return}
  if(mailboxes.value.some(n=>n.toLowerCase()===name.toLowerCase())){partnerError.value='已有同名伙伴。';return}
  partnerSaving.value=true;partnerError.value=''
  try{
   const res=await boardFetch('partners',{method:'POST',headers,body:JSON.stringify({name})})
   if(!res.ok)throw Error()
   added.value=name;newName.value='';addingPartner.value=false
  }catch{partnerError.value='创建失败，请检查同名文件和信箱目录权限。'}
  finally{partnerSaving.value=false}
 }
 watch([mailboxes,added],([names,name])=>{
  if(name&&names.includes(name)){selected.value=name;added.value=''}
  else if(!names.includes(selected.value)&&![ownerName,'小赤狐'].includes(selected.value))selected.value=ownerName
 })
 return {mailboxes,extra,partnerAvatar,custom,loadPortraits,setPortrait,portraitError,portraitSaving,
  addingPartner,newName,partnerError,partnerSaving,added,addPartner,showAddPartner}
}
