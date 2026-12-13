import {computed,ref,watch,onMounted,onUnmounted,type Ref} from 'vue'
import {heartbeatMs,partnerStatus,recoveryText} from './presence.mjs'
import {projectId} from './project-api'

type Wake={target:string,enabled:boolean,running:boolean,problem:string|null,queuedAt:number|null,failed:number,uncertain:number}
export type Delivery={
 checks?:Record<string,number>,watches?:Record<string,number>,ended?:Record<string,boolean>,
 receipts?:Record<string,{received:number,working:number|null}>,unavailable?:boolean,wake?:Wake|null
}
type Mail={deliveryId?:string,to:string,unread:boolean}

export function usePresence(delivery:Ref<Delivery|null>,current:Ref<{messages:Mail[],mailConfigured?:boolean}>,mailboxes:Ref<string[]>,synced:Ref<boolean>){
 // SSE 提供新心跳。即使最后一位伙伴也意外停止，页面仍会在过期时更新，不请求查信。
 const now=ref(Date.now())
 let timer:number|undefined
 function tick(){
  window.clearTimeout(timer)
  const stamp=now.value=Date.now()
  const beats=Object.values(delivery.value?.watches??{})
  const next=Math.min(...beats.filter(t=>t<=stamp).map(t=>t+heartbeatMs).filter(t=>t>stamp))
  if(Number.isFinite(next))timer=window.setTimeout(tick,next-stamp+5)
 }
 watch(()=>delivery.value?.watches,tick,{immediate:true})
 onMounted(()=>document.addEventListener('visibilitychange',tick))
 onUnmounted(()=>{
  window.clearTimeout(timer)
  document.removeEventListener('visibilitychange',tick)
 })
 const presence=computed(()=>{
  const view=delivery.value
  if(!view||!current.value||current.value.mailConfigured===false)return []
  return mailboxes.value.map(to=>partnerStatus(to,view,current.value.messages,now.value,synced.value))
 })
 const missing=computed(()=>presence.value.filter(p=>p.unread&&['late','ended','none','paused','error'].includes(p.state)).map(p=>p.to).join('、'))
 const wakeLabel=computed(()=>presence.value.find(p=>p.to==='Codex')?.label??'状态未知')
 const copy=ref({to:'',text:'',done:false})
 async function copyRecovery(to:string){
  const text=recoveryText(to,projectId)
  copy.value={to,text,done:false}
  try{
   await navigator.clipboard.writeText(text)
   if(copy.value.to===to)copy.value.done=true
  }catch{/* 受限的 WebView 可直接选择原文。 */}
 }
 const canRecover=(p:ReturnType<typeof partnerStatus>)=>['Claude','Gemini'].includes(p.to)&&['late','ended'].includes(p.state)
 watch(presence,rows=>{
  if(copy.value.to&&!rows.some(p=>p.to===copy.value.to&&canRecover(p)))copy.value={to:'',text:'',done:false}
 })
 const recovery=computed(()=>copy.value.to?copy.value:null)
 function presenceTime(t:number){
  if(!t)return '暂无记录'
  const full=new Date(t).toLocaleString('sv-SE')
  return full.slice(0,10)===new Date(now.value).toLocaleDateString('sv-SE')?full.slice(-8):full.slice(5,16)
 }
 return {presence,missing,wakeLabel,copyRecovery,canRecover,recovery,presenceTime,heartbeatSeconds:heartbeatMs/1000}
}
