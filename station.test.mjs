import {test} from 'node:test'
import assert from 'node:assert/strict'
import {start} from './server.mjs'
import {openHistory} from './history.mjs'
import {capture} from './graph.mjs'
import {observedEvents} from './workflow.mjs'
import {readFields, decisionLog} from './markers.mjs'
import {parseHeader} from './core.mjs'
import {summary, taskTrail, branchTrail} from './workflow.mjs'
import {parseWorktrees, scanWorkspaces} from './workspaces.mjs'
import {openPlan, schedule} from './planner.mjs'
import {config, selectedProject} from './projects.mjs'

const sha = 'a'.repeat(40), previous = 'b'.repeat(40)
const src = {file: 'report.md', url: 'file:///F:/jobs/a/report.md', mtime: 150}
const report = {source: src, commit: previous, review: true, actor: '桌面端 Codex', verdict: '需补测', tests: '旧版结果'}
const branch = {name: 'fix/a', time: 200, sha, tracking: {owner: '后台 Codex'}, records: [report], work: 'F:/repo-A'}
const task = {id: 'jobs/a', sources: [src], start: 100, done: 180, status: 'normal', code: '0', work: 'f:\\repo-a\\'}
const mail = {when: '2026-12-12 18:00', title: '审查', to: 'Claude', from: 'Codex', unread: true,
  related: ['fix/a'], ...readFields(['待作者定：[a] 要继续吗？'])}
const data = {repo: 'demo', projectId: 'demo', generated: 250, primary: 'main', main: [], integrations: [],
  branches: [branch], tasks: [task], messages: [mail], warnings: [], workspace: {scope: {}, conflicts: [], worktrees: []}}

test('重叠先展示多处本地修改，构建路径只在默认项目折叠',async()=>{
 const {overlaps,overlapMatches,treeLabel,treeMatches}=await import('./presentation.mjs')
 const pair=(a,b)=>[{name:'left',local:a,committed:!a},{name:'right',local:b,committed:!b}]
 const workspace={conflicts:[
  {file:'app/backend.js',touched:pair(true,true)},
  {file:'src/panel.ts',touched:pair(false,true)},
  {file:'src/helper.ts',touched:pair(false,false)},
  {file:'src/main.ts',touched:pair(true,true)}]}
 const rows=overlaps({projectId:'default',workspace})
 assert.deepEqual(rows.map(r=>r.file),['src/main.ts','src/panel.ts','src/helper.ts','app/backend.js'])
 assert.deepEqual(rows.filter(r=>overlapMatches(r,'multiple')).map(r=>r.file),['src/main.ts'])
 assert.equal(rows.filter(r=>overlapMatches(r,'local')).length,2)
 assert.equal(rows.filter(r=>overlapMatches(r,'committed')).length,1)
 assert.equal(rows.filter(r=>overlapMatches(r,'products')).length,1)
 assert.equal(rows.filter(r=>overlapMatches(r,'all')).length,4)
 assert.equal(overlaps({projectId:'another',workspace}).filter(r=>r.product).length,0)
 assert.equal(workspace.conflicts[1].touched[0].name,'left')
 assert.deepEqual(overlaps({}),[])
 assert.equal(treeLabel({inspect:'unchecked',modified:null}),'未检查')
 assert.equal(treeLabel({inspect:'checked',modified:0}),'无本地改动')
 assert.equal(treeMatches({locked:true,inspect:'checked',modified:1},'local'),true)
 assert.equal(treeMatches({primary:true,inBase:true},'included'),false)
 assert.equal(treeMatches({inspect:'unavailable'},'attention'),true)
})

test('完整检查由本机明确触发，并发只扫描一次，保留实时版和历史',async()=>{
 let calls=0,release
 const block=new Promise(resolve=>{release=resolve})
 const initial={...data,workspace:{...data.workspace,scope:{full:false}}}
 const full={...initial,generated:initial.generated+100,workspace:{...data.workspace,scope:{full:true}}}
 const app=await start({port:0,idle:0,dbFile:':memory:',project:'demo',scan:async(project,inspect)=>{
  assert.equal(project,'demo')
  if(!inspect)return {data:initial,dirs:[]}
  calls++
  if(calls===1){await block;return {data:full,dirs:[]}}
  if(calls===2)throw Error('offline')
  return {data:{...full,repo:'unrelated'},dirs:[]}
 }})
 try{
  const url=app.url+'inspect',post={method:'POST',headers:{origin:new URL(url).origin,'X-Fox-Post':'1'}}
  assert.equal((await fetch(url)).status,404)
  assert.equal((await fetch(url,{method:'POST'})).status,403)
  assert.equal((await fetch(url,{...post,headers:{...post.headers,origin:'http://other.example'}})).status,403)
  assert.equal((await fetch(url+'?repo=other',post)).status,404)
  assert.equal(calls,0)
  const a=fetch(url,post),b=fetch(url,post)
  for(let n=0;n<100&&calls===0;n++)await new Promise(r=>setTimeout(r,10))
  await fetch(app.url+'state')
  await new Promise(r=>setTimeout(r,100))
  release()
  for(const response of await Promise.all([a,b]))assert.deepEqual(await response.json(),full)
  assert.equal(calls,1)
  assert.equal((await fetch(url,post)).status,500)
  assert.equal((await fetch(url,post)).status,409)
  const latest=await (await fetch(app.url+'state')).json()
  assert.deepEqual(latest.data,initial)
  assert.equal(latest.history.length,1)
 }finally{release();app.stop()}
})

