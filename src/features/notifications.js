import { reviewQueue } from './notification-review.js'
import { el } from '../lib/security.js'
import { icon } from '../lib/mobile-ui.js'
import { supabase, supabaseConfigured } from '../lib/supabase.js'

const publicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY || ''
const preview = !supabaseConfigured && ['localhost','127.0.0.1'].includes(location.hostname)
const ready = preview || (!!publicKey && supabaseConfigured)
const storage = preview ? 'demo_alerts' : 'campus_alerts_v1'
const topics = [
  ['overrides', 'Замены и отмены', 'Переносы, смена кабинета или предмета'],
  ['important', 'Важные объявления', 'Только сообщения администрации'],
  ['schedule', 'Сессия', 'Изменения в расписании зачётов и экзаменов'],
]

function preferences() {
  try { return JSON.parse(localStorage.getItem(storage)) || {} } catch { return {} }
}
function owner() {
  const name = 'campus_device_v1'
  const value = localStorage.getItem(name) || Array.from(crypto.getRandomValues(new Uint8Array(32)),
    x => x.toString(16).padStart(2,'0')).join('')
  localStorage.setItem(name,value)
  return value
}
async function update(group, selected) {
  if (preview) return
  const enable = !!selected.length
  if (enable && (!publicKey || !supabaseConfigured)) throw Error('Отправка пока не настроена.')
  if (enable && (!window.isSecureContext || !('Notification' in window) || !('PushManager' in window) || !navigator.serviceWorker)) {
    throw Error('В этом браузере push недоступен. На iPhone добавь сайт на экран «Домой» и открой оттуда.')
  }
  if (enable && await Notification.requestPermission() !== 'granted') throw Error('Уведомления выключены в браузере. Доступ можно изменить в настройках сайта.')
  const registration = await navigator.serviceWorker?.getRegistration()
  if (enable && !registration?.active) throw Error('Обнови страницу после установки приложения и попробуй снова.')
  let sub = await registration?.pushManager?.getSubscription()
  const before = sub
  if (enable && !sub) {
    const encoded = publicKey.replace(/-/g,'+').replace(/_/g,'/')
    sub = await registration.pushManager.subscribe({userVisibleOnly:true,
      applicationServerKey: Uint8Array.from(atob(encoded), c => c.charCodeAt(0))})
  }
  try {
    const { error } = await supabase.rpc('rasp_push_preferences', {
      p_owner:owner(), p_subscription:sub?.toJSON() || null, p_group:group, p_topics:selected,
    })
    if (error) throw Error('Настройки не сохранены. Проверь подключение и повтори.')
  } catch (error) {
    if (!before && sub) await sub.unsubscribe().catch(() => {})
    throw error
  }
  if (!enable && sub) await sub.unsubscribe().catch(() => {})
}

function statusLine(groups) {
  if (!ready) return 'Скоро · Отправка в разработке'
  const p = preferences()
  if (!p.topics?.length) return 'Выключены · выбрать темы'
  if (!preview && window.Notification?.permission !== 'granted') return 'Заблокированы браузером'
  return (preview ? 'Демо · ' : '') + (groups.find(g => g.id === p.group)?.name || 'Выбери группу') + ' · ' + p.topics.length + ' из 3'
}
export function alertRow(row, groups, current) {
  const node = row({className:'profile-alerts',leading:el('span',{className:'more-row-ico'},[icon('bell',22)]),
    title:'Уведомления',sub:statusLine(groups),onClick:() => openPreferences(groups,current,() => {
      node.querySelector('.more-row-sub').textContent = statusLine(groups)
    })})
  return node
}

