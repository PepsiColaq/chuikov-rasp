// Only endpoints known to be read-only may use parallel failover.
// Login, writes, uploads, and other RPCs are deliberately excluded.
const READ_RPC = new Set([
  'rasp_public_meta','rasp_news','rasp_sync_probe','rasp_list_students','rasp_list_students_archive',
  'rasp_groupmates','rasp_staff_list','rasp_list_starosta_codes',
  'rasp_list_admins','rasp_curators_list','rasp_journal_marks','rasp_lesson_grades',
  'rasp_teacher_admin_directory','rasp_teacher_lessons','rasp_teacher_journal','rasp_teacher_session',
  '_group_capability',
])
export function isReadOnlyRequest(method, pathname) {
  const m=String(method||'GET').toUpperCase()
  if(m==='GET'||m==='HEAD')return true
  return m==='POST' && READ_RPC.has(String(pathname).match(/\/rest\/v1\/rpc\/([^/]+)$/)?.[1])
}
export const isGatewayFailure = status => [502,503,504,522,523,524,525,526].includes(Number(status))

// Try the second route after a short delay, immediately if the first fails.
// Only the losing route is aborted so the winner's response body stays readable.
export function hedgedRead(targets, init, request, preferred, {delay=1500, timeout=12000}={}) {
  if(!targets.length)return Promise.reject(new Error('Нет URL Supabase'))
  const outer=init?.signal
  return new Promise((resolve,reject)=>{
    const attempts=targets.map(()=>({started:false, ctrl:new AbortController()}))
    let done=false, failures=0, lastError, gateway, gatewayIndex=-1, timer
    function cleanup(winner=-1){
      clearTimeout(timer)
      outer?.removeEventListener('abort',cancel)
      attempts.forEach((a,i)=>{if(i!==winner)a.ctrl.abort()})
    }
    function cancel(){
      if(done)return
      done=true;cleanup()
      reject(outer?.reason||new Error('Abort'))
    }
    function launch(i){
      if(done||i>=targets.length||attempts[i].started)return
      attempts[i].started=true
      const t=targets[i]
      Promise.resolve().then(()=>request(t.href,{...init,signal:attempts[i].ctrl.signal},timeout)).then(resp=>{
        if(done)return
        if(targets.length>1&&isGatewayFailure(resp.status)){
          gateway=resp;gatewayIndex=i;failed(i,new Error('HTTP '+resp.status));return
        }
        done=true;cleanup(i);preferred?.(t.kind);resolve(resp)
      },e=>{if(!done)failed(i,e)})
    }
    function failed(i,e){
      lastError=e;failures++
      for(let j=0;j<attempts.length;j++)if(!attempts[j].started){launch(j);break}
      if(failures===targets.length&&!done){done=true;cleanup(gateway?gatewayIndex:-1);if(gateway)resolve(gateway);else reject(lastError||new Error('Нет связи с сервером'))}
    }
    if(outer?.aborted){cancel();return}
    outer?.addEventListener('abort',cancel,{once:true})
    launch(0)
    if(targets.length>1)timer=setTimeout(()=>launch(1),delay)
  })
}

// Avatar images are tiny but can hang on a blocked storage hostname.
// Switch routes on error or timeout; never leave a broken image placeholder.
export function bindAvatarCandidates(img, candidates, fallback, {firstMs=3500, nextMs=9000}={}) {
  const list=[...new Set((candidates||[]).filter(Boolean))]
  let index=-1,timer,done=false
  function clean(){clearTimeout(timer);img.removeEventListener('load',loaded);img.removeEventListener('error',next)}
  function loaded(){done=true;clean()}
  function next(){
    if(done)return
    clean()
    index++
    if(index>=list.length){done=true;if(img.isConnected||img.parentNode)img.replaceWith(fallback());return}
    img.addEventListener('load',loaded,{once:true})
    img.addEventListener('error',next,{once:true})
    img.src=list[index]
    timer=setTimeout(()=>{if(img.isConnected||img.parentNode)next();else clean()},index===0&&list.length>1?firstMs:nextMs)
  }
  next()
  return img
}
