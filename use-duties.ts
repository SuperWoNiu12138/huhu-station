import {computed,ref,watch,type Ref} from 'vue'
import {request} from './project-api'

type Lane={name:string,scope:string}
type Duties={name:string,revision:number,mission:string,models:Lane[],delegates:Lane[],report:string}
type Grant={name:string,admin:boolean,revision:number}
type Change={before:Duties,after:Duties}
const actions={edit:'编辑分工',self:'修改自己的分工',admin:'管理员调整分工',request:'申请调整分工',approve:'同意并应用',deny:'拒绝申请',grant:'授予管理员',revoke:'撤销管理员',restore:'恢复分工'}
type Entry={id:number,kind:keyof typeof actions,actor:string,subject:string,at:number,targets:string[],note:string,origin:number|null}
type State={profiles:Duties[],grants:Grant[],pending:Entry[],latest:number}
type Detail=Entry&{changes:Change[],restore:Change[],stale:boolean,decision:'approve'|'deny'|null}
type Props={
 names:Ref<string[]>,live:Ref<boolean>,ready:Ref<boolean>,side:Ref<string>,
 panel:(title:string)=>void,close:()=>void
}
export function useDuties(opts:Props,busy:Ref<boolean>,error:Ref<string>){
 const {names,live,ready,side,panel,close}=opts
 const state=ref<State>({profiles:[],grants:[],pending:[],latest:0})
 const roleTab=ref('crew'),roleIssue=ref(''),roleNotice=ref('')
 const editing=ref<Duties>(),chosen=ref<Grant>(),detail=ref<Detail>(),restoring=ref(false)
 const records=ref<Entry[]>([]),more=ref(false),loading=ref(false),logIssue=ref('')
 const role=(name:string)=>state.value.profiles.find(p=>p.name===name)
 const grant=(name:string)=>state.value.grants.find(p=>p.name===name)
 const pending=computed(()=>live.value?state.value.pending:[])
 let version=0,historyVersion=0,previewVersion=0
 async function loadRoles(){
  const n=++version
  try{
   const data=await request<State>('duties/state')
   if(n===version){
    const changed=data.latest!==state.value.latest
    state.value=data;roleIssue.value=''
    if(changed&&roleTab.value==='log')void loadLog()
   }
  }catch{if(n===version)roleIssue.value='暂时无法读取分工，请检查本机服务。'}
 }
 async function loadLog(append=false){
  const n=++historyVersion
  const before=append?records.value.at(-1)?.id:0
  loading.value=true;logIssue.value=''
  try{
   const page=await request<{items:Entry[],more:boolean}>('duties/history'+(before?'?before='+before:''))
   if(n===historyVersion){records.value=before?[...records.value,...page.items]:page.items;more.value=page.more}
  }catch{if(n===historyVersion)logIssue.value='无法读取变更记录，请稍后再试。'}
  finally{if(n===historyVersion)loading.value=false}
 }
 watch(roleTab,value=>{
  roleNotice.value=''
  if(value==='log')void loadLog()
 })
 watch(names,(a,b)=>{if(live.value&&a.join()!==b.join())void loadRoles()})
 function edit(name:string){
  const data=role(name)
  if(!ready.value||!data||busy.value)return
  editing.value=JSON.parse(JSON.stringify(data))
  error.value=roleNotice.value=''
  panel('编辑分工')
 }
 const editConflict=computed(()=>!!editing.value&&role(editing.value.name)?.revision!==editing.value.revision)
 async function commit(route:string,input:unknown,notice:string){
  if(!ready.value||busy.value)return
  busy.value=true;error.value=''
  try{
   await request(route,input)
   await loadRoles()
   roleNotice.value=notice
   busy.value=false;close()
  }catch(e){
   error.value=e instanceof Error?e.message:'未能保存，请核对最新分工。'
   await loadRoles()
  }finally{busy.value=false}
 }
 function save(){
  if(editing.value&&!editConflict.value)return commit('duties',editing.value,'已保存 '+editing.value.name+' 的分工。')
 }
 function manage(name:string){
  const access=grant(name)
  if(!access||!ready.value||busy.value)return
  chosen.value={...access}
  error.value=roleNotice.value=''
  panel('确认分工权限')
 }
 function toggle(){
  const item=chosen.value
  if(item)return commit('duties/action',{action:item.admin?'revoke':'grant',name:item.name,revision:item.revision},
   item.admin?'已撤销 '+item.name+' 的管理员权限。':'已将 '+item.name+' 设为本项目的分工管理员。')
 }
 async function review(id:number){
  const n=++previewVersion
  detail.value=undefined;restoring.value=false;error.value=roleNotice.value=''
  panel('分工变更详情')
  try{
   const data=await request<Detail>('duties/detail/'+id)
   if(n===previewVersion&&side.value==='分工变更详情')detail.value=data
  }catch{if(n===previewVersion&&side.value==='分工变更详情')error.value='无法加载这条记录，请关闭后重试。'}
 }
 const requestOpen=computed(()=>detail.value?.kind==='request'&&pending.value.some(p=>p.id===detail.value?.id))
 const stale=computed(()=>{
  const item=detail.value
  if(!item)return true
  const list=restoring.value?item.restore:item.changes
  return item.stale||list.some(c=>role(c.before.name)?.revision!==c.before.revision)
 })
 function decide(action:'approve'|'deny'|'restore'){
  const item=detail.value
  if(!item)return
  const revisions=action==='restore'?item.restore.map(c=>c.before.revision):undefined
  return commit('duties/action',{action,id:item.id,revisions},
   action==='approve'?'已应用这批分工，本次授权已用完。':action==='deny'?'已拒绝本次申请。':'已恢复为变更前的分工，并保存为新版本。')
 }
 const lanes=[{key:'models',label:'模型',placeholder:'例如 代码审查模型'},{key:'delegates',label:'子代理',placeholder:'例如 测试助手'}] as const
 function diffRows(c:Change){
  const rows=[{label:'主要职责',before:c.before.mission,after:c.after.mission}]
  for(const {key,label} of lanes){
   const lines=(p:Duties)=>p[key].map(r=>r.name+' · '+r.scope).join('\n')
   rows.push({label:label+'分工',before:lines(c.before),after:lines(c.after)})
  }
  rows.push({label:'完成后汇报',before:c.before.report,after:c.after.report})
  return rows.filter(row=>row.before!==row.after)
 }
 return {roleTab,loadRoles,role,grant,pending,editing,roleIssue,roleNotice,editConflict,edit,save,lanes,manage,chosen,toggle,
  actions,records,more,loading,logIssue,loadLog,detail,review,requestOpen,restoring,stale,diffRows,decide}
}
