// 窗口独享所选项目。同一个本机服务的其他标签页保持各自的项目。
const selected=window.history.state?.huhuProject
export const projectId=typeof selected==='string'&&/^[a-z0-9][a-z0-9_-]{0,47}$/.test(selected)?selected:''
export const projectRoute=(route:string)=>projectId?'p/'+projectId+'/'+route:route
export const boardFetch=(route:string,init?:RequestInit)=>fetch(projectRoute(route),init)
export async function request<T>(route:string,data?:unknown):Promise<T>{
 const res=await boardFetch(route,data?{method:'POST',headers:{'X-Fox-Post':'1','Content-Type':'application/json'},body:JSON.stringify(data)}:{cache:'no-store'})
 if(!res.ok)throw Error(res.status===409?await res.text():'本机服务未确认操作，请检查后再试。')
 return res.json()
}
