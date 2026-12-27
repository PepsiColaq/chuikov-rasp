// A playful semester keepsake, not an official uniform or rank.
export const SEMESTER_RANKS = [{"min":2,"title":"\u041a\u0443\u0440\u0441\u0430\u043d\u0442 \u0441\u0435\u043c\u0435\u0441\u0442\u0440\u0430","field":"cadet","lanes":0,"kind":"cadet","marks":[]},{"min":2.3,"title":"\u041c\u043b\u0430\u0434\u0448\u0438\u0439 \u0441\u0435\u0440\u0436\u0430\u043d\u0442","field":"junior","lanes":0,"kind":"bar","marks":[[0,139,14],[0,183,14]]},{"min":2.7,"title":"\u0421\u0435\u0440\u0436\u0430\u043d\u0442","field":"junior","lanes":0,"kind":"bar","marks":[[0,95,14],[0,139,14],[0,183,14]]},{"min":3,"title":"\u0421\u0442\u0430\u0440\u0448\u0438\u0439 \u0441\u0435\u0440\u0436\u0430\u043d\u0442","field":"junior","lanes":0,"kind":"bar","marks":[[0,139,34]]},{"min":3.2,"title":"\u041f\u0440\u0430\u043f\u043e\u0440\u0449\u0438\u043a","field":"junior","lanes":0,"kind":"star","marks":[[0,160,29],[0,54,29]]},{"min":3.4,"title":"\u0421\u0442\u0430\u0440\u0448\u0438\u0439 \u043f\u0440\u0430\u043f\u043e\u0440\u0449\u0438\u043a","field":"junior","lanes":0,"kind":"star","marks":[[0,165,29],[0,65,29],[0,-30,29]]},{"min":3.6,"title":"\u041c\u043b\u0430\u0434\u0448\u0438\u0439 \u043b\u0435\u0439\u0442\u0435\u043d\u0430\u043d\u0442","field":"officer","lanes":1,"kind":"star","marks":[[0,147,29]]},{"min":3.75,"title":"\u041b\u0435\u0439\u0442\u0435\u043d\u0430\u043d\u0442","field":"officer","lanes":1,"kind":"star","marks":[[-51,152,29],[51,152,29]]},{"min":3.85,"title":"\u0421\u0442\u0430\u0440\u0448\u0438\u0439 \u043b\u0435\u0439\u0442\u0435\u043d\u0430\u043d\u0442","field":"officer","lanes":1,"kind":"star","marks":[[-51,165,29],[51,165,29],[0,65,29]]},{"min":4,"title":"\u041a\u0430\u043f\u0438\u0442\u0430\u043d \u0437\u0430\u0447\u0451\u0442\u043e\u0432","field":"officer","lanes":1,"kind":"star","marks":[[-51,165,29],[51,165,29],[0,65,29],[0,-31,29]]},{"min":4.15,"title":"\u041c\u0430\u0439\u043e\u0440 \u0437\u0430\u0447\u0451\u0442\u043e\u0432","field":"officer","lanes":2,"kind":"star","marks":[[0,147,44]]},{"min":4.3,"title":"\u041f\u043e\u0434\u043f\u043e\u043b\u043a\u043e\u0432\u043d\u0438\u043a","field":"officer","lanes":2,"kind":"star","marks":[[-55,152,44],[55,152,44]]},{"min":4.5,"title":"\u041f\u043e\u043b\u043a\u043e\u0432\u043d\u0438\u043a \u0437\u0430\u0447\u0451\u0442\u043e\u0432","field":"officer","lanes":2,"kind":"star","marks":[[-55,165,44],[55,165,44],[0,49,44]]},{"min":4.85,"title":"\u0413\u0435\u043d\u0435\u0440\u0430\u043b \u043e\u0442\u043b\u0438\u0447\u043d\u0438\u043a\u043e\u0432","field":"general","lanes":0,"kind":"star","marks":[[0,112,65]]}]
export function semesterAward(average) {
  const score = Number(String(average).replace(',', '.'))
  const rank = SEMESTER_RANKS.filter(r=>score>=r.min).at(-1) || SEMESTER_RANKS[0]
  return {...rank,stars:rank.kind==='star'?rank.marks.length:0}
}

