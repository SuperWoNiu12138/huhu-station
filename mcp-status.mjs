import fs from 'node:fs'
import {chooseSnapshot,lastStoredSnapshot} from './history.mjs'
import {summary} from './workflow.mjs'

// 只提供统计和采集时间，不把原始报告、绝对路径、其他收件人的标题带到工具结果。
export function recentSnapshot({project,historyFile,snapshot}){
 const {id,repo}=project
 let stored,exported
 try{stored=lastStoredSnapshot(historyFile,repo)}catch{/* 另一来源仍可用 */}
 try{exported=JSON.parse(fs.readFileSync(snapshot,'utf8'))}catch{/* 尚未导出或正在替换 */}
 const data=chooseSnapshot(id,repo,stored,exported)
 return {data,source:data===stored?'history':'export'}
}
export function projectStatus(context){
 const {primary}=context.project
 const {data,source}=recentSnapshot(context)
 if(!data)return {available:false,primary,reason:'暂无可读取的匹配快照，请在驿站刷新当前项目。'}
 const s=summary(data)
 const active=data.branches.filter(b=>!b.dev&&!b.devVersion&&!b.integration&&s.reviewsOnOtherCommitsOnly.includes(b.name))
 return {
  available:true,source,capturedAt:new Date(data.generated).toISOString(),
  ageSeconds:Math.max(0,Math.floor((Date.now()-data.generated)/1000)),primary:data.primary??primary,
  integration:data.integration??null,branches:s.branches,worktrees:data.workspace?.worktrees?.length??null,
  overlaps:data.workspace?.conflicts?.length??null,reviewOnOlderCommit:active.length,
  tasks:{total:s.tasks,current:s.currentTasks,archived:s.archivedTasks,missingReports:s.missingReports.length,
   noExit:s.noExit.length,errors:s.errors.length},warnings:data.warnings.length
 }
}
