// 明确列出进入两个压缩包的文件。禁止对工作目录整体打包。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {createPublicKey,createPrivateKey,sign} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {build} from 'esbuild'
import {bundle} from './mcp-deps.mjs'
import {hash,version,unpack,authenticate} from './update.mjs'
import {notices} from './notices.mjs'
const runtime=[
 "agent.mjs",
 "verified.mjs",
 "art.mjs",
 "branch-evidence.mjs",
 "briefing-cli.mjs",
 "briefing.mjs",
 "build.mjs",
 "codex-watch.mjs",
 "collect.mjs",
 "core.mjs",
 "correspondence.mjs",
 "data-root.mjs",
 "delivery.mjs",
 "desktop.mjs",
 "duties.mjs",
 "duty-access.mjs",
 "flowus.mjs",
 "graph.mjs",
 "history.mjs",
 "identity.mjs",
 "mailbox.mjs",
 "markers.mjs",
 "mcp-deps.mjs",
 "mcp-status.mjs",
 "mcp-tools.mjs",
 "mcp.mjs",
 "partners.mjs",
 "plan-input.mjs",
 "planner.mjs",
 "postman.mjs",
 "presence.mjs",
 "presentation.mjs",
 "projects.mjs",
 "queries.mjs",
 "scan.mjs",
 "server.mjs",
 "setup.mjs",
 "station.mjs",
 "task-scope.mjs",
 "watch-store.mjs",
 "workflow.mjs",
 "workspaces.mjs",
 "live.html",
 "logo.png",
 "style.css",
 "package-lock.json",
 "package.json",
 "skills/huhu-mail/SKILL.md",
 "art/claude-human.png",
 "art/claude.png",
 "art/codex-human.png",
 "art/codex-worker-human.png",
 "art/codex.png",
 "art/gemini-human.png",
 "art/gemini.png",
 "art/huhu-team-human-lineup.png",
 "art/huhu-team-lineup.png"
]
const source=[
 ".gitattributes",
 "notices.mjs",
 "board-evidence.test.mjs",
 "check.mjs",
 "codex-watch.test.mjs",
 "correspondence.test.mjs",
 "delivery.test.mjs",
 "mcp-build.mjs",
 "mcp.test.mjs",
 "service.test.mjs",
 "station.test.mjs",
 "web-build.mjs",
 "client.ts",
 "project-api.ts",
 "template.d.ts",
 "use-correspondence.ts",
 "use-duties.ts",
 "use-partners.ts",
 "use-plan.ts",
 "use-presence.ts",
 "use-projects.ts",
 "use-trail.ts",
 "use-workspace.ts",
 "view.html",
 "duty-detail.html",
 "duties.html",
 "duty-permissions.html",
 "edit-duties.html",
 "plan-form.html",
 "plan.html",
 "presence.html",
 "projects.html",
 "write-letter.html",
 "tsconfig.json",
 "desktop/build.mjs",
 "desktop/build.rs",
 "desktop/Cargo.toml",
 "desktop/Cargo.lock",
 "desktop/tauri.conf.json",
 "desktop/icons/icon.ico",
 "desktop/src/main.rs",
 "desktop/ui/fox.png",
 "desktop/ui/index.html",
 "desktop/ui/start.css",
 "MCP接入.md",
 "AI接入指南.md",
 "LICENSE",
 "ASSETS.md",
 "README.md",
 ".gitignore",
 "update.mjs",
 "updater.test.mjs",
 "setup.test.mjs",
 "package-release.mjs",
 "boot.mjs"
]