function openPreferences(groups, current, onSave) {
  if (!ready) {
    const dialog = el('dialog',{className:'campus-dialog','aria-label':'Уведомления'})
    dialog.append(el('div',{className:'alert-heading'},[icon('bell',24),el('h2',{text:'Уведомления'})]),
      el('p',{className:'muted',text:'Отправка уведомлений пока в разработке. После запуска здесь можно будет выбрать группу и темы.'}),
      el('button',{className:'btn secondary',text:'Закрыть',onClick:()=>dialog.close()}))
    dialog.addEventListener('close',()=>dialog.remove(),{once:true})
    document.body.append(dialog)
    dialog.showModal()
    return
  }
  const previous = preferences()
  const dialog = el('dialog',{className:'campus-dialog', 'aria-label':'Уведомления'})
  const close = el('button',{className:'alert-close',type:'button','aria-label':'Закрыть',text:'×',onClick:()=>dialog.close()})
  const group = el('select',{'aria-label':'Группа для уведомлений'},groups.map(g=>el('option',{value:g.id,text:g.name})))
  group.value = previous.group || current || groups[0]?.id || ''
  const feedback = el('p',{className:'muted',role:'status',text:preview ? 'Демо на этом устройстве. Уведомления не отправляются.' : 'Разрешение браузера понадобится только при включении.'})
  const checks = topics.map(([id,title,sub])=>{
    const checked = (previous.topics?.length ? previous.topics : ['important','overrides']).includes(id)
    return el('label',{className:'alert-choice'},[
      el('span',{},[el('strong',{text:title}),el('small',{text:sub})]),
      el('input',{type:'checkbox',value:id,checked, role:'switch'}),
    ])
  })
  const save = el('button',{className:'btn', text:previous.topics?.length?'Сохранить':'Включить уведомления', onClick:()=>commit(false)})
  const off = el('button',{className:'btn secondary',text:'Отключить все',onClick:()=>commit(true)})
  let busy = false
  dialog.addEventListener('cancel',e=>{ if(busy) e.preventDefault() })
  async function commit(disable) {
    if (busy) return
    const selected = disable ? [] : [...dialog.querySelectorAll('input:checked')].map(e=>e.value)
    const id = group.value
    if (!disable && (!id || !selected.length)) { feedback.textContent = 'Выбери группу и хотя бы одну тему.'; return }
    busy = true
    const controls = dialog.querySelectorAll('button,input,select')
    controls.forEach(n=>{n.disabled=true})
    try {
      await update(id,selected)
      localStorage.setItem(storage, JSON.stringify({group:id,topics:selected}))
      onSave()
      dialog.close()
    } catch (err) {
      feedback.textContent = err.message
    } finally { busy = false; controls.forEach(n=>{n.disabled=false}) }
  }
  dialog.append(el('div',{className:'alert-heading'},[icon('bell',24),el('h2',{text:'Уведомления'}),close]),
    group,el('small',{text:'Подписка останется за этой группой, даже если ты откроешь другое расписание.'}), ...checks,
    feedback,save)
  if (previous.topics?.length) dialog.append(off)
  dialog.addEventListener('close',()=>dialog.remove(),{once:true})
  document.body.append(dialog)
  dialog.showModal()
}

export function announcement(groups, getSession) {
  const box = el('div',{className:'alert-editor'})
  if (!ready) {
    box.append(el('p',{className:'muted',text:'Рассылки в разработке. Перед отправкой необходимо настроить и проверить сервер уведомлений.'}))
    return box
  }
  const scope = el('select',{'aria-label':'Кому отправить'},[
    el('option',{value:'selected',text:'Выбрать группы'}),el('option',{value:'all',text:'Всем подписчикам'})])
  const list = el('div',{className:'alert-groups'},groups.map(g=>el('label',{},[
    el('input',{type:'checkbox',value:g.id}),g.name])))
  const title = el('input',{placeholder:'Заголовок',maxlength:64,'aria-label':'Заголовок'})
  const body = el('textarea',{placeholder:'Короткое сообщение',maxlength:180,rows:3,'aria-label':'Текст объявления'})
  const sample = el('div',{className:'alert-sample'})
  const feedback = el('p',{className:'muted',role:'status'})
  const send = el('button',{className:'btn',type:'button',text:preview?'Проверить в демо':'Отправить объявление'})
  const selected = () => {
    if (scope.value === 'all') return null
    const ids = new Set([...list.querySelectorAll('input:checked')].map(n=>n.value))
    return groups.filter(g=>ids.has(g.id))
  }
  const audience = () => selected()?.map(g=>g.name).join(', ') ?? 'Все подписчики'
  function paint() {
    list.hidden = scope.value === 'all'
    sample.replaceChildren(el('small',{text:audience() || 'Группы не выбраны'}),
      el('strong',{text:title.value.trim() || 'Важное объявление'}),el('span',{text:body.value.trim() || 'Здесь появится текст уведомления'}))
    send.disabled = !audience() || !title.value.trim() || !body.value.trim()
    feedback.textContent = preview ? 'Демо · без отправки' : 'Получат только подписавшиеся на важные объявления. Не указывай личные данные.'
  }
  box.addEventListener('input',paint)
  send.onclick = async () => {
    if (!confirm((preview?'Проверить в демо':'Отправить уведомление') + '?\n' + audience() + '\n\n' + title.value.trim() + '\n' + body.value.trim())) return
    if (preview) { feedback.textContent='Предпросмотр проверен. Никому не отправлено.'; return }
    if (!publicKey || !supabaseConfigured) { feedback.textContent='Отправка пока не настроена.'; return }
    const controls = box.querySelectorAll('button,input,select,textarea')
    controls.forEach(n=>{n.disabled=true})
    try {
      const {data,error} = await supabase.rpc('rasp_push_announce',{p_token:getSession()?.token,
        p_title:title.value.trim(),p_body:body.value.trim(),p_groups:selected()?.map(g=>g.id) ?? null})
      if (error) throw Error(error.message)
      title.value = body.value = ''
      paint()
      feedback.textContent = data ? 'Устройств в очереди — ' + data : 'Для этой аудитории нет подписок.'
    } catch(e) { feedback.textContent = e.message }
    finally { controls.forEach(n=>{n.disabled=false}); send.disabled = !title.value.trim() }
  }
  box.append(reviewQueue(getSession,preview,groups), el('strong',{text:'Новое объявление'}),scope,list,title,body,sample,feedback,send)
  paint()
  return box
}