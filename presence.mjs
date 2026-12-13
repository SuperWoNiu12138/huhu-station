// 只反映本机信箱的等信活动，不能据此判定会话在线或已看过新信。
export const heartbeatMs=45000

function listener(beat,ended,wake,now,synced){
 if(!synced||beat>now)return ['unknown','状态未知']
 if(wake){
  if(!wake.enabled)return ['paused','已暂停']
  if(wake.problem)return ['error',wake.problem==='mail'?'信箱读取失败':'心跳保存失败']
  if(wake.failed)return ['error','提醒排队失败']
  if(wake.uncertain)return ['error','提醒待核对']
 }
 if(ended)return ['ended','本轮已结束']
 if(beat&&now-beat>=heartbeatMs)return ['late','心跳超时']
 if(wake&&(!wake.running||!beat))return ['waiting','等待心跳']
 return beat?['active','监听中']:['none','暂无心跳']
}

export function partnerStatus(to,delivery,messages,now,synced){
 const beat=delivery.watches?.[to]??0
 const checked=delivery.checks?.[to]??0
 const [state,label]=listener(beat,delivery.ended?.[to],to==='Codex'?delivery.wake:null,now,synced&&!delivery.unavailable)
 let unread=0,received=0
 for(const m of messages){
  if(m.to!==to)continue
  if(m.unread)unread++
  const entry=m.deliveryId&&delivery.receipts?.[m.deliveryId]
  if(entry?.received>received)received=entry.received
 }
 return {to,state,label,beat,checked,received,unread}
}

// 只给用户一段可核对的文字。项目标识来自本机路由，不引用信件正文。
export function recoveryText(to,project){
 const box=project&&project!=='default'?'项目「'+project+'」的信箱':'默认信箱'
 return to+'，请用 huhu-mail 检查狐狐驿站'+box+'的未读信件。确认这里是原收信会话、没有重复监听且原授权仍有效后，按原约定恢复单次等信。若授权已到期或无法确认，先告诉我。'
}
