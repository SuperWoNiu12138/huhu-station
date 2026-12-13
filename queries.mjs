import {summary, taskTrail, branchTrail, withHistory} from './workflow.mjs'
import {decisionLog} from './markers.mjs'
import {schedule, readPlan, planView} from './planner.mjs'
import {projectList} from './projects.mjs'

export function query(data, command, key, options = {}) {
  const {projectId = 'default', primary = 'dev', generated, integration, warnings, workspace} = data
  const read = () => options.plan?.get(data.repo) ?? readPlan(data.repo, options.planFile)
  function result() {
    switch (command) {
      case 'plan': return planView(read())
      case 'projects': return projectList()
      case 'branch': return withHistory(branchTrail(data, key), options.snapshots)
      case 'task': return withHistory(taskTrail(data, key), options.snapshots)
      case 'mail': return data.messages.filter(m => !key || m.to === key)
      case 'worktrees': {
        const tags = read().tags ?? []
        return workspace?.worktrees.map(w => {
          const tag = tags.find(t => t.path === w.path)
          if (!tag) return w
          return {...w, tag: {...tag, stale: w.sha !== tag.sha || w.branch !== tag.branch}}
        }).filter(w => !key || w.branch === key || w.path === key || w.state === key || w.tag?.label === key)
      }
      case 'conflicts': return workspace?.conflicts.filter(c => !key || c.touched.some(t => t.name === key))
      case 'decisions': return {mail: decisionLog(data), local: read().questions}
      case 'queue': return schedule(read()).filter(t => !key || t.owner === key)
      case 'history': return read().history
      case 'summary': {
        const plan = read(), queue = schedule(plan)
        return {...summary(data), worktrees: workspace?.worktrees.length, overlaps: workspace?.conflicts.length,
          mailMarkers: decisionLog(data).counts, localPending: plan.questions.filter(q => q.state === 'pending').length,
          ready: queue.filter(t => t.state === 'ready').map(t => t.id)}
      }
      default: return null
    }
  }
  const value = result()
  if (value == null) return null
  return {projectId, primary, generated, captured: data.captured, integration, warnings,
    scope: ['conflicts', 'worktrees', 'summary'].includes(command) ? workspace?.scope : undefined, result: value}
}

const commands = new Map([
  ['v2/summary', 'summary'], ['v2/branch', 'branch'], ['v2/task', 'task'], ['v2/mail', 'mail'],
  ['v2/worktrees', 'worktrees'], ['v2/conflicts', 'conflicts'], ['v3/projects', 'projects'],
  ['v3/plan', 'plan'], ['v3/decisions', 'decisions'], ['v3/queue', 'queue'], ['v3/history', 'history']
])

export function readRoute(route, data, stale, options) {
  const [name, search = ''] = route.split('?')
  const command = commands.get(name)
  if (!command) return null
  const params = new URLSearchParams(search)
  if ([...params.keys()].some(p => p !== 'key') || params.getAll('key').length > 1) return null
  const answer = query(data, command, params.get('key'), options)
  return answer && {...answer, stale}
}
