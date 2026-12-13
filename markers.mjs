// 只采集约定字段。保存相对于该信标题的行号，不保存整封信。
const states = new Map([['待作者定', 'pending'], ['已决定', 'decided'], ['已撤回', 'withdrawn']])

function marker(label, value, line) {
  const raw = value.trim()
  if (!raw || raw.length > 180) return
  const match = raw.match(/^\[([\w.-]{1,64})\]\s+(.+)$/)
  const id = match?.[1] ?? null
  const state = states.get(label)
  if (!id && state !== 'pending') return
  return {state, id, text: match?.[2] ?? raw, line}
}

export function readFields(body) {
  const markers = [], decisions = [], taskIds = new Set(), replies = new Set()
  let fence
  for (const [i, line] of body.entries()) {
    if (fence) {
      if (fence.test(line)) fence = null
      continue
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (open) {
      fence = new RegExp('^ {0,3}' + open[1][0] + '{' + open[1].length + ',}\\s*$')
      continue
    }
    const reply = line.match(/^回复编号[：:]\s*([0-9a-f]{24})\s*$/)
    if (reply) replies.add(reply[1])
    const task = line.match(/^任务[：:]\s*`?([\w.-]+(?:\/[\w.-]+)+)`?\s*$/)
    if (task) taskIds.add(task[1])
    const field = line.match(/^(待作者定|已决定|已撤回)[：:]\s*(.+)$/)
    if (!field) continue
    const entry = marker(field[1], field[2], i + 2)
    if (!entry) continue
    markers.push(entry)
    if (entry.state === 'pending') decisions.push(field[2].trim())
  }
  return {markers, decisions, taskIds: [...taskIds], ...(replies.size ? {replyTo: [...replies]} : {})}
}

export function mailKey(m) {
  return JSON.stringify([m.to, m.from ?? null, m.when, m.title])
}

export function mailTime(when) {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(when)) return null
  const date = new Date(when.replace(' ', 'T'))
  if (!Number.isFinite(+date)) return null
  const local = new Date(+date - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16).replace('T', ' ') === when ? +date : null
}

// 只接受收发双方互换、时间顺序正确且原信唯一的显式引用。
export function replyIndex(messages) {
  const unique = new Map(), replies = new Map()
  for (const m of messages) {
    if (m.deliveryId) unique.set(m.deliveryId, unique.has(m.deliveryId) ? null : m)
  }
  for (const reply of messages) {
    for (const id of reply.replyTo ?? []) {
      const original = unique.get(id)
      if (!original?.from || original.to === original.from || original.to !== reply.from || original.from !== reply.to) continue
      const start = mailTime(original.when), end = mailTime(reply.when)
      if (start === null || end === null || end < start) continue
      if (!replies.has(id) || replies.get(id).when < reply.when) replies.set(id, reply)
    }
  }
  return replies
}

// 状态只反映信件中的说法。没有编号的旧提问不能靠相似措辞配对。
export function decisionLog(data) {
  const groups = new Map()
  for (const m of data.messages) {
    const entries = m.markers ?? (m.decisions ?? []).map(s => marker('待作者定', s, null)).filter(Boolean)
    for (const [index, item] of entries.entries()) {
      const key = item.id ? 'id:' + item.id : 'letter:' + mailKey(m) + '/' + index
      if (!groups.has(key)) groups.set(key, [])
      const {when, from, to, title, source} = m
      groups.get(key).push({...item, when, at: mailTime(when), from, to, title, source})
    }
  }
  const items = []
  for (const [key, events] of groups) {
    events.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
    const [first, last] = events
    let state = 'ambiguous'
    if (events.length === 1 && first.state === 'pending') state = 'pending'
    if (events.length === 2 && first.state === 'pending' && last.state !== 'pending' &&
        first.at !== null && last.at !== null && last.at > first.at && first.from && last.from) {
      state = last.state
    }
    items.push({key, id: first.id, state, events})
  }
  const counts = {pending: 0, decided: 0, withdrawn: 0, ambiguous: 0}
  for (const item of items) counts[item.state]++
  return {scope: '仅统计信中明确标记的事项，未见标记时仍需核对来信。', counts, items}
}
