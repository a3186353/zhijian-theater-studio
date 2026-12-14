// 公播摄影层。在原有 plate-bg 的裁切内做真实折射，不给文字套滤镜。
// 每帧可选输入：左右顶栏、弹幕、暖光的归一化照度，以及上沿 960×100 环境贴图。
const defaultMeter = [.4, .4, .3, 0]
const lab={
  meter:defaultMeter, pixels:null, meshes:new Map(),
  async feed({meter,src}={}){
    this.meter=defaultMeter.map((v,i)=>Number.isFinite(meter?.[i])?clamp01(meter[i]):v)
    this.pixels=null
    if(!src||RENDER_PASS==='glow')return
    if(!this.im){
      this.im=new Image()
      const grab=document.createElement('canvas');grab.width=960;grab.height=100
      this.ctx=grab.getContext('2d',{willReadFrequently:true})
    }
    this.im.src=src;await this.im.decode()
    this.ctx.clearRect(0,0,960,100)
    this.ctx.drawImage(this.im,0,0,960,100)
    this.pixels=this.ctx.getImageData(0,0,960,100).data
  },
  // 计算切角到边界的距离、内法线和三个不同的折射深度。
  build(w,h,tag){
    const id=[w,h,tag].join('-')
    if(this.meshes.has(id))return this.meshes.get(id)
    const px=[]
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const r=w-1-x,b=h-1-y
      let d=y,nx=0,ny=1
      const step=(a,u,v)=>{if(a<d){d=a;nx=u;ny=v}}
      step(b,0,-1);step(x,1,0);step(r,-1,0)
      const k=Math.SQRT1_2
      if(!tag){step((x+y-10)*k,k,k);step((r+y-10)*k,-k,k);step((r+b-10)*k,-k,-k)}
      step((x+b-10)*k,k,-k)
      if(d<-.6||d>8)continue
      const zone=Math.abs(d-2.05)
      const lens=Math.max(0,1-d/7)
      const cut=nx&&ny?1:0
      px.push({x,y,index:(y*w+x)*4,nx,ny,d,cut,
        dx:x+nx*(lens*14-2),dy:y+ny*(lens*23-4),
        rim:Math.exp(-zone*zone*1.32),
        bevel:Math.exp(-Math.pow(d-3.46,2)*1.5),
        scatter:.20*Math.exp(-Math.abs(d-1)*.38)})
    }
    if(this.meshes.size>=8)this.meshes.delete(this.meshes.keys().next().value)
    this.meshes.set(id,px);return px
  },
  draw(node,i,t,entry,hit,reflect){
    const bg=node.querySelector('.plate-bg'), [L,R,,fire]=this.meter
    const tag=node.classList.contains('loc-badge'), v=i?R:L
    // 用局部实景亮度调玻璃，不改变文字与灯珠的透明度。
    const x=Math.max(0,Math.min(1,(v-.16)/.62)),q=x*x*(3-2*x)
    const alpha= (tag?.367:.335)+(tag?.101:.13)*q
    node.style.setProperty('--ink',alpha.toFixed(4))
    node.style.setProperty('--sky',(.15+.07*v+.04*hit).toFixed(3))
    node.style.setProperty('--ember',(.39*fire).toFixed(3))
    node.style.setProperty('--radiance',Math.min(.96,fire*2.2).toFixed(3))
    node.style.setProperty('--hotSpot',((i?26:72)+4*Math.cos(t*4)+9*fire).toFixed(2)+'%')
    node.style.setProperty('--halo',(.24+.74*hit).toFixed(3))
    node.style.setProperty('--reflection',(.56+v*.29+hit*.25+fire*.22).toFixed(3))
    if(RENDER_PASS==='glow')return
    let cv=bg.querySelector('canvas.lens')
    if(!this.pixels){cv?.remove();return}
    const w=bg.offsetWidth,h=bg.offsetHeight
    if(w<40||h<16)return
    if(!cv){cv=document.createElement('canvas');cv.className='lens';bg.appendChild(cv)}
    if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h}
    const ctx=cv.getContext('2d'),im=ctx.createImageData(w,h)
    const {x:ox,y:oy}=bg.getBoundingClientRect(),out=im.data,src=this.pixels
    const xLight=reflect*w/100, tilt=8*Math.sin(1.6*t+i)
    for(const p of this.build(w,h,tag)){
      const {x,index,ny,rim,bevel,scatter,cut}=p
      const fromX= Math.min(959,Math.max(0,Math.round((ox+p.dx)/2)))
      const fromY= Math.min(99,Math.max(0,Math.round((oy+p.dy)/2)))
      const j=(fromY*960+fromX)*4
      const gl=ny<0?w-xLight:xLight
      const spec=Math.exp(-Math.pow((x-gl+tilt)/46,2))
      const broad=.15+.15*Math.sin(x*.022+i+.8*Math.sin(t*1.65))
      const sun=Math.min(1,.21+broad+.56*spec+.24*cut+.18*hit+.16*entry)
      const focus= Math.min(1,rim*sun*(ny<0?.74:1.03)+scatter*.72+bevel*.52)
      const warm=fire*Math.max(0,-ny)*.92
      const white=rim*(.58+.35*spec+.13*cut)
      const trough=bevel*.60
      const gain=(.8-.44*white)*(1-trough)
      out[index+0]=src[j]*gain+white*(153+80*spec)+11+warm*136
      out[index+1]=src[j+1]*gain+white*212+28+warm*31
      out[index+2]=src[j+2]*gain+white*240+42-warm*51
      out[index+3]=Math.round(focus*249)
    }
    ctx.putImageData(im,0,0)
  }
}
window.sampleLight=p=>lab.feed(p)
