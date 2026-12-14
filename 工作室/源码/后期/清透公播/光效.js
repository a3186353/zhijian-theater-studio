// 语音时间一律使用全片秒数。显式空表即静音，无表的手写页面才使用弹幕时长。
function clearVoice(c, w) {
  if (!c.voiceVip) return null
  const table = TIMELINE_CFG.hudVoices
  const at = Number(c.at ?? 0)
  const fallback = {at, end: at + Number(c.voiceDur ?? c.dur ?? 1.8)}
  const v = table == null ? fallback : table.find(row => c.commentId
    ? row.commentId === c.commentId
    : row.user === c.user && Math.abs(row.at - at) < .01)?.voice
  if (!v || !Number.isFinite(v.at) || !Number.isFinite(v.end)) return null
  const end = Math.min(w.end, c.end ?? w.end, v.end)
  return end > Math.max(w.start, at, v.at) ? {...v, end} : null
}

// 同窗内按声音起点切换。早一条的尾音即便重叠，金色也不会回跳。
function clearSpeakers(groups) {
  const byWindow = new Map()
  for (const {w, list} of groups) {
    const speakers = list.filter(item => item.voice).sort((a,b) => a.voice.at - b.voice.at)
    speakers.forEach((item, i) => {
      const dew = document.createElement('span')
      dew.className = 'bDew'
      item.el.querySelector('.b-border').appendChild(dew)
      item.el.classList.add('rest')
      const next = speakers[i+1]
      const until = next ? Math.max(next.voice.at, next.c.at ?? 0) : w.end
      item.voice.end = Math.min(item.voice.end, until)
      item.voice.tail = Math.min(.13, until - item.voice.end)
    })
    byWindow.set(w, speakers)
  }
  return byWindow
}

