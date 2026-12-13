// 页面只提交计划字段。项目、信箱和文件路径由当前服务确定。
const fields = new Map([
  ['ask', ['text']], ['adopt', ['generated']], ['approve', ['text']], ['decline', ['text']],
  ['assign', ['text','owner','after','at','branch','needs']], ['begin', []],
  ['reassign', ['owner']], ['finish', ['text']], ['cancel', ['text']]
])
const validId = id => typeof id === 'string' && /^[\w.-]{1,64}$/.test(id)
export function parsePlanInput(raw, data) {
  let body
  try { body = JSON.parse(raw) } catch { return }
  if (!body || body.repo !== data.repo || !Number.isSafeInteger(body.revision) || body.revision < 0) return
  const {action} = body
  const allowed = fields.get(action?.op)
  if (!allowed || !validId(action.id)) return
  for (const [name, value] of Object.entries(action)) {
    if (name === 'op' || name === 'id') continue
    if (!allowed.includes(name)) return
    if (name === 'after') {
      if (!Array.isArray(value) || value.length > 100 || !value.every(validId)) return
    } else if (name === 'at' || name === 'generated') {
      if (!Number.isSafeInteger(value)) return
    } else if (typeof value !== 'string' || name === 'needs' && !validId(value)) return
  }
  if (action.op === 'adopt' && action.generated !== data.generated) return
  return {action, revision: body.revision}
}
