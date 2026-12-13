import { data, watchDirs } from './collect.mjs'
process.send({data,dirs:[...watchDirs]})
