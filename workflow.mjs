import {mailTime} from './markers.mjs'
import {currentTask,missingReport} from './task-scope.mjs'

export const refs = d => [...d.main, ...d.integrations, ...d.branches]
const folder = path => path?.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
const sameWork = (b, t) => !!b.work && folder(b.work) === folder(t.work)
const byTime = (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity)

function coverage(b, filter) {
  const rows = b.records.filter(filter)
  return {
    current: rows.filter(r => r.commit === b.sha).length,
    other: rows.filter(r => r.commit !== b.sha).length
  }
}

export function branchInfo(b) {
  return {
    name: b.name, sha: b.sha, tracking: b.tracking ?? null,
    devVersion:b.devVersion??null, flow:b.flow??[],
    included: {integration: b.integration, dev: b.dev, master: b.master},
    reviews: coverage(b, r => r.review), tests: coverage(b, r => r.tests)
  }
}

// 只认一份报告和一轮任务都登记过的同一文件。复用目录时保留旧报告，解除与新一轮的关联。
function reportTask(data, record) {
  if (record.historical || !record.source?.url) return null
  const matches = data.tasks.filter(t => t.sources.some(s => s.url === record.source.url))
  if (matches.length !== 1) return null
  const [task] = matches
  if (!task.start || record.source.mtime < task.start) return null
  return task.id
}

function reportEvent(data, b, r) {
  const task = reportTask(data, r)
  return {
    type: r.review ? 'review' : 'report', branch: b.name,
    at: r.historical ? null : r.source.mtime, clock: r.historical ? 'unknown' : 'file',
    task, actor: r.actor ?? null, commit: r.commit, current: r.commit === b.sha,
    delta: r.delta ?? null, verdict: r.verdict, tests: r.tests,
    source: r.source, extra: r.extra, kind: r.kind, batch:r.batch
  }
}

function taskEvents(t) {
  const events = []
  if (t.start) events.push({type: 'start', task: t.id, at: t.start, clock: 'estimate'})
  if (t.done && !t.prior && t.done >= (t.start || 0)) {
    events.push({type: 'exit', task: t.id, at: t.done, clock: 'file', code: t.code, status: t.status})
  }
  return events
}

function mailEvent(m) {
  const {when, to, from, title, unread, related, source} = m
  const at = mailTime(when)
  return {type: 'mail', when, to, actor: from ?? null, title, unread, related,
    at, clock: at === null ? 'unknown' : 'letter', source}
}

function branchEvents(data, b) {
  return [
    {type: 'head', at: b.time, clock: 'commit', branch: b.name, commit: b.sha},
    ...b.records.map(r => reportEvent(data, b, r))
  ]
}

const taskInfo = ({id, status, code, quiet, prior, start}) => ({id, status, code, quiet, prior, start})

export function branchTrail(data, name) {
  const b = refs(data).find(b => b.name === name)
  if (!b) return null
  const events = branchEvents(data, b)
  const ids = new Set(events.map(e => e.task).filter(Boolean))
  const tasks = data.tasks.filter(t => ids.has(t.id))
  const letters = data.messages.filter(m => m.related?.includes(name) || m.taskIds?.some(id => ids.has(id)))
  events.push(...tasks.flatMap(taskEvents), ...letters.map(mailEvent))
  return {
    ...branchInfo(b), tasks: tasks.map(taskInfo),
    workHints: data.tasks.filter(t => !ids.has(t.id) && sameWork(b, t)).map(t => t.id),
    events: events.sort(byTime)
  }
}

export function taskTrail(data, id) {
  const task = data.tasks.find(t => t.id === id)
  if (!task) return null
  const events = taskEvents(task), branches = [], workHints = []
  for (const b of refs(data)) {
    const evidence = branchEvents(data, b)
    if (evidence.some(e => e.task === id)) {
      branches.push(branchInfo(b))
      // 保留分支上的其他审查作上下文，只有 task 完全相同的记录才属于本次任务。
      events.push(...evidence)
    } else if (sameWork(b, task)) workHints.push(b.name)
  }
  for (const m of data.messages) {
    if (m.taskIds?.includes(id) || branches.some(b => m.related?.includes(b.name))) events.push(mailEvent(m))
  }
  return {task: taskInfo(task), branches, workHints, events: events.sort(byTime)}
}

export function summary(data) {
  const branches = refs(data)
  const linked = new Set(branches.flatMap(b => b.records.map(r => reportTask(data, r))).filter(Boolean))
  const rows = branches.map(branchInfo)
  const current=data.tasks.filter(t=>currentTask(t,data.generated))
  return {
    branches: data.branches.length, tasks:data.tasks.length, linkedTasks:linked.size,
    currentTasks:current.length, archivedTasks:data.tasks.length-current.length,
    missingReports:current.filter(missingReport).map(t=>t.id),
    noExit: current.filter(t => t.status === 'open').map(t => t.id),
    errors: current.filter(t => t.status === 'error').map(t => t.id),
    reviewsOnOtherCommitsOnly: rows.filter(b => b.reviews.other && !b.reviews.current).map(b => b.name),
    testsOnOtherCommitsOnly: rows.filter(b => b.tests.other && !b.tests.current).map(b => b.name),
    unread: data.messages.filter(m => m.unread).length
  }
}

// 时间来自采集，不是实际合入时间。只在目标、源分支和被观察的提交都可比时记录包含关系变化。
export function observedEvents(trail, snapshots) {
  const names = new Set(trail.branches?.map(b => b.name) ?? [trail.name])
  const events = []
  let previous
  for (const data of snapshots) {
    const current = new Map(refs(data).filter(b => names.has(b.name)).map(b => [b.name, b]))
    for (const [name, b] of current) {
      const old = previous?.rows.get(name)
      if (!old) continue
      const common = {at: data.captured ?? data.generated, clock: 'snapshot', branch: name, commit: b.sha}
      if (old.sha !== b.sha) {
        events.push({...common, type: 'head-changed', before: old.sha})
        continue
      }
      for (const field of ['integration', 'dev', 'master']) {
        const target = field === 'dev' ? data.primary ?? 'dev' : field === 'integration' ? data.integration : 'master'
        if (field === 'master' && data.primary === 'master') continue
        if (!target || target === name || field === 'integration' && target !== previous.integration) continue
        if (field === 'dev' && target !== previous.primary) continue
        if (typeof b[field] === 'boolean' && typeof old[field] === 'boolean' && b[field] !== old[field]) {
          events.push({...common, type: 'inclusion', target, included: b[field]})
        }
      }
    }
    previous = {rows: current, primary: data.primary ?? 'dev', integration: data.integration}
  }
  return events
}

export function withHistory(trail, snapshots) {
  if (!trail || !snapshots) return trail
  return {...trail, events: [...trail.events, ...observedEvents(trail, snapshots())].sort(byTime)}
}
