// 实时页与单文件导出共用内置图片。自选头像仅在实时页面按项目加载。
import fs from 'node:fs'
import {ownerName} from './identity.mjs'
import path from 'node:path'

const pictures = {
  fox: 'courier.png',
  lineup: 'art/huhu-team-lineup.png',
  'lineup-human': 'art/huhu-team-human-lineup.png',
  codex: 'art/codex.png', claude: 'art/claude.png', gemini: 'art/gemini.png',
  'codex-human': 'art/codex-human.png', 'claude-human': 'art/claude-human.png', 'gemini-human': 'art/gemini-human.png',
  'codex-worker-human': 'art/codex-worker-human.png'
}
export const artwork = ['logo.png', ...Object.values(pictures)]

export function renderArt(template, embed = false, mode = 'animal') {
  function url(file) {
    const src = path.join(import.meta.dirname, file)
    const missing = file === 'logo.png' ? 'data:,' : ''
    return !fs.existsSync(src) ? missing : embed ? 'data:image/png;base64,' + fs.readFileSync(src).toString('base64') : file
  }
  const tags = Object.entries(pictures).map(([name,file]) => '<meta name="'+name+'" content="'+url(file)+'">')
  tags.push('<meta name="station-owner" content="'+ownerName+'">')
  tags.push('<meta name="crew-mode" content="'+(mode==='human'?'human':'animal')+'">')
  return template.replace('"logo.png"', () => '"'+url('logo.png')+'"')
    .replace('<!-- artwork -->', () => tags.join('\n'))
}
