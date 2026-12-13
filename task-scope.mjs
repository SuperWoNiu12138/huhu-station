export const reportFile=file=>/^(?:(?:.+-)?report|review|codex|claude|gemini|summary)\.md$/i.test(file)
// 历史快照没有 hasReport，按当时采集到的文件与本轮开始时间判断。
export const hasReport=t=>t.hasReport??t.sources?.some(s=>reportFile(s.file)&&s.mtime>=(t.start||0))??false
export const missingReport=t=>t.status!=='open'&&!hasReport(t)
export const currentTask=(t,at)=>t.status==='open'||missingReport(t)||t.done>=at-86400000
