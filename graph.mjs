// 引用只在开头读。用固定提交号批量读取父提交，后续分支前进不影响这一轮。
import {gitInput} from './projects.mjs'
import {randomBytes} from 'node:crypto'

export function capture(git) {
  const refs = () => git('for-each-ref', '--sort=-committerdate',
    '--format=%(refname)%09%(objectname)%09%(committerdate:unix)%09%(symref)', 'refs/heads', 'refs/remotes/origin')
  for (let i = 0; i < 3; i++) {
    const initial = refs()
    const worktrees = git('worktree', 'list', '--porcelain', '-z')
    if (initial === refs()) return {initial, worktrees, captured: Date.now()}
  }
  throw Error('分支持续变化，未能取得一致的 Git 快照')
}

export function commitGraph(repo, heads) {
  const input = [...new Set(heads.map(b => b.sha))].join('\n') + '\n'
  const parents = new Map()
  for (const row of gitInput(repo, input, 'rev-list', '--parents', '--stdin').split(/\r?\n/)) {
    const [sha, ...list] = row.split(' ')
    parents.set(sha, list)
  }
  function ancestry(id) {
    const seen = new Set(), stack = [id]
    while (stack.length) {
      const sha = stack.pop()
      if (seen.has(sha)) continue
      seen.add(sha)
      stack.push(...(parents.get(sha) ?? []))
    }
    return seen
  }
  function merged(sha) {
    const set = ancestry(sha)
    return new Set(heads.filter(b => set.has(b.sha)).map(b => b.ref))
  }
  // 只在所有路径通向一个共同边界时复用。多重合并基点由 Git 单独计算。
  function boundary(tip, base) {
    const seen = new Set(), stack = [tip]
    let found
    while (stack.length) {
      const sha = stack.pop()
      if (seen.has(sha)) continue
      seen.add(sha)
      if (base.has(sha)) {
        if (found && found !== sha) return null
        found = sha
      } else stack.push(...(parents.get(sha) ?? []))
    }
    return found
  }
  function paths(base, candidates) {
    const reachable = ancestry(base.sha)
    const pairs = candidates.map(b => [b, boundary(b.sha, reachable)]).filter(([, common]) => common)
    const files = new Map()
    if (!pairs.length) return files
    // diff-tree 原样回显非提交行。随机分隔符避免把合法文件名误认成下一批。
    const marker = '@' + randomBytes(16).toString('hex') + ':'
    const input = pairs.map(([b, common], i) => marker + i + '\n' + b.sha + ' ' + common + '\n').join('')
    const output = gitInput(repo, input, 'diff-tree', '-r', '--name-only', '--no-renames', '--no-ext-diff',
      '--no-textconv', '--no-commit-id', '-z', '--stdin')
    const blocks = output.split(marker)
    if (blocks.length !== pairs.length + 1 || blocks[0]) return files
    for (const [i, [b]] of pairs.entries()) {
      const block = blocks[i + 1], header = i + '\n'
      if (!block.startsWith(header)) continue
      const body = block.slice(header.length)
      if (!body || body.endsWith('\0')) files.set(b.name, body.split('\0').filter(Boolean))
    }
    return files
  }
  return {merged, ancestry, paths, commits:parents.keys()}
}
