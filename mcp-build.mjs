import {build} from 'esbuild'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {bundle,sources} from './mcp-deps.mjs'

const file=fileURLToPath(bundle)
const {outputFiles}=await build({
 stdin:{contents:sources,resolveDir:import.meta.dirname},
 bundle:true,platform:'node',target:'node24',format:'esm',minify:true,legalComments:'inline',write:false
})
fs.mkdirSync(new URL('.',bundle),{recursive:true})
const tmp=file+'.'+process.pid+'.tmp'
try{
 fs.writeFileSync(tmp,outputFiles[0].contents,{flag:'wx'})
 fs.renameSync(tmp,file)
}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