const tau = 2*Math.PI
const clamp = t=>Math.min(1,Math.max(0,t))
const ease = t=>1-(1-clamp(t))**3
const gold = ['#9e632e','#f3c07d','#fff3b7','#c58a40','#ffe39b','#a55d2e']
function gradient(c, x,y,w,h,colors) {
  const g = c.createLinearGradient(x,y,x+w,y+h)
  colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v))
  return g
}
function line(c,points,color,width=2) {
  c.beginPath()
  points.forEach(([x,y],i)=>i ? c.lineTo(x,y) : c.moveTo(x,y))
  c.strokeStyle = color
  c.lineWidth = width
  c.stroke()
}
function text(c,value,x,y,size,color='#fffbef',weight=600) {
  c.fillStyle=color
  c.font=weight+' '+size+'px "Onest Variable",Onest,Arial,sans-serif'
  c.textAlign='center'
  c.fillText(String(value),x,y,936)
}
function glow(c,x,y,r,color) {
  const g=c.createRadialGradient(x,y,0,x,y,r)
  g.addColorStop(0,color)
  g.addColorStop(1,'transparent')
  c.fillStyle=g
  c.fillRect(x-r,y-r,2*r,2*r)
}
function disc(c,x,y,r,color) {
  c.beginPath()
  c.arc(x,y,r,0,tau)
  c.fillStyle=color
  c.fill()
}

function star(c,x,y,r) {
  c.save()
  c.translate(x,y)
  const points=Array.from({length:10},(_,i)=>{
    const a=i*tau/10, d=i%2 ? .46*r : r
    return [Math.sin(a)*d,-Math.cos(a)*d]
  })
  c.beginPath()
  points.forEach(p=>c.lineTo(...p))
  c.closePath()
  c.shadowColor='#080509e6'
  c.shadowOffsetY=6
  c.shadowBlur=7
  c.fillStyle='#784321'
  c.fill()
  c.shadowColor='transparent'
  c.lineWidth=2
  c.strokeStyle='#ffdb8a'
  c.stroke()
  const facets=['#efb45e','#fff6bd','#bb7737','#e8a64d','#965125','#ffcf69','#b37233','#fff2a1','#efb359','#fff8cf']
  facets.forEach((color,i)=>{
    c.beginPath()
    c.moveTo(0,0)
    c.lineTo(...points[i])
    c.lineTo(...points[(i+1)%10])
    c.closePath()
    c.fillStyle=color
    c.fill()
  })
  c.restore()
}


function boardPath(c) {
  c.beginPath()
  c.moveTo(-151,263)
  c.lineTo(-151,-126)
  c.bezierCurveTo(-151,-326,151,-326,151,-126)
  c.lineTo(151,263)
  c.closePath()
}
function fabric(award) {
  const img=document.createElement('canvas')
  img.width=380
  img.height=620
  const c=img.getContext('2d')
  c.translate(190,310)
  const metal=gradient(c,-155,-250,310,500,gold)
  const isBlue=award.field==='cadet', isGeneral=award.field==='general'
  const colors=isBlue?['#0b172b','#294763','#172d47','#39566e','#101c30']:
    isGeneral?['#12271f','#385146','#224235','#4a6050','#142b25']:
      ['#10271f','#2b493d','#17372b','#375347','#11271f']
  c.lineJoin='round'
  boardPath(c)
  c.shadowColor='#05040cc7'
  c.shadowBlur=22
  c.shadowOffsetY=12
  c.fillStyle='#06110e'
  c.fill()
  c.strokeStyle='#5e2026'
  c.lineWidth=15
  c.stroke()
  c.shadowColor='transparent'
  c.fillStyle=gradient(c,-151,-250,302,500,colors)
  c.fill()
  c.save()
  c.clip()
  for(let i=-750;i<750;i+=6) {
    line(c,[[i,-270],[i+375,270]],'#c0d2c026',1.8)
    line(c,[[i,-270],[i-375,270]],'#05100c61',1.6)
  }
  for(const x of (isBlue?[-122,122]:isGeneral?[-122,122]:[])) {
    c.fillStyle=metal
    c.fillRect(x-13,-225,26,490)
    for(let i=-225;i<265;i+=6) line(c,[[x-13,i],[x+13,i+5]],'#5a331b77',1.6)
  }
  for(const x of (award.lanes===1?[0]:award.lanes===2?[-53,53]:[])) {
    c.fillStyle=gradient(c,x-4,-75,8,340,['#6f243b','#bd5261','#8f3546'])
    c.fillRect(x-4,-72,8,335)
  }
  c.restore()
  boardPath(c)
  c.strokeStyle='#b84850'
  c.lineWidth=7
  c.stroke()
  c.strokeStyle='#ef9381'
  c.lineWidth=1.5
  c.stroke()
  disc(c,0,-184,27,'#0b1513')
  disc(c,0,-188,25,metal)
  disc(c,0,-188,19,'#9b682d')
  disc(c,0,-188,16,gradient(c,-13,-203,26,30,gold))
  disc(c,0,-188,7,'#ba883f')
  // An original academic clasp: gold medallion and open book, no official emblems.
  disc(c,0,-104,40,'#10231f')
  disc(c,0,-107,37,metal)
  disc(c,0,-107,31,'#63313c')
  disc(c,0,-107,27,gradient(c,-25,-130,50,48,['#b86c54','#4b1929','#943b42']))
  c.save()
  c.translate(0,-107)
  c.fillStyle='#f9dba0'
  c.beginPath()
  c.moveTo(0,-12);c.quadraticCurveTo(-12,-19,-22,-12)
  c.lineTo(-22,12);c.quadraticCurveTo(-8,7,0,15)
  c.quadraticCurveTo(8,7,22,12);c.lineTo(22,-12)
  c.quadraticCurveTo(12,-19,0,-12);c.fill()
  line(c,[[0,-12],[0,15]],'#86552d',2)
  for(const dir of [-1,1]) for(let i=0;i<2;i++) line(c,[[dir*5,-5+i*7],[dir*16,-9+i*7]],'#a47842',1.5)
  c.restore()
  return img
}
function band(c,x,y,halfHeight) {
  const r=94,h=halfHeight
  const g=gradient(c,x-r,y-h,2*r,2*h,gold)
  c.save()
  c.shadowColor='#0a100d';c.shadowBlur=5;c.shadowOffsetY=4
  c.fillStyle=g;c.fillRect(x-r,y-h,2*r,2*h)
  c.shadowColor='transparent'
  c.strokeStyle='#e2b971';c.lineWidth=1.5;c.strokeRect(x-r,y-h,2*r,2*h)
  for(let i=x-r+4;i<x+r;i+=6) line(c,[[i,y-h+2],[i,y+h-2]],'#77421d45',1)
  c.restore()
}

