import { el } from '../lib/security.js'
import { supabase } from '../lib/supabase.js'

export function reviewQueue(getSession, preview, groups) {
  const box = el('div', {className:'notice-review'})
  const refresh = el('button', {className:'journal-link', type:'button', text:'Обновить', onClick:load})
  const list = el('div', {className:'review-items'})
  const status = el('p', {className:'muted',role:'status'})
  const group = groups.find(g=>g.id === 'g_0903_пд3') || groups[0]
  let drafts = preview && group ? [{ id:'example', title:'Изменения в парах · '+group.name,
    body:'Проверь ближайшие занятия в расписании.',group:group.name, changed:new Date().toISOString() }] : []
  const token = getSession()?.token
  let working = false

  async function review(id,action) {
    if (!token || getSession()?.token !== token || getSession()?.role !== 'admin') throw Error('Нужен вход администратора.')
    if (preview) {
      if (id) drafts = drafts.filter(d=>d.id!==id)
      return id ? {queued:0} : drafts
    }
    const {data,error} = await supabase.rpc('rasp_push_review',{p_token:token,p_id:id,p_action:action})
    if (error) throw Error(error.message)
    return data
  }
  async function decide(draft, approved) {
    if (working) return
    const question = approved ? 'Отправить подписчикам группы '+draft.group+'?' : 'Отклонить этот черновик?'
    if (!confirm((preview?'Демо · без отправки\n':'')+question+'\n\n'+draft.title+'\n'+draft.body)) return
    working = true
    try {
      const result = await review(draft.id,approved?'approve':'reject')
      drafts = drafts.filter(d=>d.id!==draft.id)
      paint()
      status.textContent = !approved ? 'Черновик отклонён.' : preview ? 'Демо подтверждено. Рассылки не было.' :
        result.queued ? 'Устройств в очереди — '+result.queued : 'Подписок на эту тему нет.'
    } catch (e) { status.textContent = e.message }
    finally { working = false }
  }
  function paint() {
    list.replaceChildren(...drafts.map(d=>el('div',{className:'alert-sample'},[
      el('small',{text:(preview?'Пример · ':'')+new Date(d.changed).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}),
      el('strong',{text:d.title}),el('span',{text:d.body}),
      el('div',{className:'recap-actions'},[
        el('button',{className:'btn secondary',type:'button',text:'Отклонить',onClick:()=>decide(d,false)}),
        el('button',{className:'btn',type:'button',text:'Отправить',onClick:()=>decide(d,true)}),
      ]),
    ])))
    if (!drafts.length) list.append(el('small',{text:'Нет ожидающих уведомлений'}))
  }
  async function load() {
    if (working) return
    working = refresh.disabled = true
    status.textContent = 'Загрузка…'
    try {
      drafts = await review(null,'list')
      if (getSession()?.token!==token) return
      status.textContent = ''
      paint()
    } catch (e) { status.textContent = e.message }
    finally { working = refresh.disabled = false }
  }
  box.append(el('div',{className:'alert-heading'},[el('strong',{text:'На подтверждении'}),refresh]),
    el('p',{className:'muted',text:'Замены и сессия ждут твоего решения 24 часа. Без подтверждения рассылки не будет.'}),list,status)
  void load()
  return box
}