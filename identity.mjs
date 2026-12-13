import {dataRoot} from './data-root.mjs'
import fs from 'node:fs'
export function validateOwner(name){
 if(typeof name!=='string'||!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$/u.test(name)||/^(Claude|Codex|Gemini|小赤狐|new|con|aux|prn|nul|com\d|lpt\d)$/i.test(name)||name in Object.prototype)throw Error('请提供与伙伴不同的站长名称。')
 return name
}
const file=dataRoot+'/settings.json'
export const ownerName=validateOwner(fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')).owner??'站长':'站长')