test('分支和任务互查，保留提交范围、登记人与实际执行人', () => {
  const parsed = parseHeader(['对象：fix/a@'+sha,'结论：已完成','类型：任务','测试：通过','执行人：后台 Codex'].join('\n'))
  assert.equal(parsed.actor, '后台 Codex')
  const trace = branchTrail(data, 'fix/a')
  assert.equal(trace.tracking.owner, '后台 Codex')
  assert.equal(trace.tasks[0].id, task.id)
  assert.deepEqual(trace.events.map(e => e.type), ['start', 'review', 'exit', 'head', 'mail'])
  assert.equal(trace.events[1].actor, '桌面端 Codex')
  assert.equal(trace.events[1].current, false)
  assert.equal(trace.reviews.current, 0)
  assert.deepEqual(summary(data).testsOnOtherCommitsOnly, ['fix/a'])
  assert.equal(taskTrail(data, task.id).branches[0].sha, sha)
  assert.equal(branchTrail(data, 'fix'), null)
  assert.equal(taskTrail(data, 'jobs'), null)
})

test('同路径、上一轮报告、旧的结束标记和整本信箱的修改时间都不能补成证据', () => {
  const restarted = {...task, start: 190, prior: true, status: 'open'}
  const old = {...report, actor: undefined, historical: true, commit: sha}
  const d = {...data, tasks: [restarted], branches: [{...branch, records: [old, report]}]}
  const trail = branchTrail(d, branch.name)
  assert.deepEqual(trail.tasks, [])
  assert.deepEqual(trail.workHints, [task.id])
  assert.equal(trail.events.at(-1).at, null)
  assert.equal(trail.events.at(-1).actor, null)
  assert.deepEqual(taskTrail(d, task.id).events.map(e => e.type), ['start'])
  assert.deepEqual(summary(d).reviewsOnOtherCommitsOnly, [])
  const ambiguous = {...data, tasks: [task, {...task, id: 'jobs/b'}]}
  assert.equal(summary(ambiguous).linkedTasks, 0)
})

test('明确的任务号可以单独串起来，引用与代码示例不产生决定', () => {
  const fields = readFields(['~~~md','待作者定：示例','任务：jobs/old','~~~','> 待作者定：旧问题','任务：jobs/a','待作者定：甲'])
  assert.deepEqual(fields.decisions, ['甲'])
  assert.deepEqual(fields.taskIds, ['jobs/a'])
  assert.equal(fields.markers[0].line, 8)
  const d = {...data, branches: [], messages: [{...mail, ...fields}]}
  assert.equal(taskTrail(d, task.id).events.at(-1).type, 'mail')
  assert.equal(decisionLog({...d, messages: [{...mail, markers: undefined, decisions: ['旧信']}]}).counts.pending, 1)
})

test('已读不销项，同分钟、重复编号、缺少签名和模糊时间保留待核对', () => {
  const close = {...mail, when: '2026-12-12 18:01', ...readFields(['已决定：[a] 继续'])}
  const count = (...messages) => decisionLog({messages}).counts
  assert.equal(count({...mail, unread: false}).pending, 1)
  assert.equal(count(close, mail).decided, 1)
  assert.equal(count(mail, close, mail).ambiguous, 1)
  assert.equal(count(mail, {...close, from: undefined}).ambiguous, 1)
  assert.equal(count(mail, {...close, when: mail.when}).ambiguous, 1)
  assert.equal(count(mail, {...close, when: '2026-12-12 晚'}).ambiguous, 1)
  assert.equal(count(close).ambiguous, 1)
  assert.equal(count(mail, {...close, ...readFields(['已撤回：[a] 重开'])}).withdrawn, 1)
})

