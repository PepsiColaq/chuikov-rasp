import assert from 'node:assert/strict'
import { summarizeMarks, diarySubjectKey } from '../src/lib/diary.js'
const rows=[
 {subject:'КРИМИНАЛИСТИКА',grade:5,attendance:'present'},
 {subject:'Криминалистика',grade:3,attendance:'present'},
 {subject:' Огневая  подготовка ',attendance:'absent'},
 {subject:'ОГНЕВАЯ\u00a0ПОДГОТОВКА',grade:4,attendance:'present'},
 {subject:'Основы философии',grade:5,attendance:'present'}
]
const result=summarizeMarks(rows)
assert.equal(result.subjects.length,3)
assert.equal(result.count,4)
assert.equal(result.missed,1)
assert.equal(result.average,4.25)
assert.equal(result.subjectAverage,13/3)
assert.equal(result.subjects.find(x=>x.key===diarySubjectKey('Криминалистика')).average,4)
assert.equal(result.subjects.find(x=>x.key===diarySubjectKey('Огневая подготовка')).entries.length,2)
assert.equal(summarizeMarks([{subject:'Право',grade:5},{subject:'Уголовное право',grade:4}]).subjects.length,2)
console.log('PASS subject normalization, exact marks retained, correct forecast')
