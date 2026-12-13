import fs from 'node:fs'
import {createHash} from 'node:crypto'

// 冷启动时 Windows 逐文件读取 SDK 较慢。缓存只含第三方依赖，应用代码总是直接加载。
const hash=createHash('sha256').update(fs.readFileSync(new URL('./package-lock.json',import.meta.url))).digest('hex').slice(0,16)
export const bundle=new URL('./node_modules/.cache/huhu-mcp-'+hash+'.mjs',import.meta.url)
export const sources="export {McpServer} from '@modelcontextprotocol/server';export {serveStdio} from '@modelcontextprotocol/server/stdio';export {z} from 'zod'"
export async function dependencies(){
 if(fs.existsSync(new URL('./mcp-vendor.mjs',import.meta.url)))return import('./mcp-vendor.mjs')
 if(fs.existsSync(bundle))return import(bundle.href)
 const [{McpServer},{serveStdio},{z}]=await Promise.all([
  import('@modelcontextprotocol/server'),import('@modelcontextprotocol/server/stdio'),import('zod')
 ])
 return {McpServer,serveStdio,z}
}
