import {ref,computed,nextTick} from 'vue'
import {projectId} from './project-api'

type Project={id:string,repo:string,primary:string}
const blank=()=>({repo:'',base:'',integration:'',mail:'',jobs:'',id:''})
export function useProjects(){
 const projectDialog=ref<HTMLDialogElement>()
 const adding=ref(false),directoryBusy=ref(false),directoryError=ref(''),initial=ref('')
 const entries=ref<Project[]>([]),input=ref(blank())
 const currentProject=computed(()=>projectId||initial.value)
 const projectName=(p:Project)=>p.repo.split(/[\\/]/).at(-1)||p.id
 async function showProjects(){
  if(directoryBusy.value)return
  directoryBusy.value=true
  adding.value=false
  directoryError.value=''
  projectDialog.value?.showModal()
  try{
   const res=await fetch('projects',{cache:'no-store'})
   if(!res.ok)throw Error()
   const snapshot=await res.json()
   initial.value=snapshot.initial
   entries.value=snapshot.items
  }catch{directoryError.value='未能读取项目列表，请确认驿站服务已更新。'}
  finally{directoryBusy.value=false}
 }
 async function selectProject(item:Project){
  if(directoryBusy.value)return
  if(item.id===currentProject.value){projectDialog.value?.close();return}
  directoryBusy.value=true
  directoryError.value=''
  try{
   const res=await fetch('p/'+item.id+'/ready',{cache:'no-store'})
   if(!res.ok||(await res.json()).projectId!==item.id)throw Error()
   // 保留 WebView 的固定地址。整页重新挂载，旧的历史、弹窗和异步回调都留在原页面。
   window.history.replaceState({...window.history.state,huhuProject:item.id},'')
   window.location.reload()
  }catch{
   directoryError.value='项目暂时打不开。请检查仓库路径和基线分支，当前项目没有切换。'
   directoryBusy.value=false
  }
 }
 function startAdding(){
  adding.value=true
  directoryError.value=''
  void nextTick(()=>projectDialog.value?.querySelector('input')?.focus())
 }
 async function registerProject(){
  if(directoryBusy.value)return
  directoryBusy.value=true
  directoryError.value=''
  let item:Project
  try{
   const res=await fetch('projects',{method:'POST',headers:{'X-Fox-Post':'1','Content-Type':'application/json'},body:JSON.stringify(input.value)})
   if(!res.ok){directoryError.value=res.status===422?await res.text():'登记失败，请检查项目资料和本机服务。';return}
   item=await res.json()
   entries.value.push(item)
   input.value=blank()
   adding.value=false
  }catch{directoryError.value='网络连接中断，请重新打开项目列表核对登记结果。';return}
  finally{directoryBusy.value=false}
  await selectProject(item)
 }
 return {projectDialog,showProjects,adding,directoryBusy,directoryError,entries,currentProject,projectName,
  projectInput:input,startAdding,selectProject,registerProject}
}
