import {computed,reactive,ref,watch,type Ref} from 'vue'
import {request} from './project-api'
import {useDuties} from './use-duties'
import {ownerName} from './mailbox.mjs'

type Envelope={to:string,from?:string,title:string,unread:boolean,deliveryId?:string,kind?:string}
const draft=()=>({to:[] as string[],title:'',body:'',replyTo:'',token:crypto.randomUUID()})
type Props={
 current:Ref<{messages:Envelope[],mailConfigured?:boolean}>,names:Ref<string[]>,live:Ref<boolean>,ready:Ref<boolean>,
 side:Ref<string>,letter:Ref<Envelope|undefined>,panel:(title:string)=>void,close:()=>void,go:(tab:number,key?:string)=>void
}
export function useCorrespondence(opts:Props){
 const {current,names,live,ready,side,letter,panel,close,go}=opts
 const folder=ref(''),notice=ref(''),busy=ref(false),error=ref('')
 const mail=ref(draft()),details=ref(''),loaded=ref(''),reading=ref(false),marked=ref('')
 const personal=computed(()=>current.value?.messages.filter(m=>m.to===ownerName)??[])
 const mine=computed(()=>personal.value.filter(m=>m.unread).length)
 const reports=computed(()=>personal.value.filter(m=>m.kind==='report').length)
 const canWrite=computed(()=>ready.value&&!!current.value?.mailConfigured)
 function accepts(m:Envelope){
  if(folder.value==='@sent')return m.from===ownerName
  if(folder.value==='@reports')return m.to===ownerName&&m.kind==='report'
  if(folder.value==='@mine')return m.to===ownerName
  return true
 }
 function write(to='',original?:Envelope){
  if(!canWrite.value||busy.value)return
  mail.value=draft()
  if(to)mail.value.to=[to]
  if(original){
   if(!original.deliveryId||original.to!==ownerName||to!==original.from)return
   mail.value.replyTo=original.deliveryId
   mail.value.title=('回复 · '+original.title).slice(0,120)
  }
  error.value=notice.value=''
  panel(original?'回复来信':'写信')
 }
 async function send(){
  const m=mail.value
  if(!canWrite.value||busy.value||!m.to.length||!m.body.trim()||!m.title.trim())return
  busy.value=true;error.value=''
  const delivered:string[]=[],failed:string[]=[]
  // 每个收件箱独立确认。重试沿用原编号，已收到的伙伴不会再被提醒。
  for(const to of [...m.to]){
   try{
    const result=await request<{id:string,to:string}>('mail/send',{...m,to})
    if(result.to!==to||!result.id)throw Error()
    delivered.push(to)
   }catch(e){failed.push(to+' · '+(e instanceof Error?e.message:'未确认'))}
  }
  busy.value=false
  if(failed.length){
   m.to=m.to.filter(to=>!delivered.includes(to))
   error.value=(delivered.length?'已投给 '+delivered.join('、')+'。仅保留未确认的收件人。':'')+failed.join('。')
   return
  }
  mail.value=draft()
  go(4,'@sent')
  notice.value='已写入 '+delivered.join('、')+' 的信箱，签收情况见信件记录。'
 }
 let seq=0
 watch([side,()=>letter.value?.deliveryId,live],async()=>{
  const n=++seq,m=letter.value
  details.value=loaded.value=marked.value=''
  reading.value=false
  if(side.value!=='信件详情')return
  error.value=''
  if(!live.value||!m?.deliveryId)return
  reading.value=true
  try{
   const result=await request<{body:string,unread:boolean}>('mail/view',{to:m.to,id:m.deliveryId})
   if(n!==seq)return
   details.value=result.body;loaded.value=m.deliveryId
   if(!result.unread)marked.value=m.deliveryId
  }catch{if(n===seq)error.value='原件可能已更新，请刷新后重新打开。'}
  finally{if(n===seq)reading.value=false}
 })
 async function markRead(){
  const m=letter.value
  if(!canWrite.value||busy.value||!m?.deliveryId||loaded.value!==m.deliveryId||m.to!==ownerName)return
  busy.value=true;error.value=''
  try{
   await request('mail/read',{to:ownerName,id:m.deliveryId})
   marked.value=m.deliveryId
  }catch{error.value='原件有变化，未确认已读。请重新打开这封信。'}
  finally{busy.value=false}
 }
 const duties=useDuties(opts,busy,error)
 return reactive({folder,notice,busy,error,mail,details,loaded,reading,marked,ownerName,mine,reports,canWrite,
  accepts,write,send,markRead,ready,live,...duties})
}
