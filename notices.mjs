import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'

// 记录本机安装的构建依赖和运行依赖。仅收录上游随包提供的许可与署名文件。
export function notices(){
 const list=[],texts=new Map()
 function register(name,license,dir){
  const ids=[]
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   if(!entry.isFile()||!/^(?:copying|licen[cs]e|notice|copyright)(?:[-_.].*)?$/i.test(entry.name))continue
   const file=path.join(dir,entry.name)
   if(fs.statSync(file).size>128000)continue
   const text=fs.readFileSync(file,'utf8').trim()
   if(!text||text.includes('\0')||text.includes('\uFFFD'))continue
   if(!texts.has(text))texts.set(text,texts.size+1)
   ids.push(texts.get(text))
  }
  list.push([name,license||'see upstream package',ids.map(n=>'['+n+']').join(' ')].join('  '))
 }
 const lock=JSON.parse(fs.readFileSync('package-lock.json'))
 for(const [dir,row] of Object.entries(lock.packages)){
  if(!dir||!fs.existsSync(dir))continue
  const name=dir.split('node_modules/').at(-1)
  register('npm '+name+' '+row.version,row.license,dir)
 }
 const packages=JSON.parse(execFileSync('cargo',['metadata','--manifest-path','desktop/Cargo.toml','--format-version=1','--filter-platform','x86_64-pc-windows-msvc','--locked','--offline'],{maxBuffer:30000000,windowsHide:true})).packages
 for(const row of packages)if(row.source)register('cargo '+row.name+' '+row.version,row.license,path.dirname(row.manifest_path))
 return ['Third-party notices, including build dependencies','',...list.sort(),'',...[...texts].map(([text,id])=>'['+id+']\n'+text+'\n')].join('\n').replace(/\r\n/g,'\n').replace(/[ \t]+$/gm,'').trimEnd()+'\n'
}
