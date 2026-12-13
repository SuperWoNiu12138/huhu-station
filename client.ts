import {createApp,computed,defineComponent,h,ref,shallowRef,onMounted,onUnmounted,nextTick,watch} from 'vue'
import {render} from 'template:board'
import {useWorkspace,type Workspace} from './use-workspace'
import {usePlan} from './use-plan'
import {useProjects} from './use-projects'
import {useCorrespondence} from './use-correspondence'
import {usePresence,type Delivery} from './use-presence'
import {boardFetch,projectRoute} from './project-api'
import {useTrail} from './use-trail'
import {mailboxes as builtins,ownerName,letterText} from './mailbox.mjs'
import {usePartners} from './use-partners'
import {currentTask,missingReport,hasReport} from './task-scope.mjs'
import {decisionLog,mailKey,replyIndex} from './markers.mjs'

type FileRef={file:string,url:string,mtime:number}
type Evidence={source:FileRef,commit:string,kind:string,review:boolean,tests?:string,verdict?:string,delta?:number,extra?:FileRef,batch?:string}
type Tracking={scope:string,owner:string,progress:string}
type FlowRow={id:string,review:string,status:string,commit:string|null}
type FlowMeta={fetched:number,attempted:number,problem:string,count:number}
type Branch={flow?:FlowRow[],devVersion?:{name:string,sha:string,via:string},name:string,sha:string,time:number,remote:boolean,dev:boolean,master:boolean,integration:boolean|null,work?:string,tracking?:Tracking,records:Evidence[]}
type Task={hasReport?:boolean,id:string,name:string,code?:string,group:string,status:'normal'|'error'|'unknown'|'open',quiet?:boolean,prior?:boolean,work?:string,start:number,done:number,log:number,sources:FileRef[]}
type Letter={deliveryId?:string,replyTo?:string[],kind?:string,from?:string,title:string,when:string,unread:boolean,to:string,source:FileRef,related:string[],decisions:string[]}
type Commit={sha:string,time:number}
type Diff={base:string,tip:string,ahead:number,behind:number,added:Commit[],missing:Commit[]}
type Snapshot={flowus?:FlowMeta,project:string,primary?:string,workspace?:Workspace,repo:string,jobs:string|null,mailboxes?:string[],mailConfigured?:boolean,integration:string|null,main:Branch[],branches:Branch[],integrations:Branch[],tasks:Task[],diffs:Diff[],board:FileRef|null,generated:number,quietMinutes:number,messages:Letter[],warnings:string[],unlinked:(Tracking&{label:string})[]}
type Version={id:number,generated:number,changes:string[]}
const titles=['工作台','分支','后台任务','集成','信箱','历史','伙伴','计划']
const paths:Record<string,string>={
 branch:'M6 3v12m0 0a3 3 0 1 0 .01 0M18 9a3 3 0 1 0-.01 0M18 9q0 9-9 9',
 repo:'M4 20V5q0-2 2-2h14v18H6a2 2 0 0 1 0-4h14M9 3v7l2.5-2 2.5 2V3',
 next:'M4 12h16m-6-6 6 6-6 6',right:'M9 6l6 6-6 6',close:'M6 6l12 12M18 6L6 18',
 alert:'M12 7v6m0 4v.1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 check:'M5 12l4.5 4.5L19 7',scan:'M21 10a9 9 0 1 0-2 8M21 4v6h-6',
 clock:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M12 7v5l3 2',
 search:'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 16l5 5',
 mail:'M3 5h18v14H3zM3 5l9 8 9-8',file:'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4',
 info:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 16v-4m0-4v.1',
 merge:'M6 6v10m0-10c0 8 12 3 12 11M9 5a3 3 0 1 0-6 0 3 3 0 1 0 6 0M9 19a3 3 0 1 0-6 0 3 3 0 1 0 6 0M21 19a3 3 0 1 0-6 0 3 3 0 1 0 6 0'
}
const Icon=defineComponent({props:{name:{type:String,required:true}},setup(p){return ()=>h('svg',{viewBox:'0 0 24 24',width:17,height:17,fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true},[h('path',{d:paths[p.name]})])}})
const fmt=(stamp:number,full=false)=>stamp?new Date(stamp).toLocaleString('sv-SE',{year:full?'numeric':undefined,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:full?'2-digit':undefined}):'未记录'
const short=(s:string)=>s.slice(0,9)
const reviews=(b:Branch)=>b.records.filter(r=>r.review)
const covers=(b:Branch)=>reviews(b).find(r=>r.commit===b.sha)
const expired=(b:Branch)=>!!reviews(b).length&&!covers(b)
const tested=(b:Branch)=>b.records.find(r=>r.tests&&r.commit===b.sha)
function review(b:Branch){
 const r=covers(b)
 return r?(r.extra?'有初审记录':'已审当前版'):expired(b)?'只审过旧提交':'未记录'
}
const reached=(b:Branch)=>b.dev||!!b.devVersion
const waiting=(b:Branch)=>!reached(b)&&!b.integration
const matchesHead=(b:Branch,r:FlowRow)=>!!r.commit&&b.sha.startsWith(r.commit)
function flowSummary(b:Branch){
 const rows=b.flow??[]
 const current=rows.filter(r=>matchesHead(b,r)), scope=current.length?current:rows
 const values=[...new Set(scope.map(r=>r.review||'未填审核'))]
 const states=[...new Set(scope.map(r=>r.status||'未填状态'))]
 const multiple=values.length>1||states.length>1
 const label=multiple?values.slice(0,2).join(' / ')+(values.length>2?'…':''):values[0]
 const detail=multiple?'结论不一':states[0]
 const hint=current.length?'当前提交':scope.every(r=>r.commit)?'提交不同':scope.every(r=>!r.commit)?'无提交号':'待核对提交'
 return {label,detail:detail+' · '+hint+(rows.length>1?' · 共 '+rows.length+' 条':'')}
}
function stage(b:Branch){return b.dev?'已进主线':b.devVersion?'-dev 版已进主线':b.integration?'已进集成':b.integration==null?'未进主线':'未进集成'}
const outstanding=(b:Branch)=>expired(b)&&waiting(b)
const status=(t:Task)=>t.quiet?'可能卡住':({normal:'正常退出',error:'异常退出',open:'无结束标记',unknown:'退出码未知'})[t.status]
function progress(b:Branch,home=false){
 if(home&&!waiting(b))return stage(b)
 const r=covers(b)
 return r?.batch&&waiting(b)&&b.tracking?.progress.includes('待合')?r.batch:b.tracking?.progress||stage(b)
}
function pathOf(s:FileRef){return decodeURIComponent(new URL(s.url).pathname.slice(1)).replaceAll('/','\\')}
const embedded=document.getElementById('data')
const iconHref=document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href
const logo=iconHref==='data:,'?'':iconHref
const picture=(id:string)=>document.querySelector<HTMLMetaElement>('meta[name='+id+']')?.content||''
const fox=picture('fox')||logo
type CrewMode='animal'|'human'
const looks={animal:'小动物',human:'拟人'}
const lineupArt={animal:picture('lineup'),human:picture('lineup-human')}
const crew=[
 {name:'Codex',role:'银狐工匠',humanRole:'翡翠龙娘',note:'桌面端负责梳理方案、开发和复核。后台 Codex 接手分配好的任务，完成后留下报告。',tab:4,to:'Codex'},
 {name:'Claude',role:'红狐驿长',humanRole:'向日葵少女',note:'安排分工，协调分支，核对审查和测试记录，再把改动合到一起。',tab:4,to:'Claude'},
 {name:ownerName,role:'驿站掌柜',note:'定方向、选方案，最后决定哪些改动可以发布。小旗子一挥，大家就去看信箱。',tab:0,to:''},
 {name:'小赤狐',role:'驿站信使',note:'叼着信在伙伴们的信箱之间跑。这里可以查看来信，签收和回复仍在原来的信箱里进行。',tab:4,to:''},
 {name:'Gemini',role:'星耳猫猫',humanRole:'星耳猫娘',note:'画出驿站伙伴，打磨界面和文案，帮大家看清页面里最重要的事。',tab:4,to:'Gemini'},
]
const portraits=new Map(builtins.map(name=>{
 const key=name.toLowerCase(),animal=picture(key)
 return [name,{animal,human:picture(key+'-human')||animal}]
}))
const workerPortrait=picture('codex-worker-human')
const crewKey='huhu.crewMode'
function initialMode():CrewMode{
 try{
  const saved=embedded?localStorage.getItem(crewKey):picture('crew-mode')
  if(saved==='human'&&lineupArt.human)return 'human'
 }catch{/* 离线页可以在浏览器禁用本地存储时打开。 */}
 return 'animal'
}
const live=!embedded
const apiHeaders={'X-Fox-Post':'1'}
async function get<T>(route:string):Promise<T>{
 const res=await boardFetch(route,{cache:'no-store'})
 if(!res.ok)throw Error(String(res.status))
 return await res.json()
}
const app=createApp({components:{Icon},render,setup(){
 const projects=useProjects()
 const tab=ref(0),filter=ref(''),search=ref(''),group=ref(''),limit=ref(30)
 const mode=ref<CrewMode>(initialMode()),savingLook=ref(false),lookError=ref('')
 const lineup=computed(()=>lineupArt[mode.value])
 const selected=ref(ownerName)
 // 两幅合照的站位不同，按照姓名而非位置保留当前选中的伙伴。
 const [codex,claude,snail,courier,gemini]=crew
 const partners=computed(()=>mode.value==='animal'?crew:[claude,gemini,snail,codex,courier])
 function avatar(label?:string,look:CrewMode=mode.value){
  if(!label)return ''
  const matches=mailboxes.value.includes(label)?[label]:builtins.filter(n=>label.includes(n))
  const name=matches.length===1?matches[0]:''
  if(!name)return ''
  if(look==='human'&&workerPortrait&&name==='Codex'&&label.includes('后台'))return workerPortrait
  const preset=portraits.get(name)?.[look]
  return team.partnerAvatar(name,look,preset)
 }
 async function changeLook(look:CrewMode){
  if(savingLook.value||look===mode.value&&!lookError.value)return
  mode.value=look
  savingLook.value=true;lookError.value=''
  try{
   if(live){
    const res=await boardFetch('crew/'+look,{method:'POST',headers:apiHeaders})
    if(!res.ok)throw Error()
   }else localStorage.setItem(crewKey,look)
  }catch{lookError.value='形象已切换，但未能保存。点击当前形象可重试。'}
  finally{savingLook.value=false}
 }
 const latest=shallowRef<Snapshot|null>(embedded?JSON.parse(embedded.textContent!):null)
 const past=shallowRef<Snapshot|null>(null),history=shallowRef<Version[]>([])
 const workspace=useWorkspace<Snapshot>({latest,past,tab,filter,search,live,headers:apiHeaders})
 const {d,lens,pinned,resetLens}=workspace
 const team=usePartners(d,selected,mode,fox||logo||'data:image/svg+xml,'+encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#ffead9"/><path d="'+paths.mail+'" fill="none" stroke="#aa4924" stroke-width="1.5"/></svg>'))
 const {mailboxes}=team
 const partner=computed(()=>crew.find(p=>p.name===selected.value)??team.extra.value.find(p=>p.name===selected.value)??snail)
 const network=ref(live?'正在连接':'本地快照'),busy=ref(false),problem=ref('')
 let stream:EventSource|undefined,seq=0,peek=0
 const modal=ref<HTMLDialogElement>(),side=ref(''),branchName=ref(''),taskId=ref(''),diff=shallowRef<Diff>(),direction=ref<'added'|'missing'>('added')
 const plan=usePlan({latest,past,live,headers:apiHeaders,panel,close,enabled:computed(()=>!problem.value&&network.value==='实时同步')})
 const timeline=useTrail(d,side,branchName,taskId,computed(()=>live&&!past.value&&!pinned.value))
 const source=shallowRef<FileRef>(),sourceText=ref(''),letter=shallowRef<Letter>()
 const desk=useCorrespondence({current:d,names:mailboxes,side,letter,panel,go,close,
  live:computed(()=>live&&!past.value&&!pinned.value),
  ready:computed(()=>live&&!past.value&&!pinned.value&&!problem.value&&network.value==='实时同步')})
 const branches=computed(()=>[...d.value.main,...d.value.integrations,...d.value.branches])
 const branch=computed(()=>branches.value.find(b=>b.name===branchName.value))
 const task=computed(()=>d.value.tasks.find(t=>t.id===taskId.value))
 const integration=computed(()=>d.value.integrations.find(b=>b.name===d.value.integration))


 const risks=computed(()=>d.value.branches.filter(outstanding))
 const olderReviews=computed(()=>d.value.branches.filter(expired).length)
 const primary=computed(()=>d.value.primary||'dev')
 const hasMaster=computed(()=>primary.value!=='master'&&d.value.main.some(b=>b.name==='master'))
 const tracking=computed(()=>d.value.branches.filter(b=>b.tracking))
 const log=computed(()=>decisionLog(d.value))
 const decisions=computed(()=>log.value.items.flatMap(item=>{
  if(item.state!=='pending')return []
  const entry=item.events[0]
  const m=d.value.messages.find(letter=>mailKey(letter)===mailKey(entry))
  return m?[{m,text:entry.text}]:[]
 }))
 const ambiguous=computed(()=>log.value.counts.ambiguous)
 const lastDelivery=shallowRef<Delivery|null>(null)
 const delivery=computed(()=>live&&!past.value&&!pinned.value?lastDelivery.value:null)
 const wake=computed(()=>delivery.value?.wake)
 const wakeBusy=ref(false),wakeError=ref('')
 const presence=usePresence(delivery,d,mailboxes,computed(()=>network.value==='实时同步'&&!problem.value))
 async function wakeAction(action:'pause'|'resume'|'retry'){
  if(!wake.value||wakeBusy.value)return
  wakeBusy.value=true;wakeError.value=''
  try{
   const res=await boardFetch('watch/'+action,{method:'POST',headers:apiHeaders})
   if(!res.ok)throw Error()
   lastDelivery.value=await res.json()
  }catch{wakeError.value='操作未确认，请刷新后重试。'}
  finally{wakeBusy.value=false}
 }
 const replies=computed<Map<string,Letter>>(()=>replyIndex(d.value.messages))
 const replyFor=(m:Letter)=>m.deliveryId?replies.value.get(m.deliveryId):undefined
 const receipt=(m:Letter)=>m.deliveryId?delivery.value?.receipts?.[m.deliveryId]:undefined
 function mailStatus(m:Letter){
  if(replyFor(m))return '已回复'
  if(m.to===desk.ownerName)return m.unread?'未读':'已读'
  const entry=receipt(m)
  if(entry?.working)return '处理中'
  if(!m.unread)return '已读'
  if(entry?.received)return '已查收'
  return delivery.value&&!delivery.value.unavailable?'待查收':'未读'
 }
 const unread=computed(()=>d.value.messages.filter(m=>m.unread))

 const inBatch=computed(()=>tracking.value.filter(b=>b.integration))
 const inDev=computed(()=>tracking.value.filter(reached))
 const outside=computed(()=>tracking.value.filter(waiting))
 function topic(b:Branch){
  const scope=b.tracking?.scope
  if(scope&&scope!=='各处')return scope.replace(/（[^）]*(axis-ui|app\/|beta\/)[^）]*）/g,'')
  return b.name
 }
 const pastTest=computed(()=>integration.value?.records.find(r=>r.tests&&r.commit!==integration.value?.sha))
 const trackedView=ref('all')
 const focusRows=computed(()=>{
  switch(trackedView.value){
   case 'outside':return outside.value
   case 'batch':return inBatch.value
   case 'dev':return inDev.value
   default:return [...outside.value,...tracking.value.filter(b=>!waiting(b))].sort((a,b)=>Number(expired(b))-Number(expired(a)))
  }
 })
 const expandedTasks=ref(false)
 const recent=computed(()=>d.value.tasks.filter(t=>currentTask(t,d.value.generated)))
 const archived=computed(()=>d.value.tasks.length-recent.value.length)
 const scope=computed(()=>expandedTasks.value||search.value.trim()?d.value.tasks:recent.value)
 const groups=computed(()=>[...new Set(d.value.tasks.map(t=>t.group))])
 const missingCount=computed(()=>scope.value.filter(missingReport).length)
 const counts=computed(()=>['normal','error','open','unknown'].map(key=>({key,name:({normal:'正常退出',error:'异常退出',open:'无结束标记',unknown:'退出码未知'} as Record<string,string>)[key],total:scope.value.filter(t=>t.status===key).length})))
 const match=(...values:unknown[])=>values.flat(2).join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
 const filtered=computed(()=>d.value.branches.filter(b=>match(b.name,b.sha,b.devVersion?.name,b.flow?.map(r=>[r.review,r.status,r.commit]),b.tracking?.scope,b.tracking?.owner,b.tracking?.progress,b.records.map(r=>[r.commit,r.verdict]))&&(!filter.value||
  ({stale:expired(b),openReview:outstanding(b),active:!!b.tracking,reviewed:!!covers(b),empty:!reviews(b).length,tested:!!tested(b),flow:!!b.flow?.length,patch:!!b.devVersion,waiting:waiting(b),batch:b.integration&&!reached(b),dev:reached(b),local:!b.remote,remote:b.remote} as Record<string,unknown>)[filter.value]))
  .sort((a,b)=>Number(!!b.tracking)-Number(!!a.tracking)||b.time-a.time))
 const taskRows=computed(()=>scope.value.filter(t=>match(t.id,t.work)&&
  (!filter.value||filter.value===t.status||filter.value==='missing'&&missingReport(t))&&(!group.value||group.value===t.group))
  .sort((a,b)=>Number(b.status==='open')-Number(a.status==='open')||Number(missingReport(b))-Number(missingReport(a))))
 const letters=computed(()=>d.value.messages.filter(m=>desk.accepts(m)&&match(m.title,m.from,m.to,m.related)&&
  (!filter.value||filter.value==='new'&&m.unread||(desk.folder==='@mine'||desk.folder==='@reports'?m.from:m.to)===filter.value)))
 const stack=shallowRef<{title:string,scroll:number,branch:string,task:string,treePath:string,overlapFile:string,letter?:Letter}[]>([])
 function back(){
  const previous=stack.value.at(-1)
  if(!previous)return
  stack.value=stack.value.slice(0,-1)
  branchName.value=previous.branch;taskId.value=previous.task;letter.value=previous.letter
  workspace.path.value=previous.treePath;workspace.file.value=previous.overlapFile
  panel(previous.title,previous.scroll)
 }
 function remember(){
  if(!side.value||!modal.value?.open)return
  stack.value=[...stack.value.slice(-11),{title:side.value,scroll:modal.value.scrollTop,branch:branchName.value,task:taskId.value,treePath:workspace.path.value,overlapFile:workspace.file.value,letter:letter.value}]
 }
 function close(){if(plan.saving||desk.busy)return;stack.value=[];modal.value?.close();side.value='';sourceText.value='';source.value=undefined}
 function go(index:number,key=''){
  close();tab.value=index;trackedView.value='all';expandedTasks.value=false
  desk.notice=''
  desk.folder=index===4&&key.startsWith('@')?key:''
  resetLens('branches',desk.folder?'':key);group.value='';limit.value=30;window.scrollTo(0,0)
 }
 function browse(next:'branches'|'files'|'trees',key='',name=''){
  close();tab.value=1;resetLens(next,key,name);limit.value=30;window.scrollTo(0,0)
 }
 function openTree(value:string){remember();workspace.path.value=value;panel('工作树详情')}
 function openFile(value:string){remember();workspace.file.value=value;panel('文件重叠')}
 function taskById(id:string){const found=d.value.tasks.find(t=>t.id===id);if(found)openTask(found)}
 function eventLetter(e:{actor?:string,when:string,title:string,to:string}){
  return d.value.messages.find(m=>(m.from??null)===(e.actor??null)&&m.when===e.when&&m.title===e.title&&m.to===e.to)
 }
 function openTouch(name:string){
  if(branches.value.some(b=>b.name===name))openBranch(name)
  else openTree(name)
 }
 watch([expandedTasks,filter,group,search,lens,workspace.selectedBranch],()=>{limit.value=30})
 async function panel(title:string,top=0){
  side.value=title;sourceText.value='';source.value=undefined
  await nextTick()
  if(modal.value){if(!modal.value.open)modal.value.showModal();modal.value.scrollTop=top;modal.value.querySelector<HTMLButtonElement>(".drawerHead button")?.focus({preventScroll:true})}
 }
 function openBranch(name:string){remember();branchName.value=name;panel('分支详情')}
 function openTask(t:Task){remember();taskId.value=t.id;panel('任务详情')}
 function openDiff(x:Diff,k:'added'|'missing'){diff.value=x;direction.value=k;panel('提交差异')}
 function openPlanLetter(item:Letter){
  const m=d.value.messages.find(letter=>mailKey(letter)===mailKey(item))
  if(m)openLetter(m)
 }
 function openLetter(m:Letter){remember();letter.value=m;panel('信件详情')}
 async function showSource(f:FileRef,m?:Letter){
  if(!live){source.value=f;sourceText.value='';await nextTick();modal.value?.querySelector('.original')?.scrollIntoView({block:'start'});return}
  source.value=f
  sourceText.value='正在读取…'
  await nextTick();modal.value?.querySelector('.original')?.scrollIntoView({block:'start'})
  if(!f.file.endsWith('.md')||past.value||pinned.value){sourceText.value='请按上方路径在本机查看当前文件。';return}
  try{
   const res=await boardFetch('source',{method:'POST',headers:apiHeaders,body:f.url})
   if(!res.ok)throw Error()
   const raw=await res.text()
   if(source.value!==f)return
   sourceText.value=m?(letterText(raw,m,mailboxes.value)||'文件已更新或存在重名信件，请查看本机原件。'):raw
  }catch{sourceText.value='文件已变化或无法预览，请核对本地路径后再试。'}
 }
 async function sync(){
  const n=++seq
  try{
   const state=await get<{data:Snapshot,history:Version[],stale:boolean,starting:boolean,delivery:Delivery|null}>('state')
   if(n!==seq)return
   latest.value=state.data;history.value=state.history;lastDelivery.value=state.delivery
   void desk.loadRoles()
   const opened=letter.value?.deliveryId
   if(opened&&!past.value&&!pinned.value)letter.value=state.data.messages.find(m=>m.deliveryId===opened)??letter.value
   void plan.load()
   network.value=state.starting?'正在同步':'实时同步'
   problem.value=state.starting?'正在核对本机数据，先显示上次记录。同步后即可编辑计划。':state.stale?'采集失败，已保留上次数据。':''
  }catch{network.value='连接中断';problem.value='未读取到新数据，请检查本地服务。'}
  finally{busy.value=false}
 }
 const flowBusy=ref(false),flowError=ref('')
 async function syncFlow(manual=false){
  if(!live||past.value||pinned.value||!d.value?.flowus||flowBusy.value)return
  if(!manual&&Date.now()-d.value.flowus.attempted<600000)return
  flowBusy.value=true
  flowError.value=''
  try{
   const res=await boardFetch(manual?'flowus/refresh':'flowus/sync',{method:'POST',headers:apiHeaders})
   if(!res.ok)throw Error()
   const meta:FlowMeta=await res.json()
   flowError.value=meta.problem
  }catch{flowError.value='未能更新任务表，请检查本机服务。'}
  finally{flowBusy.value=false}
 }
 watch(()=>tab.value===1&&lens.value==='branches'&&!!d.value?.flowus&&!past.value&&!pinned.value,visible=>{
  if(visible)void syncFlow()
 })
 async function refresh(){
  if(!live){panel('数据来源');return}
  busy.value=true
  try{
   const res=await boardFetch('refresh',{method:'POST',headers:apiHeaders})
   if(!res.ok)throw Error()
  }catch{busy.value=false;network.value='连接中断';problem.value='本机服务不可用。'}
 }
 async function recall(v?:Version){
  const n=++peek
  try{
   const old=v?await get<Snapshot>('history/'+v.id):null
   if(n===peek){past.value=old;go(0)}
  }catch{problem.value='这版历史已不可用，请重新同步。'}
 }
 function slash(e:KeyboardEvent){
  if(e.key==='/'&&!modal.value?.open&&!projects.projectDialog.value?.open&&!e.ctrlKey&&!e.metaKey&&!(e.target instanceof HTMLInputElement)){
   e.preventDefault()
   if(![1,2,4].includes(tab.value))go(1)
   nextTick(()=>document.getElementById('find')?.focus())
  }
 }
 onMounted(()=>{
  if(live){
   stream=new EventSource(projectRoute('events'))
   stream.addEventListener('snapshot',sync)
   stream.addEventListener('open',team.loadPortraits)
   stream.addEventListener('open',desk.loadRoles)
   stream.addEventListener('duties',desk.loadRoles)
   stream.addEventListener('portraits',team.loadPortraits)
   stream.addEventListener('crew',e=>{
    const value=JSON.parse(e.data)
    if(value==='animal'||value==='human'&&lineupArt.human){mode.value=value;lookError.value=''}
   })
   stream.addEventListener('delivery',e=>{lastDelivery.value=JSON.parse(e.data)})
   stream.addEventListener('plan',plan.load)
   stream.addEventListener('inspection',workspace.onInspection)
   stream.addEventListener('unavailable',()=>{busy.value=false;network.value='同步失败';problem.value='本轮采集失败，已保留上次数据。'})
   stream.onerror=()=>{busy.value=false;network.value='正在重连'}
  }
  window.addEventListener('keydown',slash)
 })
 onUnmounted(()=>{stream?.close();window.removeEventListener('keydown',slash)})
 return {plan,openPlanLetter,delivery,wake,...presence,wakeAction,wakeBusy,wakeError,mailStatus,replyFor,receipt,...workspace,...timeline,browse,openTree,openTouch,openFile,taskById,eventLetter,back,stack,logo,fox,lineup,partners,partner,selected,avatar,ambiguous,tab,filter,group,search,limit,live,network,busy,problem,past,history,titles,
  ...projects,...team,desk,primary,hasMaster,outstanding,olderReviews,
  matchesHead,flowSummary,reached,waiting,syncFlow,flowBusy,flowError,missingReport,hasReport,archived,missingCount,expandedTasks,
  flags: (b:Branch)=>[b.integration==null?'':b.integration?'已进集成':'未含于集成',(b.dev?'已进 ':'未进 ')+primary.value,hasMaster.value?(b.master?'已进 master':'未进 master'):''].filter(Boolean).join(' · '),
  looks,mode,changeLook,savingLook,lookError,canChangeLook:!!lineupArt.human,
  inBatch,inDev,outside,topic,pastTest,trackedView,focusRows,integration,tracking,risks,decisions,unread,groups,counts,filtered,taskRows,letters,
  modal,side,branches,branch,task,diff,direction,source,sourceText,letter,
  short,fmt,review,reviews,covers,expired,tested,stage,status,progress,pathOf,go,close,panel,openBranch,openTask,openDiff,openLetter,showSource,refresh,recall}
}})
app.mount('#app')
