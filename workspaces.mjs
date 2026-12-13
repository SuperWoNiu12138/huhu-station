import path from 'node:path'
import {gitAt, gitAsync} from './projects.mjs'

// 任务书有时还引用已回收的同级工作树。仅在项目选择此命名方式时保留路径线索。
// 线索只作展示，不用于读取目录。必须匹配完整目录名，避免把同前缀的目录当成主检出。
export function taskWorkMatcher(repo,trees,siblings=false){
 const normalized=s=>s.replaceAll('\\','/').replace(/\/+$/,'')
 const literal=s=>normalized(s).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
 const entries=trees.map(t=>t.path).filter(Boolean).sort((a,b)=>b.length-a.length).map(literal)
 if(siblings)entries.unshift(literal(repo)+'(?:-[\\w-]+)?')
 if(!entries.length)return ()=>null
 const pattern=new RegExp('(?:'+entries.join('|')+')(?=[/\\s"\\x27\\x60，。；、]|$)',process.platform==='win32'?'i':'')
 return prompt=>{
  const hit=pattern.exec(prompt.replaceAll('\\','/'))
  return hit?prompt.slice(hit.index,hit.index+hit[0].length):null
 }
}

export function parseWorktrees(text) {
  const trees = []
  for (const block of text.split('\0\0')) {
    if (!block.startsWith('worktree ')) continue
    const [line, ...parts] = block.split('\0')
    const tree = {path: line.slice(9), primary: !trees.length, branch: null, sha: null,
      locked: false, prunable: false, detached: false, bare: false}
    for (const row of parts) {
      if (row.startsWith('HEAD ')) tree.sha = row.slice(5)
      if (row.startsWith('branch refs/heads/')) tree.branch = row.slice(18)
      for (const flag of ['locked', 'prunable', 'detached', 'bare']) {
        if (row === flag || row.startsWith(flag + ' ')) tree[flag] = true
      }
    }
    trees.push(tree)
  }
  return trees
}

// Git porcelain v2 在普通记录前有 8 个字段，未合并记录有 10 个，文件名可含空格。
export function statusPath(row) {
  const fields = {'1': 8, 'u': 10, '?': 1}[row[0]]
  if (!fields) throw Error('未知工作区状态')
  let index = -1
  for (let i = 0; i < fields; i++) {
    index = row.indexOf(' ', index + 1)
    if (index < 0) throw Error('工作区状态不完整')
  }
  return row.slice(index + 1)
}

function treeState(t) {
  if (t.primary || t.bare) return 'primary'
  if (t.locked) return 'locked'
  if (t.prunable) return 'prunable'
  if (t.inspect !== 'checked') return t.inspect
  if (t.modified) return 'modified'
  if (t.detached) return 'detached'
  return t.inBase === true ? 'included' : 'active'
}

// 只把多方同时涉及的路径写入快照，私人未跟踪文件只参与计数。
export async function scanWorkspaces({repo, trees, branches, base, full, git = gitAt, paths,
  status = git === gitAt ? gitAsync : git, onProgress}) {
  const files = new Map(), skipped = []
  const candidates = branches.filter(b => !b.remote && !b.dev && (b.work || b.tracking))
  function add(name, file, kind) {
    if (!file) return
    const key = file.toLowerCase()
    if (!files.has(key)) files.set(key, {file, touched: new Map()})
    const {touched} = files.get(key)
    if (!touched.has(name)) touched.set(name, {name, committed: false, local: false})
    touched.get(name)[kind] = true
  }
  let batch
  if (paths) {
    try { batch = paths(base, candidates) } catch { /* 使用逐分支比较 */ }
  }
  for (const b of candidates) {
    try {
      const filesChanged = batch?.get(b.name) ?? git(repo, 'diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv',
        base.sha + '...' + b.sha, '--').split('\0')
      for (const file of filesChanged) add(b.name, file, 'committed')
    } catch { skipped.push(b.name) }
  }
  // 并发读取，结果按原始工作树顺序汇总。同一目录每轮只读取一次，不复用上次状态。
  const changes = new Map()
  if (full) {
    const targets = trees.filter(t => !t.bare && !t.prunable)
    const pending = targets.values()
    let done = 0
    onProgress?.({done,total:targets.length})
    async function worker() {
      for (const tree of pending) {
        try {
          const output = await status(tree.path, '--git-dir=' + path.join(tree.path, '.git'), '--work-tree=' + tree.path,
            'status', '--porcelain=v2', '-b', '--no-ahead-behind', '--no-renames', '--ignore-submodules=all', '-z', '--untracked-files=all')
          const rows = output.split('\0').filter(Boolean)
          if (!rows.includes('# branch.oid ' + tree.sha) || !rows.includes('# branch.head ' + (tree.branch ?? '(detached)'))) {
            changes.set(tree, {reason: 'changed'})
            continue
          }
          changes.set(tree, {files: rows.filter(s => !s.startsWith('# ')).map(statusPath)})
        } catch (error) {
          changes.set(tree, {reason: error.killed || error.code === 'ETIMEDOUT' ? 'timeout' : 'failed'})
        } finally {
          done++
          onProgress?.({done,total:targets.length})
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(4, trees.length)}, worker))
  }
  const worktrees = trees.map(tree => {
    const b = branches.find(x => x.name === tree.branch)
    const row = {...tree, inspect: 'unchecked', modified: null, inBase: b?.dev ?? null}
    const change = changes.get(tree)
    if (change?.files) {
      row.inspect = 'checked'
      row.modified = change.files.length
      for (const file of change.files) add(tree.branch ?? tree.path, file, 'local')
    } else if (change) {
      row.inspect = 'unavailable'
      row.reason = change.reason
    }
    return {...row, state: treeState(row)}
  })
  const conflicts = [...files.values()].filter(f => f.touched.size > 1)
    .map(f => ({file: f.file, touched: [...f.touched.values()]}))
    .sort((a, b) => b.touched.length - a.touched.length || a.file.localeCompare(b.file))
  return {worktrees, conflicts, scope: {full, base: base.name, baseSha: base.sha, candidates: candidates.map(b => b.name),
    skipped, unavailable: worktrees.filter(t => t.inspect === 'unavailable').map(t => t.path)}}
}
