import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {generateKeyPairSync,sign} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {updates,hash} from './update.mjs'
function fixture(t){
 const root=path.resolve(process.env.HUHU_TEST_DIR||'local/tests','updates')
 fs.mkdirSync(path.dirname(root),{recursive:true})
 fs.mkdirSync(root)
 t.after(()=>fs.rmSync(root,{recursive:true}))
 const keys=generateKeyPairSync('ed25519')
 fs.writeFileSync(path.join(root,'release.pub'),keys.publicKey.export({format:'pem',type:'spki'}))
 fs.writeFileSync(path.join(root,'update-state.json'),JSON.stringify({current:'0.1.0',enabled:false}))
 fs.mkdirSync(path.join(root,'versions','0.1.0'),{recursive:true})
 for(const f of ['settings.json','history.sqlite','delivery.sqlite','plan.sqlite','给Claude.md'])fs.writeFileSync(path.join(root,f),'original')
 const options={calls:[],version:'0.2.0'}
 let data
 const request=async url=>{
  options.calls.push(url)
  if(!url.endsWith('huhu-latest.json'))return options.badBytes?Buffer.from('invalid'):data
  const files=['desktop.mjs','agent.mjs','app.js','mcp.mjs','style.css','live.html','server.mjs','station.mjs','data-root.mjs','package.json','portable.json']
  if(options.illegal)files.push(options.illegal)
  data=gzipSync(JSON.stringify(files.map(f=>[f,Buffer.from(JSON.stringify({version:options.version})).toString('base64')])))
  const payload=JSON.stringify({version:options.version,product:'SuperWoNiu12138/huhu-station',format:1,sha256:hash(data),size:data.length})
  const signature=sign(null,Buffer.from(payload),keys.privateKey).toString('base64')
  return Buffer.from(JSON.stringify({payload:options.badSignature?payload+' ':payload,signature}))
 }
 const probe=()=>{if(options.probeError)throw Error('预检失败')}
 const service=updates(root,request,probe)
 return {root,service,options}
}
test('默认离线、自动检查节流、验签安装、保留用户资料、拒绝降级、手动回退',async t=>{
 const {root,service,options}=fixture(t)
 await service.run('auto')
 assert.equal(options.calls.length,0)
 assert.equal((await service.run('check')).available,'0.2.0')
 assert.equal(path.basename(service.active()),'0.1.0')
 await service.run('on')
 await service.run('auto')
 assert.equal(options.calls.length,3)
 assert.equal(path.basename(service.active()),'0.2.0')
 await service.run('auto')
 assert.equal(options.calls.length,3)
 options.version='0.1.5'
 await service.run('install')
 assert.equal(path.basename(service.active()),'0.2.0')
 const result=await service.run('rollback')
 assert.equal(result.current,'0.1.0')
 assert.equal(result.enabled,false)
 for(const f of ['settings.json','history.sqlite','delivery.sqlite','plan.sqlite','给Claude.md'])assert.equal(fs.readFileSync(path.join(root,f),'utf8'),'original')
})
test('签名篡改、包损坏、越界文件、版本异常、预检失败均保留旧版',async t=>{
 const {root,service,options}=fixture(t)
 for(const [k,value] of [['badSignature',true],['badBytes',true],['illegal','../settings.json'],['illegal','settings.json'],['illegal','art/../app.js'],['probeError',true],['version','../0.2.0']]){
  options[k]=value
  await assert.rejects(service.run('install'))
  assert.equal(path.basename(service.active()),'0.1.0')
  assert.deepEqual(fs.readdirSync(path.join(root,'versions')),['0.1.0'])
  delete options[k]
 }
})
test('自动更新离线时保留已安装版本和上次检查状态',async t=>{
 const {root}=fixture(t)
 const offline=updates(root,async()=>{throw Error('离线')})
 await offline.run('on')
 await assert.rejects(offline.run('auto'))
 assert.equal((await offline.run('status')).current,'0.1.0')
 assert((await offline.run('status')).checked)
})
