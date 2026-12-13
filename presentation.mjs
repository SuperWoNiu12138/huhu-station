// 把快照中的事实转换成可筛选的行。保留未检查、检查失败和零改动的区别。
const products = /^(?:app\/(?:backend\.js|registry\.json|whats-new\.json|shared-vue-[A-Z0-9]+\.js)|modules\/honkai-star-rail\/(?:features\/(?:axis|axis-commission|records|roster|team-builder|relic-system|score-videos|turn-battle)\/ui\.js|features\/axis\/axis-(?:chunk-[A-Z0-9]+|worker|search-worker)\.js|data\/(?:axis_lightcone_names|score_videos|damage_data|eidolon_levels)\.json)|beta\/docs\/生成\/未建模清单\.md)$/i

export function overlaps(data) {
  return (data.workspace?.conflicts ?? []).map(({file,touched})=>{
    const local = touched.filter(t=>t.local).length
    return {file, touched:[...touched].sort((a,b)=>Number(b.local)-Number(a.local)), local,
      product:data.projectId==='default' && products.test(file)}
  }).sort((a,b)=>Number(a.product)-Number(b.product)||b.local-a.local||b.touched.length-a.touched.length||a.file.localeCompare(b.file))
}

export function treeLabel(tree) {
  if (tree.bare) return '裸仓库'
  if (tree.prunable) return '路径待核对'
  if (tree.inspect==='unavailable') return '无法检查'
  if (tree.inspect!=='checked') return '未检查'
  return tree.modified>0 ? tree.modified+' 个改动' : '无本地改动'
}

export function treeMatches(tree,filter) {
  switch(filter) {
    case 'local': return tree.inspect==='checked' && tree.modified>0
    case 'included': return !tree.primary && tree.inBase===true
    case 'locked': return tree.locked
    case 'detached': return tree.detached
    case 'attention': return tree.prunable || tree.inspect==='unavailable'
    default: return true
  }
}

export function overlapMatches(row,filter) {
  if(filter==='products')return row.product
  if(filter==='all')return true
  if(row.product)return false
  if(filter==='multiple')return row.local>1
  if(filter==='local')return row.local>0
  if(filter==='committed')return !row.local
  return true
}

export function eventTitle(e) {
  switch(e.type){
    case 'report': return '任务报告'
    case 'review': return '审查记录'
    case 'mail': return e.actor ? e.actor+' 寄给 '+e.to : '给 '+e.to+' 的信'
    case 'start': return '任务开始'
    case 'exit': return '进程退出'
    case 'head': return '当前提交'
    case 'head-changed': return '分支提交变更'
    case 'inclusion': return e.included ? e.target+' 已包含此提交' : e.target+' 不再包含此提交'
    default: return '其他记录'
  }
}

export function eventText(e){
  switch(e.type){
    case 'mail': return e.title
    case 'exit': return e.task+' · 退出码 '+(e.code??'未知')
    case 'start': return e.task
    case 'head-changed': return e.before.slice(0,9)+' → '+e.commit.slice(0,9)
    case 'head': case 'inclusion': return e.branch+' · '+e.commit.slice(0,9)
    default: return e.verdict || e.kind || ''
  }
}
