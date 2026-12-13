import {dataRoot} from './data-root.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {execFile,execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
const runGit = promisify(execFile)

const root = dataRoot
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const folder = path.join(root, 'projects')
const valid = id => /^[a-z0-9][a-z0-9_-]{0,47}$/.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(id)
export const selectedProject = (args = process.argv.slice(2)) => {
  const flags = args.filter(a => a === '--project' || a.startsWith('--project='))
  if (!flags.length) return 'default'
  const id = flags[0] === '--project' ? args[args.indexOf('--project') + 1] : flags[0].slice(10)
  if (flags.length !== 1 || !valid(id ?? '')) throw Error('项目标识无效')
  return id
}
export function config(id) {
  if (id === 'default') {
    const file=path.join(root,'settings.json')
    if(!fs.existsSync(file))throw Error('请先运行 node setup.mjs demo 或 node setup.mjs init --repo 仓库路径')
    return {...read(file),id}
  }
  if (!valid(id) || !fs.existsSync(path.join(folder, id + '.json'))) throw Error('没有登记该项目')
  return {...read(path.join(folder, id + '.json')), id}
}
export function projectList() {
  const ids = ['default']
  if (fs.existsSync(folder)) {
    for (const f of fs.readdirSync(folder, {withFileTypes: true})) {
      if (f.isFile() && f.name.endsWith('.json') && valid(f.name.slice(0, -5))) ids.push(f.name.slice(0, -5))
    }
  }
  return ids.map(id => {
    const {repo, primary} = config(id)
    return {id, repo, primary}
  })
}
export function gitAt(repo, ...args) {
  return gitInput(repo, undefined, ...args)
}
const gitArgs = (repo, args) => ['--no-optional-locks', '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-C', repo, ...args]
const gitOptions = () => ({encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 64 * 1024 * 1024,
  env: {...process.env, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0'}})
export function gitInput(repo, input, ...args) {
  return execFileSync('git', gitArgs(repo, args), {...gitOptions(), input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']}).trimEnd()
}
export async function gitAsync(repo, ...args) {
  const {stdout} = await runGit('git', gitArgs(repo, args), gitOptions())
  return stdout.trimEnd()
}
export function register(id, repo, {base, integration, jobs, mail} = {}) {
  if (!valid(id) || id === 'default' || !repo) throw Error('请提供新项目标识和仓库路径')
  const canonical = p => fs.realpathSync.native(p).toLowerCase()
  const target = path.resolve(gitAt(repo, 'rev-parse', '--show-toplevel'))
  const common = p => canonical(gitAt(p, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
  const dir = common(target)
  if (projectList().some(p => fs.existsSync(p.repo) && common(p.repo) === dir)) throw Error('该仓库已登记')
  const primary = base || gitAt(target, 'branch', '--show-current')
  const names = gitAt(target, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads').split(/\r?\n/)
  if (!primary || !names.includes(primary) || (integration && (!names.includes(integration) || primary === integration))) {
    throw Error('请指定存在的本地基线分支和不同的集成分支')
  }
  const directory = p => {
    if (!p) return null
    if (!fs.statSync(p).isDirectory()) throw Error('来源目录不可用')
    return path.resolve(p)
  }
  const entry = {repo: target, primary, integration: integration || null, jobs: directory(jobs), mail: directory(mail), quietMinutes: 30}
  fs.mkdirSync(folder, {recursive: true})
  fs.writeFileSync(path.join(folder, id + '.json'), JSON.stringify(entry, null, 2) + '\n', {flag: 'wx'})
  return entry
}

// 页面登记与 CLI 共用仓库、分支、工作树去重检查。配置文件名不能由路径构造。
export function registerFromPage(input,save=register){
 const reject=msg=>{throw Object.assign(Error(msg),{publicMessage:msg})}
 if(!input||typeof input!=='object'||Array.isArray(input))reject('请填写项目资料。')
 const data={}
 for(const [key,value] of Object.entries(input)){
  if(!['id','repo','base','integration','jobs','mail'].includes(key)||typeof value!=='string'||/[\x00-\x1f]/.test(value))reject('项目资料格式不正确。')
  data[key]=value.trim()
 }
 if(!data.repo)reject('请填写本地 Git 仓库路径。')
 for(const folder of [data.repo,data.jobs,data.mail].filter(Boolean)){
  if(!path.isAbsolute(folder)||/^[\\/]{2}/.test(folder)||process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(folder))reject('请使用本机绝对路径，不支持网络共享路径。')
 }
 const stem=path.basename(data.repo).toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^[^a-z0-9]+|[-_]+$/g,'').slice(0,36)
 const suffix=createHash('sha256').update(path.resolve(data.repo)).digest('hex').slice(0,8)
 const id=data.id||((stem||'repo')+'-'+suffix)
 if(!valid(id)||id==='default')reject('标识需以小写字母或数字开头，只能包含小写字母、数字、短横线或下划线，最长 48 位。')
 try{
  const {repo,primary}=save(id,data.repo,{base:data.base,integration:data.integration,jobs:data.jobs,mail:data.mail})
  return {id,repo,primary}
 }catch(e){
  if(e.code==='EEXIST')reject('这个项目标识已使用，请换一个。')
  if(e.message==='该仓库已登记')reject('此仓库或它的其他工作树已登记，可直接在列表里切换。')
  if(e.message?.startsWith('请指定存在的本地基线'))reject(e.message)
  reject('请检查本机路径是否可用，仓库是否有提交，可选目录是否存在。')
 }
}
export const snapshotFile = id => path.join(root, id === 'default' ? 'snapshot.json' : 'snapshot-' + id + '.json')
