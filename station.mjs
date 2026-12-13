// 命令行与实时版读取同一份结构化结果。决定与任务由用户在实时页或命令行显式记录。
import fs from 'node:fs'
import {parseArgs} from 'node:util'
import {config, projectList, register, selectedProject, snapshotFile} from './projects.mjs'
import {query} from './queries.mjs'
import {openPlan} from './planner.mjs'
import {briefingCLI} from './briefing-cli.mjs'

const help = [
  'node station.mjs briefing --partner 伙伴名 [--cwd 目录 | --project 项目标识 | --session-start] [--json]',
  'node build.mjs [--full] [--project 项目]',
  'node station.mjs summary | projects | conflicts | worktrees | mail | decisions | queue | history',
  'node station.mjs branch 分支名 | task 任务目录编号',
  'node station.mjs keep-tree 分支 说明 | review-tree 分支 说明 | unmark-tree 分支',
  'node station.mjs register 项目 仓库路径 [--base 基线] [--integration 集成] [--jobs 任务目录] [--mail 信箱目录]',
  'node station.mjs ask 编号 问题 | adopt 来信编号 | approve 编号 说明 | decline 编号 说明',
  'node station.mjs assign 编号 负责人 任务名 [--after 编号,编号] [--needs 决策编号] [--at ISO时间] [--branch 分支]',
  'node station.mjs reassign 编号 新负责人 | begin 编号 | finish 编号 结果 | cancel 编号 原因',
  '追加 --project 项目标识 选择项目，追加 --json 获取结构化结果。'
].join('\n')

function print(answer, command, json) {
  if (json || command !== 'summary') return console.log(JSON.stringify(answer, null, 2))
  const r = answer.result
  console.log(answer.projectId, new Date(answer.generated).toLocaleString(), '基线', answer.primary)
  console.log('主题分支', r.branches, '近期与待跟进任务', r.currentTasks, '其中缺报告', r.missingReports.length, '已折叠', r.archivedTasks, '未读信件', r.unread)
  console.log('工作树', r.worktrees, '重叠路径', r.overlaps, answer.scope?.full ? '含本地检查' : '仅比较已提交内容')
  if (answer.scope?.skipped.length || answer.scope?.unavailable.length) {
    console.log('未能检查', ...answer.scope.skipped, ...answer.scope.unavailable)
  }
  console.log('仅其他提交有审查记录', r.reviewsOnOtherCommitsOnly.join('、') || '未发现')
  console.log('仅其他提交有测试记录', r.testsOnOtherCommitsOnly.join('、') || '未发现')
  console.log('信中待定标记', r.mailMarkers.pending, '需核对', r.mailMarkers.ambiguous, '本地待决定', r.localPending)
  console.log('本地可开始任务', r.ready.join('、') || '暂无')
  for (const warning of answer.warnings) console.log('[!]', warning)
}

function main() {
  if(process.argv[2]==='briefing')return briefingCLI(process.argv.slice(3))
  const strings = ['project', 'base', 'integration', 'jobs', 'mail', 'after', 'needs', 'at', 'branch']
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    ...Object.fromEntries(strings.map(k => [k, {type: 'string'}])), json: {type: 'boolean'}, help: {type: 'boolean'}
  }})
  const [op = 'summary', id, first, second] = positionals
  if (values.help || op === 'help') return console.log(help)
  const project = selectedProject()
  if (op === 'projects') return print(projectList(), op)
  if (op === 'register') {
    if (positionals.length !== 3 || values.project) throw Error(help)
    return print(register(id, first, values), op)
  }
  const cfg = config(project)
  const snapshot = snapshotFile(project)
  const data = fs.existsSync(snapshot) ? JSON.parse(fs.readFileSync(snapshot, 'utf8')) : null
  if (data && (data.repo !== cfg.repo || (data.projectId ?? 'default') !== project)) {
    throw Error('快照和项目配置不一致，请先刷新快照')
  }
  const lengths = new Map([['ask', 3], ['adopt', 2], ['approve', 3], ['decline', 3], ['assign', 4],
    ['keep-tree', 3], ['review-tree', 3], ['unmark-tree', 2], ['reassign', 3], ['begin', 2], ['finish', 3], ['cancel', 3]])
  if (lengths.has(op)) {
    if (positionals.length !== lengths.get(op) || ((op === 'adopt' || op.endsWith('-tree')) && !data)) throw Error(help)
    const allowed = ['project', 'json', ...(op === 'assign' ? ['after', 'needs', 'at', 'branch'] : [])]
    if (Object.keys(values).some(k => !allowed.includes(k))) throw Error(help)
    if (values.at !== undefined && !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/.test(values.at)) {
      throw Error('开始时间需带时区，如 2026-12-13T09:00+09:00')
    }
    const action = {op, id, text: op === 'assign' ? second : first,
      owner: ['assign', 'reassign'].includes(op) ? first : undefined, branch: values.branch,
      needs: values.needs, after: values.after?.split(','), at: values.at ? Date.parse(values.at) : undefined}
    const db = openPlan()
    try {
      const state = db.apply(data ?? cfg, action)
      print({project, ...state.history.at(-1)}, op)
    } finally { db.close() }
    return
  }
  if (!data) throw Error('请先用 node build.mjs --project ' + project + ' 生成快照')
  if (positionals.length > 2) throw Error(help)
  const answer = query(data, op, id)
  if (!answer) throw Error('没有匹配的快照数据或命令，运行 node station.mjs help 查看用法')
  print(answer, op, values.json)
}
try { main() } catch (error) { console.error('[X]', error.message); process.exitCode = 1 }
