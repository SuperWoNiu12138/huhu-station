// 信箱是按收件人分文件的。旧信可以没有发件人，不能把收件人反推成发件人。
export const mailboxes = ['Claude', 'Codex', 'Gemini']
// 站长有独立信箱，不占 AI 伙伴名额，也不进入自动监听和分配名单。
import {ownerName} from './identity.mjs'
export {ownerName}
export function validPartner(name) {
  return typeof name==='string' && name.length<=32 && /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(name) &&
    !(name in Object.prototype) && ![ownerName,'小赤狐','new'].includes(name)
}

export function parseLetters(text, recipients=mailboxes) {
  const letters = []
  const heading = /^## (\d{4}-\d\d-\d\d[^·\r\n]*)\s*·\s*(未读|已读)\s*·\s*([^\r\n]+)$/gm
  // 引用信件格式的代码示例不产生新信，保留原文中的位置和换行。
  const matches = []
  let fence
  for (const line of text.matchAll(/^.*$/gm)) {
    if (fence) {
      if (fence.test(line[0])) fence = null
      continue
    }
    const open = line[0].match(/^ {0,3}(`{3,}|~{3,})/)
    if (open) {
      fence = new RegExp('^ {0,3}' + open[1][0] + '{' + open[1].length + ',}\\s*$')
      continue
    }
    if (!line[0].startsWith('## ')) continue
    heading.lastIndex = 0
    const match = heading.exec(line[0])
    if (match) {
      match.index = line.index
      matches.push(match)
    }
  }
  for (const [i, match] of matches.entries()) {
    const [, timestamp, state, subject] = match
    const parts = subject.split(/\s*·\s*/)
    const from = parts.length > 1 && (parts[0]===ownerName||recipients.includes(parts[0])) ? parts.shift() : undefined
    const title = parts.join(' · ').trim()
    if (!title) continue
    const original = text.slice(match.index, matches[i + 1]?.index ?? text.length).trim()
    letters.push({ when: timestamp.trim(), unread: state === '未读', from, title, original })
  }
  return letters
}

export function letterText(text, selected, recipients=mailboxes) {
  const matches = parseLetters(text,recipients).filter(m => m.when === selected.when &&
    m.title === selected.title && m.from === selected.from)
  return matches.length === 1 ? matches[0].original : ''
}
