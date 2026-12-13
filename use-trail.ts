import {boardFetch} from './project-api'
import {computed,shallowRef,ref,watch,type Ref} from 'vue'
import {branchTrail,taskTrail} from './workflow.mjs'
import {eventText,eventTitle} from './presentation.mjs'

type Observed={type:'head-changed'|'inclusion',clock:'snapshot',at:number,before?:string,commit:string,branch:string}
type Extra={generated:number,result:{events:Observed[]}}
const clocks={commit:'提交时间',letter:'署名时间',file:'文件时间',estimate:'估计时间',snapshot:'采集时发现',unknown:'时间未知'}

// 当前快照负责提交、报告和信件。只有同一版实时数据才可以补入 SQLite 观察到的变化。
export function useTrail<T extends {generated:number}>(d:Ref<T>,side:Ref<string>,branch:Ref<string>,task:Ref<string>,canLoad:Ref<boolean>){
 const mode=computed(()=>side.value==='任务详情'?'task':side.value==='分支详情'?'branch':'')
 const key=computed(()=>mode.value==='task'?task.value:branch.value)
 const trail=computed(()=>{
  if(!d.value||!mode.value)return null
  const own=mode.value==='task'?taskTrail(d.value,key.value):branchTrail(d.value,key.value)
  if(!own)return null
  const jobs='tasks' in own ? own.tasks.map((t:{id:string})=>t.id) : []
  const branches='branches' in own ? own.branches.map((b:{name:string})=>b.name) : []
  return {jobs,branches,events:own.events,workHints:own.workHints}
 })
 const observed=shallowRef<Observed[]>([]),historyNote=ref('')
 const times=computed(()=>[...(trail.value?.events||[]),...observed.value].sort((a,b)=>(a.at??Infinity)-(b.at??Infinity)))
 watch([d,mode,key,canLoad],async([snapshot,kind,value,enabled],_,cleanup)=>{
  observed.value=[];historyNote.value=''
  if(!enabled||!kind||!snapshot||!trail.value)return
  const controller=new AbortController()
  cleanup(()=>controller.abort())
  try{
   const res=await boardFetch('v2/'+kind+'?key='+encodeURIComponent(value),{cache:'no-store',signal:controller.signal})
   if(!res.ok)throw Error()
   const extra:Extra=await res.json()
   if(controller.signal.aborted)return
   if(extra.generated!==snapshot.generated){historyNote.value='版本已变化，暂时只列出本页记录。';return}
   observed.value=extra.result.events.filter(e=>e.type==='head-changed'||e.type==='inclusion')
  }catch{
   if(!controller.signal.aborted)historyNote.value='历史记录暂时不可用，以下来自当前快照。'
  }
 })
 return {trail,times,historyNote,clocks,eventText,eventTitle}
}
