function makeTrend(branches,prior,base,merges,graph,tip){
 const parents=new Map(graph.map(l=>{const [id,...p]=l.split(' '); return [id,p]}))
 const seen=new Set()
 const steps=[base,...merges]
 if(steps.at(-1)!==tip)steps.push(tip)
 return steps.map((sha,i)=>{
  const stack=[sha]
  while(stack.length){
   const k=stack.pop()
   if(seen.has(k))continue
   seen.add(k)
   stack.push(...(parents.get(k)??[]))
  }
  const included=branches.filter(b=>prior.has(b.ref)||seen.has(b.sha))
  return {sha,step:Math.min(i,merges.length),local:included.filter(b=>!b.remote).length,remote:included.filter(b=>b.remote).length}
 })
}
function parseHeader(s){
 const [obj,res,...other]=s.split(/\r?\n/).map(t=>t.trim()).filter(t=>t&&!t.startsWith('#')).slice(0,5)
 const match=obj?.match(/^对象[：:]\s*`?(\S+)@([a-f0-9]{40})`?$/i)
 const verdict=res?.match(/^结论[：:]\s*(.{1,240})$/)?.[1]
 if(!match||!verdict)return null
 const fields=Object.fromEntries(other.map(t=>t.match(/^(类型|测试|执行人)[：:]\s*(.{1,200})$/)?.slice(1)).filter(Boolean))
 return {name:match[1],commit:match[2].toLowerCase(),verdict,type:fields.类型,tests:fields.测试,actor:fields.执行人}
}
function classify({done,exit,log,start},now,quietMinutes){
 const code=exit?.match(/(?:^|\s)exit=(-?\d+|died)(?=\s|$)/i)?.[1]?.toLowerCase()
 if(done&&(!start||done>=start))return {status:code==='0'?'normal':code?'error':'unknown',code}
 return {status:'open',quiet:!!log&&now-log>quietMinutes*60000,prior:!!done}
}
export {parseHeader, classify, makeTrend}