function initClearOptics(groups = []) {
 const isLive = !!TIMELINE_CFG.windows
 const speakers = clearSpeakers(groups)
 const sat=x=>Math.min(1,Math.max(0,x)), ease=x=>sat(x)**2*(3-2*sat(x))
 const bell=(t,start,duration)=>Math.sin(Math.PI*sat((t-start)/duration))**2
 const chips=[...document.querySelectorAll('.holo-plate,.loc-badge')].map((node,i)=>{
   const glint=document.createElement('b'),face=document.createElement('b')
   glint.className='abs-layer glow-only iceFlare'
   face.className='iceSkin'
   node.querySelector('.plate-bg').appendChild(face)
   node.appendChild(glint)
   return {node,glint,i}
 })
 // 沿原四角 SVG 轨迹走一次反光，收尾后只留下原边框。
 const glints=[...document.querySelectorAll('.corner-group')].map((corner,i)=>{
    const source=corner.querySelector('.base-only path')
    if(!source)return
    const line=source.cloneNode(false)
    line.setAttribute('stroke','#d8ffff');line.setAttribute('stroke-width','1.8')
    line.setAttribute('stroke-linecap','round');line.setAttribute('stroke-dasharray','16 380')
    source.parentNode.appendChild(line)
    return line
 })
 const dial=document.querySelector('#locReticleSlot')
 const echo=document.createElement('span')
 echo.className='dialEcho glow-only'
 dial?.appendChild(echo)
 const root=document.documentElement
 const bars=[...document.querySelectorAll('.eq-bars span')]
 let meterCtx
 if(bars.length){
    const meter=document.createElement('canvas'), host=bars[0].parentElement
    host.style.position='relative';meter.width=74;meter.height=58
    meter.style.cssText='position:absolute;bottom:-5px;left:-8px;width:37px;height:29px;pointer-events:none'
    host.appendChild(meter)
    bars.forEach(bar=>{bar.style.visibility='hidden'})
    meterCtx=meter.getContext('2d')
 }
 const counter=document.getElementById('likesCountText')
 const orb=document.querySelector('.cyan-orb-core')
 return function drawClearOptics(t, active, {burst:boost,talk}) {
   const dt = active.skipExpand ? t-active.start+1 : t-active.start
   const remaining = active.skipCollapse ? 1 : active.end-t
   root.style.setProperty('--dmShade',(.35+.35*lab.meter[2]).toFixed(3))
   root.style.setProperty('--voiceShade',(.41+.34*lab.meter[2]).toFixed(3))
   if(dial){
     const q=1-(1-sat(dt/.45))**2.4,lock=bell(dt,.215,.37)
     echo.style.transform='translate(-50%,-50%) rotate('+(155*q)+'deg) scale('+(1.49-q*.61)+')'
     echo.style.opacity=String(Math.min(.86,bell(dt,.02,.57)+.28*lock)*ease(remaining/.14))
     echo.style.setProperty('--lock',String(lock))
     const show=ease((dt-.06)/.19)*ease((remaining-.015)/.15)
     const title=document.querySelector('#locText'),sub=document.querySelector('#locSub')
     title.style.opacity=String(show)
     title.style.transform='translateX('+((1-show)*-5).toFixed(2)+'px)'
     if(sub)sub.style.opacity=String(ease((dt-.13)/.2)*ease((remaining-.035)/.15))
   }
   if(counter&&TIMELINE_CFG.showLikes)rollCount(counter)
   if(orb)orb.style.opacity=(.94+.056*Math.cos(2*Math.PI*t/1.45)).toFixed(3)
   let sound=0
   chips.forEach(({node,glint,i})=>{
      const k=dt-.07*i
      const ent=ease((k-.07)/.69)
      const reflect=12+15*ent+6*Math.sin(1.32*k+i)+boost*3
      const x=i?100-reflect:reflect
      if(isLive)gradeRim(node,i)
      lab.draw(node,i,t,bell(k,.07,.67),boost,x)
      node.style.setProperty('--sheen',x.toFixed(3)+'%')
      glint.style.left=x.toFixed(3)+'%'
      glint.style.opacity=(Math.min(.94,.09+.70*bell(k,.09,.64)+.049*Math.sin(2.5*k)+boost*.86)*ease(remaining/.15)).toFixed(3)
      glint.style.transform='translate(-50%,-50%) scaleX('+(1+boost*.59)+')'
   })
   glints.forEach((line,i)=>{
     if(!line)return
     const k=dt-(i>1?.08:0)
     const enter=bell(k,.08,.51)
     line.style.strokeDashoffset=String(k<.59?25-180*ease((k-.08)/.5):-44-26*boost+8*Math.sin(1.52*t+i*.85))
     line.style.opacity=String(Math.min(.92,.84*enter+(.125+.076*Math.sin(t*1.74+i*1.1))*ease(k/.6)+.67*boost)*ease(remaining/.18))
   })
   let speaker = null
   for(const item of speakers.get(active) ?? []) {
     const {el, c, voice:v, w1, w2} = item
     const z=t-v.at, speak=z>=0 && t<v.end && t>=Number(c.at ?? 0)
     el.classList.toggle('rest',!speak)
     if(speak) speaker=item
     const env=(delay=0)=>{
       if(!speak)return 0
       if(!v.amp?.length)return .72+.26*Math.sin((z-delay)*15)
       const idx=Math.max(0,Math.round((z-delay)*48))
       const a=j=>v.amp[Math.max(0,Math.min(j,v.amp.length-1))]
       return sat(((a(idx-1)+2*a(idx)+a(idx+1))*.25-17)/73)
     }
     const rms=env()
     if(speak)sound=rms
     const release=ease((t-v.end)/.21)
     // 末三个发声帧渐变到香槟色，停声时只留银白过渡，然后恢复冰青。
     const warmth = speak ? 1-.75*ease((t-v.end+.125)/.125)
       : t>=v.end && v.tail>0 ? .25*(1-ease((t-v.end)/v.tail)) : 0
     el.style.setProperty('--gold',(warmth*100).toFixed(2)+'%')
     el.style.setProperty('--cold',(1-warmth).toFixed(3))
     el.style.setProperty('--symbol',String(.58+.42*warmth))
     el.style.setProperty('--bloom',String((.11+.16*rms+.08*boost)*warmth))
     el.style.setProperty('--tail',String(1-release*.26))
     el.style.setProperty('--fizz',String(.13+.17*rms+.085*boost))
     el.style.setProperty('--ray',(3+73*ease(z/.54)+9*Math.sin(z*5.4)+rms*6).toFixed(2)+'%')
     el.querySelector('.b-lvl').style.filter='brightness('+(1+.09*bell(t,v.end-.08,.19)).toFixed(3)+')'
     if(w1)w1.style.opacity=String(.16+.84*rms)
     if(w2)w2.style.opacity=String(.08+.92*env(.041)**1.5)
     el.style.setProperty('--amp',(.18+.11*warmth+.7*rms*warmth).toFixed(3))
   }
   meterCtx?.clearRect(0,0,74,58)
   bars.forEach((bar,i)=>{
     const tone=.5+.5*Math.sin((5+i*.87)*t+2.45*i)
     const height=4+tone*6+(sound*(.45+.55*tone)+boost*.31)*8+talk*1.4
     const y=48-2*Math.min(19,Math.round(height)),x=16+12*i
     const g=meterCtx.createLinearGradient(0,y,0,48)
     g.addColorStop(0,'#b0faff');g.addColorStop(1,'#1ebaff')
     meterCtx.fillStyle=g;meterCtx.shadowColor='rgba(42,194,255,.78)';meterCtx.shadowBlur=7
     meterCtx.beginPath();meterCtx.roundRect(x,y,6,48-y,1.6);meterCtx.fill()
   })
   return speaker
 }
}
