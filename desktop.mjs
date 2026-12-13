// 桌面窗口拥有独立的回环端口。标准输入管道关闭意味着窗口已退出。
import {start,previewFor} from './server.mjs'
import {config} from './projects.mjs'
import {watchStore} from './watch-store.mjs'
import {control} from './codex-watch.mjs'
const controller=new AbortController()
let app,supervisor
function close(){
 clearInterval(supervisor)
 controller.abort()
 app?.stop()
 process.stdin.destroy()
}
process.stdin.once('end',close)
process.stdin.once('error',close)
process.once('SIGTERM',close)
process.stdin.resume()
try{
 const wake=control(watchStore(config('default').mail))
 // 已绑定时才恢复。窗口退出只结束监督，独立监听仍可接信。
 function ensure(){try{wake.ensure()}catch{console.error('[watch] 监听记录暂时不可用')}}
 ensure()
 supervisor=setInterval(ensure,30000)
 app=await start({port:0,idle:0,preview:previewFor,signal:controller.signal,wake})
 if(controller.signal.aborted)app.stop()
 else process.stdout.write(app.url+'\n')
}catch(error){
 if(!controller.signal.aborted){
  console.error('[desktop]',error.message)
  process.exitCode=1
 }
 close()
}