const keyFile=process.env.HUHU_SIGNING_KEY
const root=import.meta.dirname
if(!keyFile||!path.isAbsolute(keyFile)||!path.relative(root,fs.realpathSync(keyFile)).startsWith('..'+path.sep))throw Error('请将 HUHU_SIGNING_KEY 指向源码目录外的本机签名私钥。')
const secret=createPrivateKey(fs.readFileSync(keyFile))
if(secret.asymmetricKeyType!=='ed25519')throw Error('需要 Ed25519 签名密钥')
const pub=createPublicKey(secret).export({type:'spki',format:'pem'})
const release=version(JSON.parse(fs.readFileSync('package.json')).version)
const dist=path.join(root,'dist')
const scratch=path.join(process.env.HUHU_TEST_DIR||os.tmpdir(),'huhu-package')
fs.mkdirSync(path.dirname(scratch),{recursive:true})
fs.mkdirSync(scratch)
fs.mkdirSync(dist,{recursive:true})
function put(dir,n,bytes){
 const file=path.join(dir,n)
 fs.mkdirSync(path.dirname(file),{recursive:true})
 fs.writeFileSync(file,bytes,{flag:'wx'})
}
function take(file){
 if(!fs.lstatSync(file).isFile())throw Error('需要常规文件 '+file)
 const bytes=fs.readFileSync(file)
 // 检查宿主机路径、私钥、访问凭据和意外混入的用户目录。
 for(const marker of [root,root.replaceAll('\\','/'),os.homedir(),os.homedir().replaceAll('\\','/'),'-----BEGIN '+'PRIVATE KEY-----']){
  if(marker.length>3&&(bytes.includes(marker)||bytes.includes(Buffer.from(marker,'utf16le'))))throw Error('含本机敏感内容 '+file)
 }
 return bytes
}
function zip(dir,label){
 const name='huhu-station-'+release+'-'+label+'.zip'
 const file=path.join(dist,name)
 execFileSync('tar',['-a','-cf',file,'--options','zip:hdrcharset=UTF-8','-C',dir,'.'],{windowsHide:true})
 return name
}
try{
 const repo=path.join(scratch,'source'),portable=path.join(scratch,'windows')
 put(portable,'art/huhu-team-lineup.png',take('art/huhu-team-lineup.png'))
 const files=new Map()
 const licenses=notices()
 put(portable,'THIRD-PARTY-NOTICES.txt',licenses)
 put(repo,'THIRD-PARTY-NOTICES.txt',licenses)
 for(const f of [...runtime,...source])put(repo,f,take(f))
 for(const f of [...runtime,'app.js'])files.set(f,take(f))
 files.set('portable.json',Buffer.from(JSON.stringify({version:release})))
 files.set('mcp-vendor.mjs',fs.readFileSync(bundle))
 const agent=await build({entryPoints:['agent.mjs'],bundle:true,platform:'node',mainFields:['module','main'],target:'node24',format:'esm',minify:true,
  banner:{js:'import {createRequire as huhuRequire} from "node:module";const require=huhuRequire(import.meta.url);'},
  external:['./data-root.mjs','./projects.mjs','./partners.mjs'],legalComments:'inline',write:false})
 files.set('agent.mjs',Buffer.from(agent.outputFiles[0].contents))
 const packed=gzipSync(JSON.stringify([...files].map(([n,b])=>[n,b.toString('base64')])),{level:9})
 const payload=JSON.stringify({format:1,product:'SuperWoNiu12138/huhu-station',version:release,sha256:hash(packed),size:packed.length})
 const envelope={payload,signature:sign(null,Buffer.from(payload),secret).toString('base64')}
 const verified=unpack(packed,authenticate(envelope,pub))
 for(const [name,data] of verified)put(path.join(portable,'versions',release),name,data)
 for(const file of ['LICENSE','ASSETS.md','README.md','AI接入指南.md','MCP接入.md','skills/huhu-mail/SKILL.md','HuhuStation.exe','boot.mjs','update.mjs'])put(portable,file,take(file))
 for(const name of ['agent','setup','desktop','server','build','mcp','station','codex-watch','postman','flowus']){
  put(portable,name+'.mjs',"import {launch} from './boot.mjs'\nawait launch('"+name+".mjs')\n")
 }
 put(portable,'release.pub',pub)
 put(portable,'update-state.json',JSON.stringify({current:release,previous:null,enabled:false,checked:0}))
 put(portable,'start-web.cmd','@echo off\r\ncd /d "%~dp0"\r\nnode --no-warnings server.mjs --open\r\nif errorlevel 1 pause\r\n')
 // 在不含 node_modules 的目录实测入口，避免本机依赖掩盖漏包。
 execFileSync(process.execPath,['--no-warnings','--input-type=module','-e',
  "await import('./versions/"+release+"/agent.mjs');await import('./versions/"+release+"/mcp.mjs');await import('./versions/"+release+"/server.mjs')"],
  {cwd:portable,windowsHide:true,timeout:30000})
 const archives=[zip(repo,'source'),zip(portable,'windows-x64')]
 fs.writeFileSync(path.join(dist,'huhu-latest.json'),JSON.stringify(envelope)+'\n')
 fs.writeFileSync(path.join(dist,'huhu-runtime.json.gz'),packed)
 const artifacts=[...archives,'huhu-latest.json','huhu-runtime.json.gz']
 fs.writeFileSync(path.join(dist,'SHA256SUMS'),artifacts.map(n=>hash(fs.readFileSync(path.join(dist,n)))+'  '+n).join('\n')+'\n')
 console.log('[OK]',artifacts.join(' '))
}finally{
 fs.rmSync(scratch,{recursive:true})
}
