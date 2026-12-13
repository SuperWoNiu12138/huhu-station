import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
const cwd=import.meta.dirname
execFileSync('cargo',['build','--release','--locked'],{cwd,stdio:'inherit',windowsHide:true})
const artifact=path.resolve(cwd,process.env.CARGO_TARGET_DIR||'target','release','huhu-station.exe')
const destination=path.resolve(cwd,'..','HuhuStation.exe')
const staged=destination+'.new'
fs.copyFileSync(artifact,staged,fs.constants.COPYFILE_EXCL)
try{
 fs.renameSync(staged,destination)
}catch(error){
 fs.unlinkSync(staged)
 throw Error('无法替换桌面程序，请关闭已运行的狐狐驿站后重试。',{cause:error})
}
console.log('[OK]',destination)
