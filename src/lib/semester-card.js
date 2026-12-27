import { awardScene, SEMESTER_RANKS } from './semester-award.js'
import { motionOk } from './ui-feedback.js'
import { el } from './security.js'
import { icon } from './mobile-ui.js'
import { summarizeMarks, scoreText } from './diary.js'
import { termOf } from './academic-periods.js'

export function semesterResult(rows, selected) {
  const graded = rows.filter(r => Number(r.grade) >= 2 && Number(r.grade) <= 5 && termOf(r.date))
  const term = selected || termOf(graded.map(r => r.date).sort().pop() || '')
  const stats = summarizeMarks(graded.filter(r => termOf(r.date) === term))
  if (!stats.count) return null
  return { term, average: scoreText(stats.average), count: stats.count, subjects: stats.gradedCount,
    fives: stats.subjects.flatMap(s => s.grades).filter(g => g === 5).length }
}

function openResult(result) {
  const canvas = el('canvas', { width: 1080, height: 1350, role: 'img', 'aria-label':
    result.term + '. Средний балл ' + result.average + '. Предметов ' + result.subjects + ', оценок ' + result.count + ', пятёрок ' + result.fives })
  const note = el('p', { className: 'muted', role: 'status', text: 'Шуточное звание за выбранный семестр' })
  const dialog = el('dialog', { className: 'campus-dialog recap', 'aria-label': 'Итоги семестра' })
  const save = el('a', { className: 'btn secondary', download: 'semester.png', text: 'Сохранить PNG', hidden: true })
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
    el('p',{text:'Звание зависит от среднего балла за семестр. Это только игровое достижение, не официальное звание.'}),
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
    note.textContent = 'На карточке нет имени и группы.'
    save.href = URL.createObjectURL(blob)
    save.hidden = false
    const data = { files: [new File([blob], 'semester.png', { type:'image/png' })] }
    if (navigator.canShare?.(data)) {
      share.hidden = false
      share.onclick = async () => {
        try { await navigator.share(data) }
        catch (e) { if (e.name !== 'AbortError') note.textContent = 'Сохрани PNG и отправь его вручную.' }
      }
    }
  }
}

export function recapButton(rows, selected) {
  const result = semesterResult(rows, selected)
  return result && el('button', { className: 'recap-link', type: 'button', onClick: () => openResult(result) },
    [icon('club',22), el('span', {}, [el('strong',{text:'Итоги семестра'}), el('small',{text:result.term})]), icon('open',19)])
}