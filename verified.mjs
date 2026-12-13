// 导入已人工核实的旧证据。只从本次已采集到的报告和信件中选择，不按索引打开任意路径。
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {dataRoot} from './data-root.mjs'

export function verifiedIndex(cfg,root=dataRoot){
 const f=path.join(root,'local','verified-'+cfg.id+'.json')
 if(!fs.existsSync(f))return {}
 const info=fs.lstatSync(f)
 if(!info.isFile()||info.size>2000000)throw Error('本机证据索引文件异常')
 const saved=JSON.parse(fs.readFileSync(f,'utf8'))
 return saved.repo===cfg.repo&&Array.isArray(saved.reports)&&Array.isArray(saved.letters)?saved:{}
}
const valid=r=>typeof r?.name==='string'&&/^[a-f0-9]{40}$/.test(r.commit)
export function matchReports(index,jobs,reports,byName,link,warnings){
 const found=new Set()
 if(!jobs||!index.reports?.length)return found
 const docs=new Map([...reports].map(f=>[path.relative(jobs,f).split(path.sep).join('/'),f]))
 for(const r of index.reports){
  const file=docs.get(r.file),branch=byName.get(r.name)
  if(!file||!branch||!valid(r))continue
  const source=link(file)
  if(!source||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==r.hash){
   warnings.push('已核对的报告已变化，请复查 '+r.file)
   continue
  }
  branch.records.push({commit:r.commit,source,verdict:r.verdict,tests:r.tests,review:!!r.verdict,kind:'人工核对的原报告',
   ...(docs.has(r.extra)?{extra:link(docs.get(r.extra))}:{})})
  found.add(file)
 }
 return found
}
export function matchLetters(index,messages,byName){
 for(const r of index.letters??[]){
  if(!valid(r))continue
  const matches=messages.filter(m=>m.deliveryId===r.deliveryId&&m.to===r.to&&(!m.from||m.from===r.actor))
  const branch=byName.get(r.name)
  if(matches.length!==1||!branch)continue
  const {commit,verdict,batch,tests,actor,kind}=r
  branch.records.push({commit,verdict,batch,tests,actor,kind,review:!!verdict,historical:true,source:matches[0].source})
 }
}