function background(result) {
  const img=document.createElement('canvas')
  img.width=1080
  img.height=1350
  const c=img.getContext('2d')
  c.fillStyle=gradient(c,0,0,540,1350,['#1d2027','#10131c','#1c111b'])
  c.fillRect(0,0,1080,1350)
  glow(c,540,510,598,'#99304e9c')
  glow(c,540,425,340,'#ffbd6240')
  const border=gradient(c,34,40,1010,1260,gold)
  c.strokeStyle=border
  c.lineWidth=2
  c.strokeRect(32,32,1016,1286)
  for(let i=0;i<90;i++) disc(c,60+(i*463)%955,165+(i*283)%595,1+i%3,'#ffde9427')
  text(c,'К О Л Л Е Д Ж   Ч У Й К О В А',540,106,32,'#ffdb98')
  text(c,result.term,540,165,36,'#eee0d5',480)
  line(c,[[95,998],[985,998]],border,2)
  const metrics = [[result.average,'Средний балл'],[result.count,'Оценок'],[result.fives,'Пятёрок']]
  metrics.forEach(([value,label],i)=>{
    text(c,value,235+305*i,1110,77)
    text(c,label,235+305*i,1169,34,'#d4cbd0',450)
  })
  text(c,'Игровое звание · Неофициально · Предметов: '+result.subjects,540,1264,30,'#c7bac0',460)
  return img
}


