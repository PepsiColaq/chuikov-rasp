import { el } from '../lib/security.js'
import { icon, subjectLabel } from '../lib/mobile-ui.js'
import { todayISO, formatDateRu } from '../lib/time.js'
import { getDb, getGroup, getSession, listGroups, teacherFullName } from '../lib/store.js'
import { GRADE_KINDS } from '../lib/journal.js'
import { showToast } from '../lib/ui-feedback.js'
import { teacherDirectory,teacherAdd,teacherIssue,teacherRename,teacherRevoke,teacherSync,teacherScope,teacherLessons,teacherJournal,teacherGradeAdd,teacherMark,teacherGradeDelete } from '../lib/teachers.js'

const btn=(text,onClick,cls='btn secondary')=>el('button',{type:'button',className:cls,text,onClick})
const norm=v=>String(v||'').trim().toLowerCase().replace(/\s+/gu,' ')
let studyMemory = {token:null,date:'',lesson:null,kind:'answer',comment:'',pending:new Map()}
let adminMemory = {token:null,expanded:'',issued:null}
const errorNode=e=>el('p',{className:'journal-error',text:e?.message||String(e||'Ошибка')})
export function renderTeacherAdmin(){
 const panel=el('div',{className:'teacher-admin'})
 if(getSession()?.role!=='admin')return panel
 const token=getSession()?.token
 if(adminMemory.token!==token)adminMemory={token,expanded:'',issued:null}
 let rows=[],loading=true,error='',expanded=adminMemory.expanded,busy=false,issued=adminMemory.issued
 const search=el('input',{type:'search',placeholder:'Фамилия преподавателя',className:'students-search','aria-label':'Поиск преподавателя'})
 const list=el('div',{className:'teacher-admin-list'})
 const name=el('input',{maxlength:'100',placeholder:'Фамилия, имя, отчество', 'aria-label':'ФИО нового преподавателя'})
 const alias=el('input',{maxlength:'100',placeholder:'Имя в расписании (если отличается)', 'aria-label':'Имя преподавателя в расписании'})
 const add=el('form',{className:'teacher-admin-form'},[
   el('strong',{text:'Добавить преподавателя'}),name,alias,el('button',{type:'submit',className:'btn',text:'Добавить'})
 ])
 const refresh=async()=>{loading=true;error='';paint();try{rows=await teacherDirectory();if(!Array.isArray(rows))rows=[];else rows=rows.map(r=>({...r,label:r.id?r.label:teacherFullName(r.label)}))}catch(e){error=e.message||String(e)}finally{loading=false;paint()}}
 const act=async fn=>{if(busy)return;busy=true;paint();try{await fn();await refresh()}catch(e){showToast(e.message,true);error=e.message}finally{busy=false;paint()}}
 add.addEventListener('submit',e=>{e.preventDefault();const label=name.value.trim();if(label.length<3){showToast('Введите ФИО',true);return}void act(async()=>{const r=await teacherAdd(label,alias.value.trim()||label);expanded=r.id;name.value='';alias.value='';showToast('Преподаватель добавлен')})})
 search.addEventListener('input',paint)
 panel.append(el('p',{className:'muted',text:'Список из ведомости зимней сессии и расписания колледжа. Выдавайте индивидуальные коды и назначайте предметы и группы. Код виден только при выдаче.'}),add,search,list)
 function paint(){
  if(adminMemory.token===token){adminMemory.expanded=expanded;adminMemory.issued=issued}
  list.replaceChildren()
  if(loading){list.append(el('p',{className:'muted',text:'Загружаем преподавателей…'}));return}
  if(error){list.append(errorNode(error),btn('Повторить попытку',()=>void refresh()));return}
  if(issued){
   const code=el('input',{value:issued.code,readonly:true,'aria-label':'Новый код преподавателя'})
   list.append(el('div',{className:'card teacher-issued'},[el('strong',{text:'Код для '+issued.label}),el('p',{className:'muted',text:'Скопируйте сейчас. При повторной выдаче старый код перестанет работать.'}),code,btn('Скопировать код',async()=>{try{await navigator.clipboard.writeText(issued.code);showToast('Код скопирован')}catch{code.select();showToast('Выделите и скопируйте код')}}),btn('Скрыть код',()=>{issued=null;paint()})]))
  }
  const visible=rows.filter(r=>!search.value.trim()||norm(r.label).includes(norm(search.value)))
  list.append(el('p',{className:'muted',text:visible.length+' преподавателей · '+rows.filter(r=>r.hasCode).length+' с кодом'}))
  for(const r of visible){
   const key=r.id||r.aliasKey,open=expanded===key||expanded===r.id&&!!r.id
   const scope=Array.isArray(r.scope)?r.scope:[]
   const suggested=Array.isArray(r.suggested)?r.suggested:[]
   const groups=new Set((r.id?scope:suggested).map(x=>x.groupId))
   const subjects=new Set((r.id?scope:suggested).map(x=>x.subjectKey))
   const item=el('div',{className:'card teacher-admin-card'},[
    el('button',{type:'button',className:'teacher-admin-head','aria-expanded':String(open),onClick:()=>{expanded=open?'':key;paint()}},[
      el('div',{},[el('strong',{text:r.label}),el('span',{className:'muted',text:groups.size+' групп · '+subjects.size+' предметов'})]),
      el('span',{className:r.hasCode?'teacher-code-active':'muted',text:r.hasCode?'Код выдан':'Без кода'}),icon('down',16)
    ])
   ])
   if(open){
    if(!r.id&&suggested.length)item.append(el('p',{className:'muted',text:'При первой выдаче кода будут добавлены текущие назначения этого преподавателя из расписания.'}))
    const issue=btn(r.hasCode?'Перевыпустить код':'Создать код',()=>{if(r.hasCode&&!confirm('Старый код перестанет работать, активные сессии будут закрыты. Продолжить?'))return;void act(async()=>{const v=await teacherIssue(r.label,r.aliasKey);issued={label:r.label,code:v.code};expanded=v.id})},'btn')
    issue.disabled=busy;item.append(issue)
    if(r.hasCode){const revoke=btn('Отозвать код',()=>{if(confirm('Отозвать код и завершить сессии преподавателя?'))void act(async()=>{await teacherRevoke(r.id);issued=null;showToast('Код отозван')})});revoke.disabled=busy;item.append(revoke)}
    if(r.id){
     const renameInput=el('input',{value:r.label,maxlength:100,'aria-label':'ФИО преподавателя'})
     const renameBox=el('details',{},[el('summary',{text:'Изменить отображаемое ФИО'}),renameInput,btn('Сохранить ФИО',()=>void act(async()=>{await teacherRename(r.id,renameInput.value.trim());showToast('ФИО сохранено')}))])
     item.append(renameBox)
     const sync=btn('Добавить назначения из расписания',()=>void act(async()=>{await teacherSync(r.id);showToast('Назначения обновлены')}));sync.disabled=busy;item.append(sync)
     if(!scope.length)item.append(el('p',{className:'muted',text:'Нет назначений. Преподаватель пока не сможет открыть журнал.'}))
     else{
      const detail=el('details',{},[el('summary',{text:'Доступные предметы и группы · '+scope.length})])
      for(const row of scope)detail.append(el('div',{className:'teacher-scope-row'},[el('div',{},[el('strong',{text:row.groupName+' · '+subjectLabel(row.subject)}),el('span',{className:'muted',text:row.mode==='manual'?'Назначено вручную':'По расписанию'})]),btn('Убрать',()=>void act(()=>teacherScope(r.id,row.groupId,row.subject,row.mode,false)))]))
      item.append(detail)
     }
     const manual=el('details',{},[el('summary',{text:'Назначить предмет вручную'})])
     const groups=listGroups(),group=el('select',{'aria-label':'Группа'},groups.map(g=>el('option',{value:g.id,text:g.name})))
     const subject=el('select',{'aria-label':'Предмет'})
     function subjectsForGroup(){const db=getDb();const names=[...new Map([...(db?.lessons||[]),...(db?.sessionLessons||[])].filter(x=>x.groupId===group.value).map(x=>[norm(x.subject),x.subject])).values()].sort((a,b)=>a.localeCompare(b,'ru'));subject.replaceChildren(...names.map(x=>el('option',{value:x,text:subjectLabel(x)})))}
     group.addEventListener('change',subjectsForGroup);subjectsForGroup()
     manual.append(el('p',{className:'muted',text:'Вручную вы разрешаете преподавателю вести все занятия выбранного предмета в этой группе, даже если фамилия в расписании другая.'}),group,subject,btn('Разрешить доступ',()=>{if(!group.value||!subject.value)return;if(confirm('Разрешить все занятия выбранного предмета в этой группе?'))void act(()=>teacherScope(r.id,group.value,subject.value,'manual',true))},'btn'))
     item.append(manual)
    }else if(suggested.length){
     const details=el('details',{},[el('summary',{text:'Назначения из расписания · '+suggested.length})])
     for(const row of suggested)details.append(el('p',{className:'muted teacher-scope-preview',text:row.groupName+' · '+subjectLabel(row.subject)}))
     item.append(details)
    }
   }
   list.append(item)
  }
  if(!visible.length)list.append(el('p',{className:'muted',text:'Совпадений нет.'}))
 }
 void refresh()
 return panel
}

