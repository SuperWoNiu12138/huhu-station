import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {config} from './projects.mjs'
import {projectAt} from './briefing-cli.mjs'
import {attachEvidence,branchMentions} from './branch-evidence.mjs'
import {flowCache,refreshFlow,queryFlow} from './flowus.mjs'
import {currentTask,missingReport} from './task-scope.mjs'
import {summary} from './workflow.mjs'

const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40)
const patch=()=>({name:'origin/fix/foo',sha:a,time:500,dev:false,master:false,integration:false})
const merged={devChain:new Set([c,b]),commits:[a,b,c],mergeLog:c+"\t1\tMerge remote-tracking branch 'origin/fix/foo-dev' into integ/demo"}
const row=(text,id='demo')=>({id,review:'已合并',status:'已完成',refs:branchMentions(text)})
test('任务表按完整分支匹配。匹配当前提交的优先，保留多条记录，审核不改变 Git 包含关系',()=>{
 const x=patch()
 attachEvidence([x],[row('fix/foobar · aaaaaaaa'),row('fix/foo · cccccccc'),row('refs/remotes/origin/fix/foo · aaaaaaaa','second')])
 assert.deepEqual(x.flow.map(r=>r.commit),['aaaaaaaa','cccccccc'])
 assert(!x.dev&&!x.devVersion&&!x.master)
})
test('分支已清理时按合并记录或同一条任务的提交溯源，保留原补丁状态',()=>{
 const x=patch(),y=patch(),z=patch()
 attachEvidence([x],[],merged)
 assert.deepEqual(x.devVersion,{name:'fix/foo-dev',sha:c,via:'合并记录'})
 attachEvidence([y],[row('fix/foo · aaaaaaaa，PR 分支 fix/renamed-dev，提交 bbbbbbbb')],{...merged,mergeLog:''})
 assert.equal(y.devVersion.sha,b)
 assert(!y.master&&!y.dev)
 attachEvidence([z,{name:'fix/foo-dev',time:600,sha:b,dev:true}],[],merged)
 assert.equal(z.devVersion.via,'分支提交')
})
test('提交未进主线、短编号冲突、更新后的补丁及歧义关联不能消除提醒',()=>{
 const pair=row('fix/foo · aaaaaaaa\nfix/foo-dev · bbbbbbb')
 for(const [x,info,rows,extra=[]] of [
  [patch(),{...merged,devChain:new Set([c])},[pair]],
  [patch(),{...merged,commits:[a,b,c,'bbbbbbb'+a.slice(7)]},[pair]],
  [{...patch(),sha:c},merged,[pair]],
  [{...patch(),time:2000},merged,[]],
  [patch(),merged,[pair],[{name:'fix/foo-dev',time:700,sha:c,dev:false}]],
  [patch(),merged,[row('fix/foo · aaaaaaaa，PR 分支 fix/renamed-dev，提交 bbbbbbbb')]],
  [patch(),merged,[pair,row('fix/foo aaaaaaaa · fix/bar-dev bbbbbbb')]]
 ]){
  attachEvidence([x,...extra],rows,info)
  assert(!x.devVersion)
 }
})
test('任务在 24 小时边界、缺本轮报告、结束标记来自上一轮时保持可见',()=>{
 const at=86401000,t={id:'1',status:'error',done:999,start:500,sources:[{file:'report.md',mtime:800}]}
 assert(!currentTask(t,at))
 assert(currentTask({...t,done:1000},at))
 assert(currentTask({...t,status:'open',prior:true},at))
 assert(missingReport({...t,start:900}))
 for(const file of ['gemini.md','claude.md','codex.md','review.md','summary.md','job-report.md']){
  assert(!missingReport({...t,sources:[{file,mtime:600}]}))
 }
 assert(missingReport({...t,sources:[{file:'brief.md',mtime:800},{file:'last.txt',mtime:900}]}))
 assert(missingReport({...t,hasReport:false}))
 const data={generated:at,main:[],integrations:[],branches:[],messages:[],tasks:[t,{...t,id:'2',hasReport:false}]}
 const s=summary(data)
 assert.deepEqual(s.errors,['2'])
 assert.deepEqual(s.missingReports,['2'])
 assert.equal(s.archivedTasks,1)
 assert.equal(data.tasks.length,2)
})
const uuid='00000000-1111-1111-1111-111111111111'
const record=i=>({id:uuid.slice(0,-1)+i,properties:{
 '分支和提交':{type:'rich_text',rich_text:[{plain_text:'fix/'},{plain_text:'foo · aaaaaaa'}]},
 '状态':{type:'select',select:{name:'待合并'}},'审核':{type:'select',select:{name:'已通过'}},
 '备注':{type:'rich_text',rich_text:[{plain_text:'PRIVATE_NOTES'}]}}})