function laurel() {
  const img = document.createElement('canvas')
  img.width = 400
  img.height = 610
  const c = img.getContext('2d')
  c.translate(-120,270)
  const branch = i => {
    const t = i/13
    return [185+Math.sin(t*2.15)*188,252-t*413]
  }
  c.lineCap='round'
  line(c,Array.from({length:14},(_,i)=>branch(i)),'#bd8b4b42',3)
  for(let i=0;i<14;i++) {
    const t=i/13
    const [x,y]=branch(i)
    c.save()
    c.translate(x,y)
    c.rotate(.85-t*1.35)
    c.fillStyle=gradient(c,0,0,0,-66,['#9f653516','#e4bc7996'])
    for(const dir of [-1,1]) {
      c.beginPath()
      c.moveTo(0,0)
      c.quadraticCurveTo(dir*37,-27,dir*29,-64)
      c.quadraticCurveTo(dir*6,-42,0,0)
      c.fill()
    }
    c.restore()
  }
  return img
}
function atmosphere(c, branch, ms) {
  for(const dir of [-1,1]) {
    c.save()
    c.translate(540,480)
    c.scale(dir,1)
    c.translate(185,252)
    c.rotate(-.08+.025*Math.sin(ms/1450+dir*.85))
    c.translate(-185,-252)
    c.drawImage(branch,120,-270)
    c.restore()
  }
  c.save()
  c.beginPath()
  c.rect(35,181,1010,690)
  c.clip()
  for(let i=0;i<29;i++) {
    const cycle=(ms/(4800+i%5*600)+i*.173)%1
    const x=70+(i*269)%940+Math.sin(cycle*6.28+i)*12
    const y=188+cycle*680
    const opacity=Math.sin(cycle*Math.PI)*(.16+.075*(i%4))
    c.globalAlpha=opacity
    const r=1.5+i%3*.65
    if(i%6===0) {
      c.save()
      c.translate(x,y)
      c.rotate(cycle*2+i)
      c.fillStyle='#ffe2a0'
      c.fillRect(-r/2,-r*1.8,r,r*3.6)
      c.restore()
    } else disc(c,x,y,r,'#ffd891')
  }
  c.restore()
}
export function awardScene(canvas,result) {
  const c=canvas.getContext('2d')
  const award=semesterAward(result.average)
  const bg=background(result)
  const cloth=fabric(award)
  const branch=laurel()
  const symbols=award.kind==='cadet'?[[0,140,0]]:award.marks
  const firstStar=2050, starGap=420, starTime=650
  const reveal=firstStar+(symbols.length-1)*starGap+starTime+230
  const duration=reveal+740
  const metal=gradient(c,140,820,800,110,['#dfab65','#fff5c3','#ffd589'])
  function frame(ms,ambientMs=ms) {
    c.drawImage(bg,0,0)
    atmosphere(c,branch,ambientMs)
    if (ms < reveal+400) {
      c.save()
      c.globalAlpha=clamp((reveal+400-ms)/500)
      c.fillStyle='#19121b'
      c.fillRect(72,980,936,310)
      c.restore()
    }
    if (ms<1120) {
      c.save()
      c.globalAlpha=clamp((1120-ms)/320)
      for (let i=0;i<56;i++) {
        const a=i*tau/56
        const point=r=>[540+Math.sin(a)*r,495-Math.cos(a)*r]
        line(c,[point(162),point(184)],i/56<=ms/780?'#ffe39b':'#ffffff33',6)
      }
      text(c,Math.min(100,Math.round(ms/7.8))+'%',540,523,86)
      text(c,'Анализ успеваемости',540,878,57,metal)
      c.restore()
    }
    if(ms<870) return
    const fall=clamp((ms-870)/1150)
    const drop=fall<.78 ? -830*(1-(fall/.78)**2.4) : -14*Math.sin((fall-.78)/.22*Math.PI)*(1-(fall-.78)/.22)
    c.save()
    c.beginPath()
    c.rect(35,181,1010,620)
    c.clip()
    c.translate(540,486+drop)
    c.rotate(-.09*(1-fall))
    c.drawImage(cloth,-190,-310)
    symbols.forEach(([x,y,size],i)=>{
      const t=clamp((ms-firstStar-i*starGap)/starTime)
      if(!t)return
      c.save()
      c.globalAlpha=clamp(t*3)
      c.translate(x,y-92*(1-ease(t)))
      const scale=1+.8*(1-ease(t))-.055*Math.sin(Math.PI*t)
      c.scale(scale,scale)
      c.rotate(.23*(1-ease(t)))
      if(award.kind==='bar') band(c,0,0,size)
      else if(award.kind==='cadet') text(c,'К',0,31,96,gradient(c,-25,-60,50,100,gold),770)
      else star(c,0,0,size)
      c.restore()
      if(t<1) {
        const pulse=Math.sin(Math.PI*t)
        c.save()
        c.globalAlpha=pulse*.85
        glow(c,x,y,100,'#ffdd8caa')
        for(let j=0;j<10;j++) {
          const a=tau*j/10, r=28+65*t
          disc(c,x+Math.sin(a)*r,y+Math.cos(a)*r,3*pulse,'#fff6b8')
        }
        c.restore()
      }
    })
    c.restore()
    if(ms<reveal) return
    const enter=ease((ms-reveal)/650)
    c.save()
    c.globalAlpha=enter
    text(c,award.title,540,895+30*(1-enter),award.title.length>20?64:75,metal,720)
    text(c,'М О Й   С Е М Е С Т Р',540,962,29,'#efc998')
    c.restore()
  }
  return {frame,duration,award}
}