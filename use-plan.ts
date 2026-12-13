import {computed,ref,shallowRef,reactive,onUnmounted,type Ref} from 'vue'
import {boardFetch} from './project-api'
import {decisionLog} from './markers.mjs'

type Question={id:string,text:string,state:'pending'|'approved'|'declined',origin?:{title:string,when:string,from?:string,to:string},note?:string,created:number,decided?:number}
type Job={id:string,title:string,owner:string,state:'running'|'ready'|'waiting'|'cancelled'|'done',after:string[],needs:string|null,at:number,branch:string|null,blockers:string[],result?:string}
type Plan={revision:number,asOf:number,questions:Question[],tasks:Job[],history:{op:string,id:string,time:number,owner?:string,note?:string}[]}
type Source={repo:string,generated:number,messages:unknown[]}
const verbs={ask:'新建问题',adopt:'从来信导入',approve:'批准',decline:'否决',assign:'分配任务',reassign:'改派',begin:'标记开始',finish:'标记完成',cancel:'取消任务'}
type Op=keyof typeof verbs
const stateLabel={approved:'已批准',declined:'已否决',pending:'待决定',running:'进行中',waiting:'等待中',ready:'可开始',cancelled:'已取消',done:'已完成'}
const shortId=(op:Op)=>(op==='ask'?'q-':'t-')+Date.now().toString(36)
const empty=()=>({op:'ask' as Op,id:'',revision:0,generated:0,repo:'',subject:'',text:'',owner:'',branch:'',needs:'',at:'',after:[] as string[]})
export function usePlan(opts:{latest:Ref<Source|null>,past:Ref<Source|null>,live:boolean,headers:Record<string,string>,
  enabled:Ref<boolean>,panel:(name:string)=>void,close:()=>void}){
 const {live,latest,past}=opts
 const embedded=document.getElementById('plan')
 const data=shallowRef<Plan|null>(embedded?JSON.parse(embedded.textContent!):null)
 const issue=ref(''),saving=ref(false),error=ref(''),notice=ref(''),showLog=ref(false)
 const owner=ref(''),status=ref('open'),form=ref(empty())
 const writable=computed(()=>!!(live&&!past.value&&opts.enabled.value&&data.value&&!issue.value))
 const questions=computed(()=>data.value?.questions||[])
 const tasks=computed(()=>data.value?.tasks||[])
 const pending=computed(()=>questions.value.filter(q=>q.state==='pending'))
 const settled=computed(()=>questions.value.filter(q=>q.state!=='pending').reverse())
 const ready=computed(()=>tasks.value.filter(t=>t.state==='ready').length)
 const incoming=computed(()=>latest.value?decisionLog(latest.value).items.filter(i=>i.state==='pending'&&
   (!i.id||!questions.value.some(q=>q.id===i.id&&q.origin?.when===i.events[0].when&&q.origin?.title===i.events[0].title&&q.text===i.events[0].text))):[])
 const owners=computed(()=>Array.from(new Set(tasks.value.map(t=>t.owner))))
 const shown=computed(()=>tasks.value.filter(t=>{
  if(owner.value&&t.owner!==owner.value)return false
  const ended=['done','cancelled'].includes(t.state)
  return status.value==='all'||(status.value==='open'?!ended:status.value==='closed'?ended:t.state===status.value)
 }))
 const audit=computed(()=>[...(data.value?.history??[])].reverse().map(e=>{
  const isQ=['ask','adopt','approve','decline'].includes(e.op)
  const isTree=e.op.endsWith('-tree')
  const subject=isQ?questions.value.find(q=>q.id===e.id):tasks.value.find(t=>t.id===e.id)
  const verb=({...verbs,'keep-tree':'标记保留','review-tree':'标记复核','unmark-tree':'移除标记'} as Record<string,string>)[e.op]||e.op
  const detail=subject&&('title' in subject?subject.title:subject.text)
  return {...e,verb,detail:isTree?e.note:detail}
 }))
 let seq=0,wake:ReturnType<typeof setTimeout>|undefined
 function update(view:Plan){
  if(data.value&&data.value.revision>view.revision)return
  data.value=view
  issue.value=''
  clearTimeout(wake)
  const next=view.tasks.find(t=>t.state==='waiting'&&t.at>view.asOf)
  if(next)wake=setTimeout(load,Math.min(2147483000,Math.max(100,next.at-Date.now()+50)))
 }
 async function load(){
  if(!live||!latest.value)return
  const n=++seq
  try{
   const r=await boardFetch('v3/plan',{cache:'no-store'})
   if(!r.ok)throw Error()
   const {result}=await r.json()
   if(n===seq)update(result)
  }catch{if(n===seq)issue.value='暂时读不到本地计划，已暂停写入。'}
 }
 onUnmounted(()=>{seq++;clearTimeout(wake)})
 function edit(op:Op,id='',subject='',person=''){
  if(!writable.value||!latest.value||!data.value||saving.value)return
  form.value={...empty(),op,id:id||shortId(op),subject,owner:person,repo:latest.value.repo,
    revision:data.value.revision,generated:latest.value.generated}
  error.value='';notice.value=''
  opts.panel(verbs[op])
 }
 const outOfDate=computed(()=>form.value.revision!==data.value?.revision||
  form.value.op==='adopt'&&form.value.generated!==latest.value?.generated)
 async function save(){
  if(!writable.value||saving.value||outOfDate.value)return
  const f=form.value
  const {id,op,owner:person,revision,repo}=f
  const text=f.text.trim()
  if(!/^[\w.-]{1,64}$/.test(id)){error.value='编号限 1 至 64 个字母、数字、点、短横线或下划线。';return}
  if(op==='ask'&&questions.value.some(q=>q.id===id)){error.value='已有同编号问题，请换一个编号。';return}
  if(op==='assign'&&tasks.value.some(t=>t.id===id)){error.value='任务编号已存在，请换一个编号。';return}
  if(['ask','approve','decline','assign','finish','cancel'].includes(op)&&!text){error.value='请填写内容。';return}
  if(['assign','reassign'].includes(op)&&!person.trim()){error.value='请选择或填写负责人。';return}
  const action:Record<string,unknown>={op,id}
  if(op==='adopt')action.generated=f.generated
  if(text)action.text=text
  if(op==='assign'||op==='reassign')action.owner=person.trim()
  if(op==='assign'){
   if(f.branch.trim())action.branch=f.branch.trim()
   if(f.needs)action.needs=f.needs
   if(f.at){
    const at=new Date(f.at).getTime()
    if(!Number.isFinite(at)){error.value='请核对计划时间。';return}
    action.at=at
   }
   action.after=f.after
  }
  saving.value=true;error.value=''
  try{
   const res=await boardFetch('v3/plan',{method:'POST',headers:{...opts.headers,'Content-Type':'application/json'},
    body:JSON.stringify({repo,revision,action})})
   if(!res.ok){
    error.value=res.status===409?'计划已变动或采集暂停。请关闭窗口，核对最新记录。':
     res.status===422?await res.text():'未能保存，请检查字段并核对最新记录。'
    await load()
    return
   }
   ++seq
   update(await res.json())
   if(['assign','reassign','cancel','finish','begin'].includes(op)){
    owner.value=''
    status.value=['cancel','finish'].includes(op)?'closed':'open'
   }
   notice.value=verbs[op]+' · '+id+' 已记入本地计划'
   saving.value=false
   opts.close()
  }catch{error.value='未收到保存结果，请先核对操作记录。';await load()}
  finally{saving.value=false}
 }
 return reactive({data,load,issue,notice,writable,ready,incoming,questions,pending,settled,tasks,owners,owner,status,shown,
  audit,showLog,edit,save,form,error,saving,outOfDate,verbs,stateLabel})
}