test('完整检查限制并发，乱序完成也保留树顺序、重叠来源和逐树失败原因', async () => {
  const trees = Array.from({length: 11}, (_,i) => ({path: 'F:/tree ' + i, branch: 'test/' + i, sha}))
  let active = 0, max = 0
  const seen = []
  const opts = {trees, branches: [], base: {name: 'main',sha}, full: true, status: async (path, ...args) => {
    assert(args.includes('--no-ahead-behind') && args.includes('--untracked-files=all'))
    const i = trees.findIndex(t => t.path === path)
    seen.push(i)
    max = Math.max(max, ++active)
    await new Promise(resolve => setTimeout(resolve, i ? 1 : 18))
    active--
    if (i === 4) throw Object.assign(Error('timed out'), {killed:true})
    if (i === 5) throw Error('not found')
    return '# branch.oid ' + (i === 6 ? previous : sha) + '\0# branch.head ' + trees[i].branch +
      '\0? public.ts\0? secret-' + i + '.ts\0'
  }}
  const progress = []
  const results = await scanWorkspaces({...opts,onProgress:p=>progress.push(p)})
  assert.deepEqual(progress,Array.from({length:12},(_,done)=>({done,total:11})))
  assert.equal(max,4)
  assert.deepEqual(seen,trees.map((_,i)=>i))
  assert.deepEqual(results.worktrees.map(t=>t.path), trees.map(t=>t.path))
  assert.deepEqual(results.worktrees.slice(4,7).map(t=>t.reason), ['timeout','failed','changed'])
  assert.deepEqual(results.scope.unavailable, trees.slice(4,7).map(t=>t.path))
  assert.deepEqual(results.conflicts[0].touched.map(t=>t.name), trees.filter((_,i)=>i<4||i>6).map(t=>t.branch))
  assert(!JSON.stringify(results).includes('secret-'))
  seen.length=0
  await scanWorkspaces({...opts,full:false})
  assert.equal(seen.length,0)
})

test('带空格工作树、锁定、失联、游离、重复路径和未提交交叉修改', async () => {
  const trees = parseWorktrees(['worktree F:/my repo','HEAD '+sha,'branch refs/heads/main','',
    'worktree F:/repo-A','HEAD '+sha,'branch refs/heads/fix/a','',
    'worktree F:/repo-B','HEAD '+sha,'detached','locked manual','',
    'worktree F:/repo-C','HEAD '+sha,'detached','prunable missing','',''].join('\0'))
  assert.equal(trees.length, 4)
  assert.equal(trees[1].branch, branch.name)
  assert(trees[2].detached && trees[2].locked)
  const opts = {repo: 'F:/my repo', trees, branches: [branch, {...branch, name: 'fix/b', work: 'F:/b', sha: previous}],
    base: {name: 'main', sha}, git: (repo, cmd, ...args) => {
      if (cmd === 'diff') return 'a.ts\0' + (args.includes(sha+'...'+previous) ? 'b.ts\0' : 'c.ts\0')
      const name = trees.find(t => t.path === repo).branch || '(detached)'
      const head = '# branch.oid '+sha+'\0# branch.head '+name+'\0'
      return head + (repo === branch.work ? '1 .M N... 100644 100644 100644 a b A.ts\0? b.ts\0? personal.txt\0' : '')
    }}
  const fast = await scanWorkspaces({...opts, full: false})
  assert.equal(fast.worktrees[1].inspect, 'unchecked')
  assert.equal(fast.worktrees[1].modified, null)
  assert.equal(fast.conflicts.length, 1)
  const full = await scanWorkspaces({...opts, full: true})
  assert.deepEqual(full.worktrees.map(t => t.state), ['primary','modified','locked','prunable'])
  assert.equal(full.worktrees[1].modified, 3)
  assert.equal(full.conflicts.length, 2)
  assert.equal(full.conflicts[0].touched.length, 2)
  assert.equal(full.conflicts[0].touched[0].local, true)
  assert(!JSON.stringify(full).includes('personal.txt'))
  const unavailable = await scanWorkspaces({...opts, full: true, git() {throw Error('unavailable')}})
  assert.equal(unavailable.worktrees[1].state, 'unavailable')
  assert.equal(unavailable.scope.skipped.length, 2)
})

