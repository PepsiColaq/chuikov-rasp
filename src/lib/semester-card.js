import { awardScene, SEMESTER_RANKS } from './semester-award.js'
import { motionOk } from './ui-feedback.js'
import { el } from './security.js'
import { icon, subjectLabel } from './mobile-ui.js'

function openResult(result) {
  const canvas = el('canvas', { width: 1080, height: 1350, role: 'img', 'aria-label':
    result.term + '. Средний балл ' + result.average + '. Предметов ' + result.subjects + ', оценок ' + result.count + ', пятёрок ' + result.fives })
  const note = el('p', { className: 'muted', role: 'status', text: 'Игровое звание по выставленным оценкам сессии' })
  const dialog = el('dialog', { className: 'campus-dialog recap', 'aria-label': 'Итоги сессии' })
  const save = el('a', { className: 'btn secondary', download: 'session.png', text: 'Сохранить PNG', hidden: true })
  const share = el('button', { className: 'btn', hidden: true }, [icon('share',18), 'Поделиться'])
  const scene = awardScene(canvas,result)
  const {title} = scene.award
  canvas.setAttribute('aria-label', title + '. Игровое звание. '+canvas.getAttribute('aria-label'))
  let frameId, playing = false
  let ambientStart, lastAmbient = 0
  function ambient(now) {
    if (!dialog.open || playing || !motionOk()) return
    ambientStart ??= now
    if (!document.hidden && now-lastAmbient>=40) {
      scene.frame(scene.duration,scene.duration+now-ambientStart)
      lastAmbient=now
    }
    frameId=requestAnimationFrame(ambient)
  }
  const replay = el('button',{type:'button',className:'btn secondary',onClick:()=>playing ? finish() : play()})
  const close = el('button', { className: 'btn secondary', text: 'Закрыть', onClick: () => dialog.close() })
  const info = el('details',{className:'recap-info'},[
    el('summary',{text:'Как начисляются игровые звания?'}),
    el('p',{text:'Звание открывается после окончания сессии и заполнения результатов всех аттестаций. Отметка «н» учитывается только в игровом балле как 2; средний балл дневника не меняется. При нескольких оценках по одной аттестации берётся последняя. Это игровое, не официальное звание.'}),
    ...SEMESTER_RANKS.map((rank,i)=>el('p',{text:(i===0?'До '+String(SEMESTER_RANKS[1].min.toFixed(2)).replace('.',','):'От '+rank.min.toFixed(2).replace('.',','))+' · '+rank.title})),
  ])
  dialog.append(canvas, note, el('div', { className: 'recap-actions' }, [save,share]),
    el('div',{className:'recap-actions'},[replay, close]),info)
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    cancelAnimationFrame(frameId)
    if (save.href) URL.revokeObjectURL(save.href)
    dialog.remove()
  }, { once: true })
  dialog.showModal()
  const still = el('canvas',{width:canvas.width,height:canvas.height})
  let ready = false
  function finish() {
    cancelAnimationFrame(frameId)
    playing = false
    replay.textContent = 'Повторить'
    scene.frame(scene.duration,0)
    if (!ready) {
      ready = true
      still.getContext('2d').drawImage(canvas,0,0)
      still.toBlob(onPng)
    }
    if (motionOk()) { ambientStart=undefined; lastAmbient=0; frameId=requestAnimationFrame(ambient) }
  }
  function play() {
    cancelAnimationFrame(frameId)
    playing = true
    replay.textContent = 'Пропустить'
    let start
    const animate = now => {
      if (!dialog.open || !playing) return
      start ??= now
      if (now-start >= scene.duration) return finish()
      scene.frame(now-start)
      frameId = requestAnimationFrame(animate)
    }
    scene.frame(0)
    frameId = requestAnimationFrame(animate)
  }
  if (motionOk()) play()
  else finish()
  function onPng(blob) {
    if (!dialog.open) return
    if (!blob) { note.textContent = 'Не удалось создать файл'; return }
    note.textContent = result.absent ? 'Отметок «н»: '+result.absent+' · Игровой балл '+result.awardScore+'. Без имени и группы.' : 'На карточке только выставленные оценки сессии, без имени и группы.'
    save.href = URL.createObjectURL(blob)
    save.hidden = false
    const data = { files: [new File([blob], 'session.png', { type:'image/png' })] }
    if (navigator.canShare?.(data)) {
      share.hidden = false
      share.onclick = async () => {
        try { await navigator.share(data) }
        catch (e) { if (e.name !== 'AbortError') note.textContent = 'Сохрани PNG и отправь его вручную.' }
      }
    }
  }
}


function lockedRecap(progress) {
  const end = progress.endDate ? new Date(progress.endDate+'T12:00:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long'}) : ''
  const reason = !progress.total ? 'Нет расписания аттестаций за этот период' :
    !progress.ended ? (progress.endTime?'Откроется '+end+' после '+progress.endTime:'Откроется после '+end) :
    'Сессия закончилась. Ждём оставшиеся отметки.'
  const line = progress.total ? progress.completed+' из '+progress.total+' результатов' : 'Нужны даты и результаты сессии'
  const head = el('div',{className:'recap-locked-head'},[
    icon('club',22),
    el('span',{},[el('strong',{text:'Итоги сессии'}),el('small',{text:reason})]),
    el('span',{className:'recap-lock-badge',text:'Закрыто'}),
  ])
  const meter = progress.total ? el('div',{className:'recap-lock-meter',role:'progressbar','aria-label':'Результаты сессии','aria-valuemin':'0','aria-valuemax':String(progress.total),'aria-valuenow':String(progress.completed)},[
    el('span',{style:'width:'+Math.round(100*progress.completed/progress.total)+'%'})
  ]) : null
  const body=el('div',{className:'recap-locked'},[head,el('small',{className:'recap-lock-line',text:line}),meter])
  if(progress.missing.length) {
    body.append(el('details',{className:'recap-lock-details'},[
      el('summary',{text:'Какие результаты ещё не выставлены?'}),
      el('ul',{},progress.missing.map(s=>el('li',{text:subjectLabel(s.subject)+(s.kind?' · '+s.kind:'')})))
    ]))
  }
  return body
}

export function recapButton(progress) {
  if(!progress.ready || !progress.result) return lockedRecap(progress)
  const result = progress.result
  return el('button', { className: 'recap-link', type: 'button', onClick: () => openResult(result) },
    [icon('club',22), el('span', {}, [el('strong',{text:'Итоги сессии'}), el('small',{text:result.term+' · Все результаты'})]), icon('open',19)])
}
