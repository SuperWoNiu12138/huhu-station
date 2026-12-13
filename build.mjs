import {dataRoot} from './data-root.mjs'
// 静态导出与实时服务使用同一采集器、界面和数据口径。
import fs from 'node:fs'
import path from 'node:path'
import {data} from './collect.mjs'
import {readPlan,planView} from './planner.mjs'
import {renderArt} from './art.mjs'
const root=import.meta.dirname
const load=f=>fs.readFileSync(path.join(root,f),'utf8')
const standalone=data.projectId==='default'
const plan=standalone&&planView(readPlan(data.repo))
const html=standalone&&renderArt(load('live.html'),true)
 .replace('<link rel="stylesheet" href="style.css">',()=>`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>${load('style.css')}</style>`)
 .replace('<script src="app.js"></script>',()=>`<script type="application/json" id="data">${JSON.stringify(data).replaceAll('<','\\u003c')}</script><script type="application/json" id="plan">${JSON.stringify(plan).replaceAll('<','\\u003c')}</script><script>${load('app.js').replaceAll('</script','<\\/script')}</script>`)
const output=[[standalone?'snapshot.json':'snapshot-'+data.projectId+'.json',JSON.stringify(data,null,2)]]
if(standalone)output.push(['index.html',html])
for(const [file,body] of output){
 const dest=path.join(dataRoot,file)
 fs.writeFileSync(dest+'.tmp',body+'\n')
 fs.renameSync(dest+'.tmp',dest)
}
console.log('[OK]',data.branches.length,'branches',data.tasks.length,'tasks',new Date(data.generated).toLocaleString(),root)
for(const warning of data.warnings)console.log('[!]',warning)
