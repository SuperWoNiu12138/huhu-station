import fs from 'node:fs'
import path from 'node:path'
import {compile} from '@vue/compiler-dom'
import {build} from 'esbuild'
const root=import.meta.dirname
const template=fs.readFileSync(path.join(root,'view.html'),'utf8')
 .replaceAll('<!-- presence -->',fs.readFileSync(path.join(root,'presence.html'),'utf8'))
 .replace('<!-- projects -->',()=>fs.readFileSync(path.join(root,'projects.html'),'utf8'))
 .replace('<!-- write-letter -->',()=>fs.readFileSync(path.join(root,'write-letter.html'),'utf8'))
 .replace('<!-- edit-duties -->',()=>fs.readFileSync(path.join(root,'edit-duties.html'),'utf8'))
 .replace('<!-- duties -->',()=>fs.readFileSync(path.join(root,'duties.html'),'utf8'))
 .replace('<!-- permissions -->',()=>fs.readFileSync(path.join(root,'duty-permissions.html'),'utf8'))
 .replace('<!-- change-detail -->',()=>fs.readFileSync(path.join(root,'duty-detail.html'),'utf8'))
 .replace('<!-- plan -->',()=>fs.readFileSync(path.join(root,'plan.html'),'utf8'))
 .replace('<!-- plan-form -->',()=>fs.readFileSync(path.join(root,'plan-form.html'),'utf8'))
const {code}=compile(template,{mode:'module',prefixIdentifiers:true,hoistStatic:true})
await build({
 absWorkingDir:root,entryPoints:['client.ts'],outfile:'app.js',bundle:true,format:'iife',minify:true,target:'es2022',
 define:{'process.env.NODE_ENV':'"production"',__VUE_OPTIONS_API__:'false',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},
 plugins:[{name:'board-template',setup(b){
  b.onResolve({filter:/^\.\/identity\.mjs$/},()=>({path:'owner',namespace:'identity'}))
  b.onLoad({filter:/.*/,namespace:'identity'},()=>({contents:"export const ownerName=document.querySelector('meta[name=station-owner]')?.content||'站长'"}))
  b.onResolve({filter:/^template:board$/},()=>({path:'board',namespace:'templates'}))
  b.onLoad({filter:/.*/,namespace:'templates'},()=>({contents:code,resolveDir:root}))
 }}]
})
