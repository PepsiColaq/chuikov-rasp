import { getSession } from './store.js'
import { supabase, supabaseConfigured, rpcErrorMessage } from './supabase.js'

export async function teacherRpc(name, args = {}) {
  const session=getSession()
  if(!session?.token)throw new Error('Войдите по коду доступа')
  if(!supabaseConfigured||!supabase)throw new Error('Нет связи с сервером')
  const {data,error}=await supabase.rpc(name,{p_token:session.token,...args})
  if(error)throw new Error(rpcErrorMessage(error))
  let value=data
  if(typeof value==='string'){try{value=JSON.parse(value)}catch{}}
  return value
}
export const teacherDirectory=()=>teacherRpc('rasp_teacher_admin_directory')
export const teacherAdd=(label,alias)=>teacherRpc('rasp_teacher_admin_add',{p_label:label,p_alias:alias})
export const teacherIssue=(label,alias)=>teacherRpc('rasp_teacher_admin_issue',{p_alias:alias,p_label:label})
export const teacherRename=(id,label)=>teacherRpc('rasp_teacher_admin_rename',{p_teacher_id:id,p_label:label})
export const teacherRevoke=id=>teacherRpc('rasp_teacher_admin_revoke',{p_teacher_id:id})
export const teacherSync=id=>teacherRpc('rasp_teacher_admin_sync',{p_teacher_id:id})
export const teacherScope=(id,groupId,subject,mode,on)=>teacherRpc('rasp_teacher_admin_scope',{p_teacher_id:id,p_group_id:groupId,p_subject:subject,p_mode:mode,p_on:on})
export const teacherLessons=date=>teacherRpc('rasp_teacher_lessons',{p_date:date})
export const teacherJournal=(date,id)=>teacherRpc('rasp_teacher_journal',{p_date:date,p_lesson_id:id})
export const teacherGradeAdd=(date,id,student,value,kind,comment,requestId)=>teacherRpc('rasp_teacher_grade_add',{p_date:date,p_lesson_id:id,p_student_id:student,p_value:value,p_kind:kind,p_comment:comment,p_request_id:requestId})
export const teacherMark=(date,id,student,attendance)=>teacherRpc('rasp_teacher_mark',{p_date:date,p_lesson_id:id,p_student_id:student,p_attendance:attendance})
export const teacherGradeDelete=id=>teacherRpc('rasp_teacher_grade_delete',{p_grade_id:id})
