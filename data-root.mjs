import fs from 'node:fs'
import path from 'node:path'

// 源码版保留同目录布局。便携包把程序放在 versions/<版本>，用户数据固定在包根目录。
const dir=import.meta.dirname
export const portable=path.basename(path.dirname(dir))==='versions'&&fs.existsSync(path.join(dir,'portable.json'))
export const dataRoot=portable?path.resolve(dir,'../..'):dir
