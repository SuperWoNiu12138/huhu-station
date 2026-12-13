import {boardFetch} from './project-api'
import {computed,ref,shallowRef,watch,type Ref} from 'vue'
import {overlaps,overlapMatches,treeMatches,treeLabel} from './presentation.mjs'

type Touch={name:string,committed:boolean,local:boolean}
type Overlap={file:string,touched:Touch[],local:number,product:boolean}
type Tree={path:string,primary:boolean,branch:string|null,sha:string|null,locked:boolean,prunable:boolean,detached:boolean,bare:boolean,inspect:string,modified:number|null,inBase:boolean|null}
export type Workspace={worktrees:Tree[],conflicts:{file:string,touched:Touch[]}[],scope:{full:boolean,base:string,baseSha:string,candidates:string[],skipped:string[],unavailable:string[]}}

export function useWorkspace<T extends {repo:string,generated:number,workspace?:Workspace}>(opts:{
 latest:Ref<T|null>,past:Ref<T|null>,tab:Ref<number>,filter:Ref<string>,search:Ref<string>,live:boolean,headers:Record<string,string>
}){
 const {latest,past,tab,filter,search,live,headers}=opts
 const lens=ref<'branches'|'files'|'trees'>('branches')
 const selectedBranch=ref(''),path=ref(''),file=ref('')
 const inspection=shallowRef<T|null>(null), scanning=ref(false),scanError=ref('')
 const scanProgress=ref('')
 function onInspection(e:MessageEvent){
  if(!scanning.value)return
  const {done,total}=JSON.parse(e.data)
  scanProgress.value='正在检查 '+done+' / '+total
 }
 const pinned=computed(()=>!past.value&&tab.value===1&&lens.value!=='branches'&&!!inspection.value)
 const d=computed<T>(()=>(past.value||(pinned.value?inspection.value:latest.value))!)
 const ws=computed(()=>d.value?.workspace)
 const rows=computed<Overlap[]>(()=>ws.value ? overlaps(d.value) : [])
 const files=computed(()=>rows.value.filter(r=>!r.product))
 const localCount=computed(()=>files.value.filter(r=>r.local>0).length)
 const multiple=computed(()=>files.value.filter(r=>r.local>1).length)
 const trees=computed(()=>(ws.value?.worktrees||[]).slice().sort((a,b)=>
  Number(b.primary)-Number(a.primary)||Number(treeMatches(b,'attention'))-Number(treeMatches(a,'attention'))||
  (b.modified||0)-(a.modified||0)||(a.branch||a.path).localeCompare(b.branch||b.path)))
 const find=(...fields:(string|null)[])=>fields.join(' ').toLowerCase().includes(search.value.trim().toLowerCase())
 const results=computed(()=>rows.value.filter(r=>overlapMatches(r,filter.value)
  &&(!selectedBranch.value||r.touched.some(t=>t.name===selectedBranch.value))
  &&find(r.file,...r.touched.map(t=>t.name))))
 const treeRows=computed(()=>trees.value.filter(t=>treeMatches(t,filter.value)&&find(t.branch,t.path,t.sha)))
 const overlap=computed(()=>rows.value.find(r=>r.file===file.value))
 const tree=computed(()=>trees.value.find(t=>t.path===path.value))
 const touching=(name:string)=>rows.value.filter(r=>r.touched.some(t=>t.name===name)).length
 function resetLens(next:typeof lens.value='branches',key='',name=''){
  lens.value=next;filter.value=key;search.value='';selectedBranch.value=name
 }
 function release(){
  inspection.value=null;scanError.value=''
  if(['local','multiple','committed'].includes(filter.value))filter.value=''
 }
 async function inspect(){
  if(scanning.value||!live||past.value)return
  scanning.value=true;scanError.value='';scanProgress.value=''
  const repo=latest.value?.repo
  try{
   const res=await boardFetch('inspect',{method:'POST',headers})
   if(!res.ok)throw Error()
   const result:T=await res.json()
   if(result.repo!==repo||result.repo!==latest.value?.repo||!result.workspace?.scope.full)throw Error()
   inspection.value=result
  }catch{scanError.value='检查未完成，仍显示原来的数据。请稍后重试。'}
  finally{scanning.value=false}
 }
 watch(()=>latest.value?.repo,(repo,old)=>{if(old&&old!==repo)release()})
 return {d,lens,ws,selectedBranch,path,file,overlap,tree,rows,files,trees,results,treeRows,localCount,multiple,touching,treeLabel,
  pinned,scanning,scanError,scanProgress,onInspection,inspect,release,resetLens}
}