function requestId(){
 if(crypto.randomUUID)return crypto.randomUUID()
 return [...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join('')
}
export function renderTeacherStudy(){
 const wrap=el('div',{className:'panel teacher-study'})
 const token=getSession()?.token
 if(studyMemory.token!==token)studyMemory={token,date:todayISO(),lesson:null,kind:'answer',comment:'',pending:new Map()}
 let date=studyMemory.date||todayISO(),rows=[],current=studyMemory.lesson,journal=null,loading=true,error='',epoch=0,busy=false
 const pending=studyMemory.pending
 const screen=el('div',{className:'teacher-study-body'})
 const picker=el('input',{type:'date',value:date,'aria-label':'Дата занятий'})
 const controls=el('div',{className:'card teacher-date'},[el('h3',{text:'Мои занятия'}),el('p',{className:'muted',text:'Ваши группы и предметы. Оценки и посещаемость только на назначенных занятиях.'}),picker,btn('Сегодня',()=>{date=todayISO();picker.value=date;current=null;void load()})])
 picker.addEventListener('change',()=>{date=picker.value||todayISO();current=null;void load()})
 wrap.append(controls,screen)
 const load=async()=>{const n=++epoch;loading=true;error='';paint();try{const data=await teacherLessons(date);if(n===epoch)rows=Array.isArray(data)?data:[]}catch(e){if(n===epoch)error=e.message}finally{if(n===epoch){loading=false;paint()}}}
 const open=async lesson=>{const n=++epoch;current=lesson;loading=true;error='';paint();try{const data=await teacherJournal(date,lesson.lesson_id);if(n===epoch)journal=data}catch(e){if(n===epoch)error=e.message}finally{if(n===epoch){loading=false;paint()}}}
 const refreshJournal=async()=>{journal=await teacherJournal(date,current.lesson_id)}
 const action=async fn=>{if(busy)return;busy=true;paint();try{await fn();if(current)await refreshJournal()}catch(e){showToast(e.message,true);if(current)try{await refreshJournal()}catch{}}finally{busy=false;paint()}}
 let kind=studyMemory.kind,comment=studyMemory.comment
 function paint(){
  if(studyMemory.token===token){studyMemory.date=date;studyMemory.lesson=current;studyMemory.kind=kind;studyMemory.comment=comment}
  screen.replaceChildren()
  if(current)screen.append(btn('← Мои занятия',()=>{current=null;journal=null;void load()}))
  if(loading){screen.append(el('p',{className:'muted',text:'Загружаем…'}));return}
  if(error){screen.append(el('div',{className:'card teacher-load-error'},[errorNode(error),btn('Повторить попытку',()=>current?void open(current):void load())]));return}
  if(!current){
   if(!rows.length)screen.append(el('div',{className:'card diary-empty'},[el('h3',{text:'Нет назначенных занятий'}),el('p',{className:'muted',text:'Выберите другую дату. Если занятия должны быть здесь, попросите администратора проверить назначенные предметы.'})]))
   for(const l of rows)screen.append(el('button',{type:'button',className:'card teacher-lesson-button',onClick:()=>void open(l)},[
    el('div',{},[el('strong',{text:subjectLabel(l.subject)}),el('span',{className:'muted',text:l.group_name+' · '+l.slot_start+'–'+l.slot_end+(l.room?' · ауд. '+l.room:'')})]),icon('next',18)
   ]))
   return
  }
  const lesson=journal?.lesson||current,students=journal?.students||[],future=date>todayISO()
  screen.append(el('div',{className:'card teacher-journal-head'},[el('h3',{text:subjectLabel(lesson.subject)}),el('p',{className:'muted',text:lesson.group_name+' · '+formatDateRu(date)+' · '+lesson.slot_start+'–'+lesson.slot_end}),future?el('p',{className:'muted',text:'Оценки доступны в день занятия и позднее.'}):null]))
  if(!students.length){screen.append(el('div',{className:'card diary-empty',text:'В группе нет активных студентов.'}));return}
  const gradeKind=el('select',{'aria-label':'Вид работы'},GRADE_KINDS.map(([v,label])=>el('option',{value:v,text:label,selected:kind===v})))
  gradeKind.addEventListener('change',()=>{kind=gradeKind.value;studyMemory.kind=kind})
  const note=el('input',{value:comment,maxlength:300,placeholder:'Комментарий к следующей оценке (необязательно)','aria-label':'Комментарий к оценке'})
  note.addEventListener('input',()=>{comment=note.value;studyMemory.comment=comment})
  screen.append(el('div',{className:'card teacher-grade-tools'},[el('label',{text:'Вид работы'}),gradeKind,note]))
  for(const st of students){
   const card=el('div',{className:'card teacher-student'},[el('strong',{text:st.fullName})])
   const attend=el('div',{className:'teacher-attendance'})
   for(const [v,label] of [['present','Был'],['absent','Не был'],['sick','Болен'],['duty','Наряд'],['event','Мероприятие'],['excused','Уваж.'],['','Снять']]){
    const b=btn(label,()=>void action(()=>teacherMark(date,lesson.lesson_id,st.id,v)),'chip'+(st.attendance===v?' chip-active':''));b.disabled=busy||future;b.setAttribute('aria-pressed',String(st.attendance===v));attend.append(b)
   }
   card.append(attend)
   const grades=el('div',{className:'teacher-existing-grades'})
   for(const g of st.grades||[]){const node=el('div',{className:'teacher-grade-pill grade-'+g.value},[el('strong',{text:g.value}),el('span',{text:GRADE_KINDS.find(x=>x[0]===g.kind)?.[1]||g.kind||''}),g.comment?el('span',{text:g.comment}):null]);if(g.mine){const del=btn('×',()=>{if(confirm('Удалить эту оценку?'))void action(()=>teacherGradeDelete(g.id))},'teacher-grade-delete');del.disabled=busy||future;del.setAttribute('aria-label','Удалить оценку '+g.value);node.append(del)}grades.append(node)}
   if(!(st.grades||[]).length)grades.append(el('span',{className:'muted',text:'Оценок пока нет'}))
   const values=el('div',{className:'teacher-grade-buttons'})
   for(const v of [2,3,4,5]){const b=btn(String(v),()=>void action(async()=>{const k=[lesson.lesson_id,date,st.id,v,kind,comment].join('|');const id=pending.get(k)||requestId();pending.set(k,id);await teacherGradeAdd(date,lesson.lesson_id,st.id,v,kind,comment,id);pending.delete(k);comment='';showToast('Оценка сохранена')}),'btn secondary grade-'+v);b.disabled=busy||future;values.append(b)}
   card.append(grades,values);screen.append(card)
  }
 }
 if(current)void open(current);else void load()
 return wrap
}