const page=(i,next)=>Response.json({results:[record(i)],has_more:!!next,next_cursor:next})
test('FlowUs 仅调用指定表的查询端点，完整翻页，失败保留上次成功结果且不泄露凭据',async t=>{
 const folder=path.join(process.env.HUHU_TEST_DIR??path.resolve('local/tests'),'ai-board','flow-cache-test')
 fs.mkdirSync(path.dirname(folder),{recursive:true})
 fs.mkdirSync(folder)
 const tokenFile=path.join(folder,'auth.txt'),out=path.join(folder,'flowus-demo.json')
 const cfg={id:'demo',repo:'example',flowus:{databaseId:uuid,tokenFile}}
 t.after(()=>{for(const file of [tokenFile,out])if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(folder)})
 fs.writeFileSync(tokenFile,'PRIVATE_TOKEN')
 let n=0
 const request=async(url,opts)=>{
  assert.equal(url,'https://api.flowus.cn/v2/databases/'+uuid+'/query')
  assert.equal(opts.headers.authorization,'Bearer PRIVATE_TOKEN')
  assert.equal(opts.redirect,'error')
  assert.equal(opts.method,'POST')
  assert.equal(JSON.parse(opts.body).start_cursor,n?'next':undefined)
  n++
  return page(n,n===1?'next':null)
 }
 const opts={folder,request}
 const [r1,r2]=await Promise.all([refreshFlow(cfg,opts),refreshFlow(cfg,opts)])
 assert.equal(r1.count,2)
 assert.equal(r2.fetched,r1.fetched)
 await refreshFlow(cfg,opts)
 assert.equal(n,2)
 const fail=await refreshFlow(cfg,{folder,manual:true,request:async(_,options)=>JSON.parse(options.body).start_cursor?new Response('PRIVATE_ERROR',{status:403}):page(3,'next')})
 assert.match(fail.problem,/权限/)
 assert.equal(fail.fetched,r1.fetched)
 const result=flowCache(cfg,folder)
 assert.deepEqual(result.rows.map(r=>r.id),[record(1).id,record(2).id])
 assert.deepEqual(result.rows[0].refs,[{name:'fix/foo',commit:'aaaaaaa'}])
 assert(!fs.readFileSync(out,'utf8').includes('PRIVATE_'))
 assert.equal(flowCache({...cfg,repo:'other'},folder).rows.length,0)
 assert.equal(flowCache({id:'other'},folder),null)
 await assert.rejects(queryFlow(uuid,'test',async()=>page(1,'cycle')),/分页/)
})
test('简报按 Git 实际仓库选项目，未匹配和重复登记均拒绝回退，SessionStart 不输出无关内容',()=>{
 const {repo}=config('default'),entries=[{repo,id:'demo'}]
 assert.equal(projectAt(path.join(repo,'.git'),entries),'demo')
 assert.equal(projectAt(repo,[...entries,...entries]),null)
 assert.equal(projectAt(import.meta.dirname,entries),null)
 const hook=(input)=>execFileSync(process.execPath,['--no-warnings','station.mjs','briefing','--partner','Codex','--session-start'],{
  cwd:import.meta.dirname,encoding:'utf8',windowsHide:true,input:JSON.stringify(input)})
 assert.equal(hook({}),'')
 assert.equal(hook({cwd:import.meta.dirname}),'')
 const result=JSON.parse(hook({cwd:repo})).hookSpecificOutput
 assert.equal(result.hookEventName,'SessionStart')
 assert(result.additionalContext.includes('本人未读'))
 assert(!result.additionalContext.includes(repo))
})
