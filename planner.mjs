import {dataRoot} from './data-root.mjs'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import {decisionLog} from './markers.mjs'

const localFile = path.join(dataRoot,'plan.sqlite')
const empty = () => ({questions: [], tasks: [], history: []})
const required = (value, limit = 240) => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1f]/.test(value)) {
    throw Error('缺少必要内容、内容过长或有控制字符')
  }
  return value.trim()
}
const key = id => {
  if (!/^[\w.-]{1,64}$/.test(id ?? '')) throw Error('编号只能使用字母、数字、点、下划线和短横线')
  return id
}

export function planView(state, now = Date.now()) {
  return {revision: state.history.length, questions: state.questions, tasks: schedule(state, now),
    history: state.history, asOf: now}
}

export function schedule(state, now = Date.now()) {
  return state.tasks.map(t => {
    if (t.state !== 'queued') return {...t, blockers: []}
    const blockers = []
    for (const id of t.after) {
      if (!state.tasks.some(p => p.id === id && p.state === 'done')) blockers.push('等待任务 ' + id)
    }
    if (t.needs && !state.questions.some(q => q.id === t.needs && q.state === 'approved')) {
      blockers.push('尚未批准 ' + t.needs)
    }
    if (t.at > now) blockers.push('未到计划时间')
    return {...t, state: blockers.length ? 'waiting' : 'ready', blockers}
  }).sort((a, b) => a.at - b.at)
}

function change(state, action, data, now) {
  if (['keep-tree', 'review-tree', 'unmark-tree'].includes(action.op)) {
    const matches = data.workspace?.worktrees.filter(t => t.path === action.id || t.branch === action.id)
    if (matches?.length !== 1 || matches[0].primary || !action.id) throw Error('请指定快照中唯一的临时工作树')
    const {path, sha, branch} = matches[0]
    state.tags = (state.tags ?? []).filter(tag => tag.path !== path)
    if (action.op !== 'unmark-tree') {
      state.tags.push({path, sha, branch, label: action.op === 'keep-tree' ? 'keep' : 'review',
        note: required(action.text), time: now})
    }
    state.history.push({op: action.op, id: path, time: now, note: action.text})
    return
  }
  const id = key(action.id)
  const q = state.questions.find(q => q.id === id)
  const task = state.tasks.find(t => t.id === id)
  const op = action.op
  if (op === 'ask' || op === 'adopt') {
    if (q) throw Error('已有同编号问题')
    let text = action.text, origin = null
    if (op === 'adopt') {
      const item = decisionLog(data).items.find(i => i.id === id)
      if (item?.state !== 'pending') throw Error('请使用唯一且仍待定的来信编号')
      const {when, title, from, to, text: question} = item.events[0]
      origin = {when, title, from, to}
      text = question
    }
    state.questions.push({id, text: required(text), state: 'pending', origin, created: now})
  } else if (op === 'approve' || op === 'decline') {
    if (q?.state !== 'pending') throw Error('没有对应的本地待决定事项')
    Object.assign(q, {state: op === 'approve' ? 'approved' : 'declined', note: required(action.text), decided: now})
  } else if (op === 'assign') {
    if (task) throw Error('任务编号已存在')
    const after = [...new Set(action.after ?? [])]
    if (after.some(dep => !state.tasks.some(t => t.id === dep))) throw Error('前置任务不存在')
    if (action.needs && !state.questions.some(x => x.id === action.needs)) throw Error('本地问题不存在')
    const at = action.at ?? now
    if (!Number.isSafeInteger(at) || at < 0 || at > 8640000000000000) throw Error('计划时间无效')
    state.tasks.push({id, owner: required(action.owner, 64), title: required(action.text),
      branch: action.branch ? required(action.branch) : null, at, after, needs: action.needs ?? null, state: 'queued'})
  } else {
    if (!task) throw Error('任务不存在')
    if (op === 'begin' && schedule(state, now).find(t => t.id === id).state === 'ready') {
      Object.assign(task, {state: 'running', started: now})
    } else if (op === 'finish' && task.state === 'running') {
      Object.assign(task, {state: 'done', finished: now, result: required(action.text)})
    } else if (op === 'cancel' && ['queued', 'running'].includes(task.state)) {
      Object.assign(task, {state: 'cancelled', finished: now, result: required(action.text)})
    } else if (op === 'reassign' && task.state === 'queued') {
      task.owner = required(action.owner, 64)
    } else throw Error('请先检查任务状态、时间和前置条件')
  }
  state.history.push({op, id, time: now, owner: action.owner})
}

// 只保存人工操作。读查询不会创建数据库。每次写都在同一个事务中重新检查状态。
export function openPlan(file = localFile, readOnly = false) {
  const db = new DatabaseSync(file, {readOnly})
  db.exec('PRAGMA busy_timeout=3000')
  if (!readOnly) db.exec('CREATE TABLE IF NOT EXISTS plans (project TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const select = db.prepare('SELECT data FROM plans WHERE project=?')
  function get(repo) {
    const row = select.get(repo)
    return row ? JSON.parse(row.data) : empty()
  }
  return {
    get,
    apply(data, action, now = Date.now(), revision) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const state = get(data.repo)
        if (revision !== undefined && state.history.length !== revision) {
          throw Object.assign(Error('计划有更新，请核对后再操作'), {code: 'PLAN_CONFLICT'})
        }
        change(state, action, data, now)
        db.prepare('INSERT OR REPLACE INTO plans(project,data) VALUES(?,?)').run(data.repo, JSON.stringify(state))
        db.exec('COMMIT')
        return state
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close: () => db.close()
  }
}
export function readPlan(repo, file = localFile) {
  if (!fs.existsSync(file)) return empty()
  const db = openPlan(file, true)
  try { return db.get(repo) } finally { db.close() }
}
