// A single decoration lives outside the application tree, so changing tabs and
// background redraws never restart the lights. It never receives pointer input.
const KEY = 'rasp_winter_garland_mode_v1'
export const GARLAND_MODES = Object.freeze([
  ['twinkle', 'Мерцание'], ['wave', 'Перелив'], ['warm', 'Тёплый свет'],
  ['steady', 'Ровный свет'], ['off', 'Выключена'],
])
const validMode = value => GARLAND_MODES.some(([id]) => id === value)
let mode = 'twinkle'
let enabled = false
let layer = null
let watched = false
let width = 0
let frame = 0
let header = null
let observer = null
const ns = 'http://www.w3.org/2000/svg'
const colors = ['#F37F85', '#F6BD55', '#50C8AD', '#69ABF2', '#B598EB', '#F6BD55']
const svgNode = (tag, attrs = {}) => {
  const node = document.createElementNS(ns, tag)
  for (const [k,v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  return node
}

export function getGarlandMode() {
  try { const saved = localStorage.getItem(KEY); if (validMode(saved)) mode = saved } catch {}
  return mode
}
export function setGarlandMode(next) {
  if (!validMode(next)) return
  mode = next
  try { localStorage.setItem(KEY, mode) } catch {}
  syncWinterGarland(enabled)
}

// Draw a full evergreen garland with overlapping sprigs, small ornaments and
// woven lights. Vector branch clusters and hanging ornaments sway gently; CSS
// performs the animation without a JavaScript frame loop.
function drawGarland(w) {
  const H = 42
  const count = Math.max(8, Math.min(34, Math.round(w / 34)))
  const step = w / count
  const swag = step * 4.4
  const branchY = x => 9 + 5.4 * (1 - Math.cos(x * Math.PI * 2 / swag)) / 2
  const n = v => Number(v.toFixed(2))
  // Deterministic texture: resize may redraw but tabs never shuffle the needles.
  let seed = 428721
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  const svg = svgNode('svg', { viewBox: `0 0 ${w} ${H}`, width: '100%', height: H, focusable: 'false' })
  const defs = svgNode('defs')
  for (const [id,hi,mid,lo] of [
    ['garland-gold','#FFF4B7','#E8B54C','#8F5820'],
    ['garland-ruby','#FFB9AD','#CA4E48','#731C31'],
  ]) {
    const grad=svgNode('radialGradient',{id,cx:'34%',cy:'26%',r:'74%'})
    grad.append(svgNode('stop',{offset:'0%','stop-color':hi}),svgNode('stop',{offset:'48%','stop-color':mid}),svgNode('stop',{offset:'100%','stop-color':lo}))
    defs.append(grad)
  }
  svg.append(defs)
  const coords=[]
  for(let x=0;x<w;x+=4)coords.push(`${x} ${n(branchY(x))}`)
  coords.push(`${w} ${n(branchY(w))}`)
  const strand=`M${coords.join(' L')}`
  svg.append(svgNode('path',{class:'garland-pine-base',d:strand,fill:'none'}))
  const clusters=[]
  let stems, needles
  // Each branch carries tapered, outward-pointing fir needles. Aggregate each
  // colour per overlapping branch cluster to keep the DOM small.
  function sprig(x,y,dx,dy,shade) {
    const len=Math.hypot(dx,dy), ux=dx/len,uy=dy/len,nx=-uy,ny=ux
    stems.push(`M${n(x)} ${n(y)} Q${n(x+dx*.53)} ${n(y+dy*.43-1)} ${n(x+dx)} ${n(y+dy)}`)
    const pairs=Math.max(8,Math.round(len/2.5))
    for(let k=1;k<=pairs;k++) {
      const t=k/(pairs+1),px=x+dx*t,py=y+dy*t
      const reach=(6.1+rand()*2.2)*(1-.55*t)
      for(const side of [-1,1]){
        const tipX=px+ux*(2.5+2.6*(1-t))+nx*reach*side
        const tipY=py+uy*(2.5+2.6*(1-t))+ny*reach*side
        const color=Math.min(4,Math.max(0,shade+Math.floor(rand()*3)-1))
        needles[color].push(`M${n(px)} ${n(py)} Q${n(px+(tipX-px)*.37+ux*1.6)} ${n(py+(tipY-py)*.37+uy*1.6)} ${n(tipX)} ${n(tipY)}`)
      }
    }
  }
  let branchIndex=0
  for(let x=-15;x<w+22;x+=16,branchIndex++) {
    if(branchIndex%5===0){
      stems=[];needles=[[],[],[],[],[]]
      clusters.push({stems,needles})
    }
    const y=branchY(x)
    sprig(x,y-2,22+rand()*12,-9-rand()*5,1)
    sprig(x+7,y-1,-23-rand()*10,-7-rand()*6,1)
    sprig(x,y+1,19+rand()*13,11+rand()*5,2)
    sprig(x+5,y+2,-17-rand()*10,11+rand()*5,2)
    if(Math.round(x/16)%2===0)sprig(x,y-1,12+rand()*13,5+rand()*7,4)
  }
  const pine=svgNode('g',{class:'garland-pine'})
  clusters.forEach(({stems,needles},index)=>{
    const branch=svgNode('g',{class:'garland-foliage-cluster garland-wind'})
    branch.style.setProperty('--wind-delay',`${-(index*1.72%9.8).toFixed(2)}s`)
    branch.style.setProperty('--wind-duration',`${(9.4+(index%3)*1.15).toFixed(2)}s`)
    branch.append(svgNode('path',{class:'garland-stems',d:stems.join(' '),fill:'none'}))
    needles.forEach((lines,i)=>branch.append(svgNode('path',{class:`garland-needles garland-needles-${i}`,d:lines.join(' '),fill:'none'})))
    pine.append(branch)
  })
  svg.append(pine)
  // Fine gold bead garland weaves through the fir rather than a bare wire.
  const beadCoords=[]
  for(let x=0;x<w;x+=4)beadCoords.push(`${x} ${n(branchY(x)+5+2.5*Math.sin(x/17))}`)
  svg.append(svgNode('path',{class:'garland-beads',d:`M${beadCoords.join(' L')}`,fill:'none'}))
  // Tiny baubles between clusters, accented with a little reflected light.
  for(let x=49,i=0;x<w-18;x+=82,i++){
    const y=branchY(x)+9
    const orn=svgNode('g',{transform:`translate(${x} ${n(y)})`})
    const swing=svgNode('g',{class:'garland-ornament-sway garland-wind'})
    swing.style.setProperty('--wind-duration',`${(8.7+(i%3)*1.4).toFixed(2)}s`)
    swing.style.setProperty('--wind-delay',`${-(i*2.17%8.7).toFixed(2)}s`)
    swing.append(svgNode('path',{d:'M0 -7V-2',stroke:'#D5BA70','stroke-width':'.9'}),
      svgNode('rect',{x:-2.3,y:-2.5,width:4.6,height:2.5,rx:.7,fill:'#E6C97B'}),
      svgNode('circle',{cx:0,cy:4,r:5.7,fill:`url(#${i%2?'garland-ruby':'garland-gold'})`}),
      svgNode('path',{d:'M-2.7 2.2Q-3.6 3.8 -2.7 5.3',fill:'none',stroke:'#FFF6DE','stroke-width':'.9','stroke-linecap':'round',opacity:'.78'}))
    orn.append(swing);svg.append(orn)
    // Red holly berries are small, distinct accents on opposing branch tips.
    const bx=x+25,by=branchY(bx)-1.5
    for(const [a,b,r] of [[-2,1,2.1],[2,1.9,2.2],[0,-2.1,2.3]]){
      svg.append(svgNode('circle',{cx:n(bx+a),cy:n(by+b),r,fill:'#C94748',stroke:'#7D2731','stroke-width':'.45'}),
        svgNode('circle',{cx:n(bx+a-.5),cy:n(by+b-.65),r:.6,fill:'#FFB3A7',opacity:'.9'}))
    }
  }
  for (let i=0;i<count;i++) {
    const x=(i+.5)*step+((i%3)-1)*2.1, y=branchY(x)+7.3+((i%3)-1)*1.5
    const angle=[-20,12,-7,17,0,-13][i%6]
    const lamp=svgNode('g',{class:'garland-lamp',transform:`translate(${n(x)} ${n(y)}) rotate(${angle})`})
    lamp.style.setProperty('--lamp-color', colors[i%colors.length])
    lamp.style.setProperty('--lamp-delay', `${-((i*1.63)%7.2).toFixed(2)}s`)
    lamp.style.setProperty('--wave-delay', `${-(count-i)*5.4/count}s`)
    lamp.style.setProperty('--lamp-duration', `${(4.2+(i%5)*.57).toFixed(2)}s`)
    const swing=svgNode('g',{class:'garland-bulb-sway garland-wind'})
    swing.style.setProperty('--wind-duration',`${(8.8+(i%4)*.83).toFixed(2)}s`)
    swing.style.setProperty('--wind-delay',`${-(i*1.19%8.8).toFixed(2)}s`)
    const light=svgNode('g',{class:'garland-light'})
    light.append(svgNode('ellipse',{class:'garland-halo',cx:0,cy:8,rx:11,ry:12}),
      svgNode('path',{class:'garland-glass',d:'M-3.1 3.2 Q-5.3 7 -4.4 11 Q-3.4 14.2 0 15.2 Q3.4 14.2 4.4 11 Q5.3 7 3.1 3.2Z'}),
      svgNode('path',{class:'garland-glint',d:'M-2.2 6.6 Q-3 9 -2.1 11',fill:'none','stroke-linecap':'round'}))
    swing.append(light,svgNode('rect',{class:'garland-socket',x:-2.8,y:.4,width:5.6,height:3.9,rx:1.2}))
    lamp.append(swing);svg.append(lamp)
  }
  layer.replaceChildren(svg)
}

function positionGarland() {
  frame = 0
  if (!layer) return
  const next = document.querySelector('#app > .topbar')
  if (next !== header) {
    observer?.disconnect(); header=next
    if (header && typeof ResizeObserver !== 'undefined') {
      observer ||= new ResizeObserver(queuePosition)
      observer.observe(header)
    }
  }
  if (!header) { layer.hidden=true; return }
  const box=header.getBoundingClientRect()
  const w=Math.round(box.width)
  if (!w) { layer.hidden=true; return }
  layer.hidden=false
  layer.style.left=`${box.left}px`
  layer.style.top=`calc(${Math.max(0,box.top)}px + env(safe-area-inset-top, 0px))`
  layer.style.width=`${w}px`
  // Rebuild only on an actual width change, not every tab transition.
  if (w !== width) { width=w; drawGarland(w) }
}
function queuePosition() {
  if (layer && !frame) frame=requestAnimationFrame(positionGarland)
}

export function syncWinterGarland(globalEnabled) {
  enabled = globalEnabled === true
  const pref = getGarlandMode()
  const active = enabled && pref !== 'off'
  if (!watched) {
    document.addEventListener('visibilitychange', () => layer?.classList.toggle('is-garland-paused', document.hidden))
    window.addEventListener('resize', queuePosition, { passive:true })
    window.addEventListener('storage', event => {
      if (event.key !== KEY && event.key !== null) return
      if (!validMode(event.newValue)) mode = 'twinkle'
      syncWinterGarland(enabled)
    })
    watched=true
  }
  document.querySelectorAll('.garland-preference').forEach(row => {
    row.hidden=!enabled
    const select=row.querySelector('select')
    if (select && select.value !== pref) select.value=pref
  })
  document.querySelectorAll('.garland-global-setting').forEach(button => {
    button.setAttribute('aria-checked', String(enabled))
    const status = button.querySelector('.garland-global-status')
    if (status) status.textContent = enabled ? 'Включена для всех' : 'Выключена для всех'
  })
  document.documentElement.classList.toggle('has-winter-garland', active)
  if (!active) {
    if (frame) cancelAnimationFrame(frame)
    frame=0; observer?.disconnect(); header=null; width=0
    layer?.remove(); layer=null
    return
  }
  if (!layer) {
    layer=document.createElement('div')
    layer.className='winter-garland'; layer.setAttribute('aria-hidden','true'); layer.hidden=true
    document.body.append(layer)
  }
  if (layer.dataset.mode !== pref) layer.dataset.mode=pref
  layer.classList.toggle('is-garland-paused',document.hidden)
  queuePosition()
}
