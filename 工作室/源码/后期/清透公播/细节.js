// 原始计数每一帧多 0.2 万。整万及更高位只在进位时做短行程滚动。
// 在相邻采样间过渡，只在屏幕上保留当帧读数。
function rollCount(counter){
 const str=counter.textContent,parsed=parseFloat(str)
 if(!Number.isFinite(parsed))return
 const q=Math.round(parsed*10),tenths=q%10,integer=Math.floor(q/10)
 const prior=tenths<5
 const next=Math.max(0,integer+(prior?-1:1)).toString()
 const phase=prior?tenths:10-tenths
 const shift=prior?Math.pow(Math.max(0,1-phase/4),1.9):-Math.pow(Math.max(0,1-(phase-2)/3),2)*.84
 const digits=String(integer)
 const pad=next.padStart(digits.length,' ')
 counter.setAttribute('aria-label',str)
 counter.style.display='inline-block'
 counter.style.color='#fff8fb'
 if(Math.abs(shift)<.001||pad.length!==digits.length)return
 const box=document.createDocumentFragment()
 Array.from(digits).forEach((c,i)=>{
   if(c===pad[i]){box.append(c);return}
   const group=document.createElement('span')
   group.className='wheel'; group.textContent=c
   group.style.transform='perspective(55px) translateY('+(shift*1.35).toFixed(2)+'px) rotateX('+(-shift*16).toFixed(1)+'deg)'
   box.append(group)
 })
 box.append(str.slice(digits.length));counter.replaceChildren(box)
}
// 保持八角形原状。单根边线的亮度随切角和光源衰减，不穿过文字区域。
function gradeRim(node,i){
 const svg=node.querySelector('.plate-frame-svg')
 if(!svg||svg.querySelector('[data-crystal]'))return
 const outline=svg.querySelector('.base-only path')
 if(!outline)return
 const defs=svg.querySelector('defs')
 if(!defs)return
 const grad=document.createElementNS(svg.namespaceURI,'linearGradient')
 grad.id='surfaceFalloff'+i;grad.dataset.crystal='1'
 grad.setAttribute('x1',i?'100%':'0%');grad.setAttribute('x2',i?'0%':'100%')
 grad.setAttribute('y1','0%');grad.setAttribute('y2','18%')
 for(const [x,col,opacity] of [[0,'#8de9ff',.76],[.17,'#92f6ff',.86],[.43,'#40cdfa',.54],[.7,'#52cdef',.44],[.94,'#76e3ff',.72],[1,'#bffaff',.86]]){
   const st=document.createElementNS(svg.namespaceURI,'stop')
   st.setAttribute('offset',String(x));st.setAttribute('stop-color',col);st.setAttribute('stop-opacity',String(opacity))
   grad.append(st)
 }
 defs.append(grad)
 outline.setAttribute('stroke','url(#'+grad.id+')')
 outline.setAttribute('stroke-width','1.3')
}
