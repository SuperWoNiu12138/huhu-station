import fs from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {updates} from './update.mjs'

export async function launch(file){
 const service=updates()
 const window=file==='desktop.mjs'||file==='server.mjs'
 if(window)await service.run('auto').catch(()=>{})
 const target=()=>path.join(service.active(),file)
 const initial=target()
 if(window&&!fs.existsSync(path.join(import.meta.dirname,'settings.json'))){
  const {initialize}=await import(pathToFileURL(path.join(path.dirname(initial),'setup.mjs')))
  initialize({demo:true})
 }
 process.argv[1]=initial
 await import(pathToFileURL(initial))
}
