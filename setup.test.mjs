import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {initialize} from './setup.mjs'
import {plan} from './agent.mjs'
import {matchReports,matchLetters} from './verified.mjs'
import {createHash} from 'node:crypto'
import {taskWorkMatcher} from './workspaces.mjs'

test('任务目录完整匹配，保留已移除的同级工作树线索，避免相似名称误报',()=>{
 const root='D:/work/a.b+fox',trees=[{path:root},{path:'D:/work/a.b+fox-alt'}]
 const plain=taskWorkMatcher(root,trees),historical=taskWorkMatcher(root,trees,true)
 assert.equal(plain('D:/work/a.b+fox-cache/src'),null)
 assert.equal(plain('D:/work/a.b+fox-alt/intro'),'D:/work/a.b+fox-alt')
 assert.equal(historical('D:\\work\\a.b+fox-cache\\src'),'D:\\work\\a.b+fox-cache')
 assert.equal(historical('D:/work/a.b+foxtrot'),null)
 assert.equal(historical('D:/work/a.b+fox。'),root)
})

function isolate(t,label){
 const root=path.resolve(process.env.HUHU_TEST_DIR||'local/tests','setup-'+label)
 fs.mkdirSync(path.dirname(root),{recursive:true})
 fs.mkdirSync(root)
 t.after(()=>fs.rmSync(root,{recursive:true}))
 return root
}
test('人工证据只关联已采集且摘要未变的报告，旧信按收件人和完整编号核对',t=>{
 const root=isolate(t,'verified'),file=path.join(root,'sample.md')
 fs.writeFileSync(file,'demo')
 const name='fix/a',branch={records:[]},heads=new Map([[name,branch]])
 const row={name,commit:'a'.repeat(40),verdict:'已核对'}
 const index={
  reports:[{...row,file:'sample.md',hash:createHash('sha256').update('demo').digest('hex')},{...row,file:'../other.md'}],
  letters:[{...row,to:'Codex',actor:'Claude',deliveryId:'one'}]
 }
 const warnings=[]
 const match=()=>matchReports(index,root,new Set([file]),heads,()=>({file}),warnings)
 assert.equal(match().size,1)
 fs.writeFileSync(file,'changed')
 assert.equal(match().size,0)
 assert.equal(warnings.length,1)
 const msg={to:'Codex',deliveryId:'one',source:{file:'example'}}
 for(const entry of [{...msg,to:'Gemini'},{...msg,from:'Gemini'},{...msg,deliveryId:'two'}])matchLetters(index,[entry],heads)
 matchLetters(index,[msg,msg],heads)
 assert.equal(branch.records.length,1)
 matchLetters(index,[msg],heads)
 assert.equal(branch.records.length,2)
})
test('示例首次启动用独立仓库、空伙伴和示例站长信箱，不覆盖配置',t=>{
 const root=isolate(t,'init')
 initialize({demo:true,owner:'小舟'},root)
 const cfg=JSON.parse(fs.readFileSync(path.join(root,'settings.json')))
 assert.equal(cfg.primary,'main')
 assert.equal(cfg.owner,'小舟')
 assert(fs.existsSync(path.join(cfg.repo,'.git')))
 assert(fs.readFileSync(path.join(cfg.mail,'给小舟.md'),'utf8').includes('未读'))
 assert(!fs.readFileSync(path.join(cfg.mail,'给Codex.md'),'utf8').includes('未读'))
 assert.throws(()=>initialize({demo:true},root),/已经初始化/)
 const newRoot=path.join(root,'another')
 fs.mkdirSync(newRoot)
 assert.throws(()=>initialize({repo:cfg.repo,owner:'Codex'},newRoot))
 initialize({repo:cfg.repo},newRoot)
 assert(!JSON.parse(fs.readFileSync(path.join(newRoot,'settings.json'))).example)
})
for(const [client,file] of Object.entries({codex:'.codex/config.toml',claude:'.claude.json',gemini:'.gemini/config/mcp_config.json'})){
 test(client+' 从空配置接入、调整权限、撤销及恢复空状态',t=>{
  const root=isolate(t,client)
  const prepare=opts=>plan({client,...opts},root,root)
  const first=prepare({})
  assert.equal(first.result.change,'add')
  assert(!fs.existsSync(path.join(root,file)))
  assert.throws(()=>first.apply('wrong'))
  first.apply(first.result.revision)
  assert.equal(prepare({}).result.change,'unchanged')
  const next=prepare({access:'receive'})
  assert.equal(next.result.current.access,'read')
  assert.equal(next.result.proposed.access,'receive')
  next.apply(next.result.revision)
  assert.equal(prepare({access:'receive'}).result.change,'unchanged')
  const last=prepare({undo:true})
  assert.equal(last.result.proposed.access,'read')
  last.apply(last.result.revision)
  assert.equal(prepare({}).result.change,'unchanged')
  const undo=prepare({undo:true})
  undo.apply(undo.result.revision)
  assert(!fs.existsSync(path.join(root,file)))
 })
 test(client+' 保留其他客户端字段，检测并发修改，不把无关凭据写入记录或输出',t=>{
  const root=isolate(t,client+'-keep'),dest=path.join(root,file)
  fs.mkdirSync(path.dirname(dest),{recursive:true})
  const prepare=opts=>plan({client,...opts},root,root)
  const src=client==='codex'?'# 保留注释\r\nname = "private-sample"\r\n[mcp_servers.other]\r\ncommand = "other"\r\n':'{\r\n  "name": "private-sample",\r\n  "mcpServers": {"other":{"command":"other"}}\r\n}'
  fs.writeFileSync(dest,src)
  const first=prepare({})
  assert(!JSON.stringify(first.result).includes('private-sample'))
  fs.writeFileSync(dest,src.replace('private-sample','private-sample2'))
  assert.throws(()=>first.apply(first.result.revision))
  const second=prepare({})
  second.apply(second.result.revision)
  assert(!fs.readFileSync(path.join(root,'local/connections',client+'.json'),'utf8').includes('private-sample'))
  const body=fs.readFileSync(dest,'utf8')
  fs.writeFileSync(dest,body.replace('private-sample2','private-sample3'))
  const undo=prepare({undo:true})
  undo.apply(undo.result.revision)
  const current=fs.readFileSync(dest,'utf8')
  assert(current.includes('private-sample3')&&current.includes('other')&&!current.includes('huhu-station'))
  fs.writeFileSync(dest,body.replace('mcp.mjs','wrong.mjs'))
  assert.equal(prepare({}).result.change,'conflict')
  fs.writeFileSync(dest,'invalid syntax!')
  assert.throws(()=>prepare({}))
 })
}
