// 只识别完整分支名，不以任务标题、相似词或分支名前缀推断关联。
export const localName=name=>name.replace(/^refs\/(?:heads|remotes)\//,'').replace(/^origin\//,'')
export function branchMentions(text){
 const entries=[...text.matchAll(/(?:^|[^a-zA-Z0-9_.\/-])((?:[a-zA-Z0-9_-][\w.-]*\/)+[\w-][\w.-]*)/g)]
 return entries.flatMap((m,i)=>{
  const name=localName(m[1].replace(/\.+$/,''))
  if(!name.includes('/')||/^(?:https?:|github\.com|flowus\.cn|www\.|[0-9]+\/)/i.test(name))return []
  const part=text.slice(m.index+m[0].length,entries[i+1]?.index)
  const commit=part.match(/^[\s@·:：，,、()（）#\x60\-]*(?:提交(?:号)?|commit|HEAD|sha)?[\s@·:：，,、()（）#\x60\-]*([a-f\d]{7,40})(?![\w])/i)?.[1]?.toLowerCase()
  return [{name,commit:commit||null}]
 })
}

const devName=name=>/-dev(?:-\d+)?$/.test(name)
const family=name=>name.replace(/-dev(?=-\d+$|$)/,'')
function mergeIndex(log){
 const result=new Map()
 for(const line of log.split(/\r?\n/)){
  const [sha,seconds,subject='']=line.split('\t')
  const match=subject.match(/^Merge (?:remote-tracking )?branch '([^']+)'(?: into .+)?$/)?.[1]
   ??subject.match(/^Merge pull request #\d+ from [^/]+\/(\S+)$/)?.[1]
   ??subject.match(/^合并[ ：]+([\w./-]+)$/)?.[1]
  if(!match)continue
  const name=localName(match)
  if(devName(name)&&!result.has(name))result.set(name,{sha,time:Number(seconds)*1000})
 }
 return result
}

// 只附加旁证。原始 Git 包含关系、审查覆盖和测试结果始终保持独立。
export function attachEvidence(heads,rows,{devChain,commits,mergeLog=''}={}){
 const byName=new Map(),pairs=new Map(),merges=mergeIndex(mergeLog)
 for(const b of heads){
  const key=localName(b.name)
  if(!byName.has(key))byName.set(key,[])
  byName.get(key).push(b)
 }
 const names=new Set([...byName.keys(),...merges.keys()].filter(devName))
 for(const {id,review,status,refs} of rows){
  const distinct=new Set(refs.map(r=>r.name))
  for(const {name,commit} of refs){
   for(const b of byName.get(name)??[]){
    b.flow??=[]
    if(!b.flow.some(r=>r.id===id&&r.commit===commit))b.flow.push({id,review,status,commit})
   }
   if(!devChain||devName(name)||!byName.has(name))continue
   const candidates=refs.filter(r=>devName(r.name)&&(family(r.name)===name||distinct.size===2&&r.name.split('/')[0]===name.split('/')[0]))
   if(candidates.length!==1)continue
   if(!pairs.has(name))pairs.set(name,[])
   pairs.get(name).push({base:commit,...candidates[0]})
  }
 }
 for(const b of heads){
  const rank=r=>!r.commit?1:b.sha.startsWith(r.commit)?0:2
  b.flow?.sort((a,c)=>rank(a)-rank(c))
 }
 if(!devChain)return
 const all=[...commits]
 function unique(prefix){
  if(!prefix)return null
  const hits=all.filter(sha=>sha.startsWith(prefix))
  return hits.length===1?hits[0]:null
 }
 for(const b of heads){
  const base=localName(b.name)
  if(b.dev||devName(base)||!base.includes('/'))continue
  const paired=pairs.get(base)??[]
  const exact=paired.filter(p=>unique(p.base)===b.sha)
  if(paired.some(p=>p.base)&&!exact.length)continue
  const candidates=new Set([...exact.map(p=>p.name),...[...names].filter(n=>family(n)===base)])
  if(candidates.size!==1)continue
  const [name]=candidates,tips=byName.get(name),merge=merges.get(name)
  if(tips){
   if(tips.some(t=>!t.dev||t.sha!==tips[0].sha)||!exact.length&&b.time>tips[0].time)continue
   b.devVersion={name,sha:tips[0].sha,via:'分支提交'}
  }else if(exact.some(p=>p.commit)){
   const ids=new Set(exact.filter(p=>p.commit).map(p=>unique(p.commit)))
   if(ids.size!==1)continue
   const [sha]=ids
   if(sha&&devChain.has(sha))b.devVersion={name,sha,via:'表中提交'}
  }else if(merge&&merge.time>=b.time){
   b.devVersion={name,sha:merge.sha,via:'合并记录'}
  }
 }
}