test('本机排期检查批准、前置完成和时间，操作留痕，不同项目隔离', () => {
  const db = openPlan(':memory:')
  try {
    const apply = (op, id, args = {}, now = 100) => db.apply(data, {op, id, ...args}, now)
    apply('adopt','a')
    apply('assign','design',{owner:'Gemini', text:'样稿'})
    apply('assign','verify',{owner:'Codex', text:'验收', after:['design'], needs:'a', at:200})
    assert.equal(schedule(db.get('demo'),100)[1].blockers.length,3)
    assert.throws(() => apply('begin','verify'))
    assert.throws(() => apply('assign','bad',{owner:'A',text:'B',after:['missing']}))
    apply('approve','a',{text:'确认'})
    assert.throws(() => apply('decline','a',{text:'重复'}))
    apply('begin','design')
    apply('finish','design',{text:'完成'})
    assert.throws(() => apply('begin','verify'))
    apply('reassign','verify',{owner:'桌面端 Codex'})
    apply('begin','verify',{},200)
    apply('finish','verify',{text:'已看过'},250)
    assert.equal(db.get('demo').tasks[1].state,'done')
    assert.equal(db.get('demo').history.length,9)
    assert.equal(db.get('other').tasks.length,0)
    assert.throws(() => apply('cancel','verify',{text:'不允许'}))
    assert.throws(() => apply('adopt','missing'))
    apply('ask','q',{text:'是否运行？'})
    apply('decline','q',{text:'等一等'})
    apply('assign','later',{owner:'Claude',text:'运行',needs:'q'})
    assert.throws(() => apply('begin','later'))
    apply('cancel','later',{text:'暂缓'})
  } finally { db.close() }
})

test('服务端只读查询受原有访问限制保护，项目名和任务号不能作为文件路径', async () => {
  assert.throws(() => selectedProject(['--project','../x']))
  assert.throws(() => config('../settings'))
  assert.equal(selectedProject([]),'default')
  const app = await start({port:0, dbFile:':memory:', idle:0, project:'demo', planFile:':memory:',
    scan:async project => {assert.equal(project,'demo');return {data,dirs:[]}}})
  const get = async path => {
    const response = await fetch(app.url+path)
    assert.equal(response.status,200)
    return (await response.json()).result
  }
  try {
    assert.equal((await get('v2/branch?key=fix%2Fa')).tasks.length,1)
    assert.equal((await get('v2/task?key=jobs%2Fa')).branches[0].sha,sha)
    assert.equal((await get('v2/mail?key=Claude')).length,1)
    assert.equal((await get('v2/summary')).linkedTasks,1)
    assert.deepEqual(await get('v2/worktrees'),[])
    assert.deepEqual(await get('v2/conflicts'),[])
    assert.equal((await get('v3/decisions')).mail.counts.pending,1)
    assert.equal((await get('v3/projects'))[0].id,'default')
    assert.deepEqual(await get('v3/queue'),[])
    assert.deepEqual(await get('v3/history'),[])
    assert.equal((await fetch(app.url+'v2/branch?key=..%2Fsettings.json')).status,404)
    assert.equal((await fetch(app.url+'v2/branch?key=fix/a&key=other')).status,404)
    assert.equal((await fetch(app.url+'v3/queue',{headers:{origin:'https://example.org'}})).status,403)
    assert.equal((await fetch(app.url+'v3/approve',{method:'POST'})).status,403)
  } finally {app.stop()}
})

test('多个采集点只记录可比的分支头和包含关系变化，观察时刻不充当合并时刻', () => {
  const snap = (time, sha, included, integration='integ/a') => ({...data, integration, captured: time,
    branches: [{...branch, sha, integration: included}]})
  const trail = branchTrail(data, branch.name)
  const events = observedEvents(trail, [
    snap(1,previous,false), snap(2,sha,false), snap(3,sha,true), snap(4,sha,false,'integ/b')
  ])
  assert.deepEqual(events.map(e => e.type), ['head-changed','inclusion'])
  assert.equal(events[1].at, 3)
  assert.equal(events[1].clock, 'snapshot')
  const history = openHistory(':memory:')
  try {
    history.save(snap(3,sha,true))
    assert.equal(history.save(snap(4,sha,true)).changed,false)
  } finally {history.close()}
})
test('工作树备注只保存在本地，保护主检出，登记校验不能跨目录', () => {
  const db = openPlan(':memory:')
  try {
    const d = {...data,workspace:{worktrees:[{path:'a',primary:true},{path:'b',sha,branch:'feature/demo'}]}}
    const tag = {op:'keep-tree',id:'feature/demo',text:'等复核'}
    assert.equal(db.apply(d,tag).tags[0].sha,sha)
    assert.throws(() => db.apply(d,{...tag,id:'a'}))
    assert.throws(() => db.apply(d,{...tag,id:'../b'}))
    assert.equal(db.apply(d,{op:'unmark-tree',id:'b'}).tags.length,0)
    assert.equal(selectedProject(['--project=demo']),'demo')
    assert.throws(() => selectedProject(['--project','demo','--project','other']))
    let round = 0
    const stable = capture(cmd => cmd === 'worktree' ? 'trees' : String(Math.min(++round, 2)))
    assert.equal(stable.initial,'2')
    assert.throws(() => capture(() => String(round++)))
  } finally {db.close()}
})
