// 用全片时码（秒）计算相位。分窗、倒放和跳帧都不依赖上一帧。
const cueFX=(()=>{
  const cut=x=>Math.max(0,Math.min(1,x)),ramp=x=>cut(x)**2*(3-2*cut(x))
  const events=TIMELINE_CFG.hudPulses
  function state(t){
    let burst=0, talk=0, phase=0
    for(const [at,duration,power] of events){
      const u=(t-at)/duration
      const a=u<.31?ramp(u/.31):1-ramp((u-.31)/.69)
      burst+=a*power
      talk+=ramp((t-at+.27)/.45)*(1-ramp((t-at-.18)/.9))*power
      phase+=ramp(u)*power
    }
    const beat=t*1.43+.033*Math.sin(t*4.3)+.021*Math.cos(t*2.1)+phase*.20
    const p=beat-Math.floor(beat)
    function pluck(phase){return Math.sin(Math.PI*cut(phase))**2}
    const tap=(pluck(p/.30)-.26*pluck((p-.22)/.23)+.55*pluck((p-.38)/.30)-.13*pluck((p-.61)/.29))*(1+.32*burst)
    return {tap,p,burst:cut(burst),talk:cut(talk),orbit:t+.62*phase}
  }
  function init(eng,root){
    // 飘心复用按钮的真实挤压几何和原有四组配色。远处冷色清透，近处粉晶折射。
    for(const [i,fr] of FLOAT_REACTIONS.entries())if(i%3!==1)fr.el.style.display='none'
    if(RENDER_PASS==='glow')return
    const {THREE}=eng,matrices=[]
    const vertexShader='varying vec3 N;varying vec3 P;void main(){N=normalize(normalMatrix*normal);P=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}'
    const fragmentShader=[
      'varying vec3 N;varying vec3 P;uniform vec3 a;uniform vec3 b;uniform float visibility;',
      'void main(){vec3 n=normalize(N);float ice=pow(max(0.,1.-abs(n.z)),1.6);',
      'float glossy=pow(max(0.,dot(n,normalize(vec3(-.45,.51,.73)))),12.);',
      'vec3 body=mix(b,a,smoothstep(-20.,21.,P.y+P.x*.35));',
      'body+=vec3(.88,.96,1.)*(glossy*.82+ice*.44)+vec3(.04,.02,.06);',
      'gl_FragColor=vec4(body,visibility*min(1.,.79+.32*ice+.26*glossy));}'
    ].join('\n')
    const geom=eng.createSmoothCrystalHeartGeometry(.94)
    for(let j=0;j<15;j++){
      const [a,b]=REACT_PALETTES[[0,1,0,3,2,0,1,3][j%8]]
      const material=new THREE.ShaderMaterial({uniforms:{a:{value:new THREE.Color(a)},b:{value:new THREE.Color(b)},visibility:{value:0}},vertexShader,fragmentShader,transparent:true,depthWrite:false,side:THREE.FrontSide})
      const mesh=new THREE.Mesh(geom,material);mesh.renderOrder=2;root.add(mesh);matrices.push(mesh)
    }
    root.iceHearts=matrices
  }
  function lift(t,rig,eng,alpha,{talk}){
    if(!rig.heartBaseRoot.iceHearts||RENDER_PASS==='glow')return
    const camZ=eng.camera.position.z
    const origin=rig.heartBaseRoot.position
    for(const [j,m] of rig.heartBaseRoot.iceHearts.entries()){
      const seed=j*2.39996323
      const near=.5+.5*Math.sin(seed*1.33+1.76)
      const timer=t*(.52+.17*near)+j*.6319
      let p=timer-Math.floor(timer), energy=1
      if(j>=9){
        // 只在事件时增加近景粒子。关掉点赞的分镜不创建任何网格。
        energy=0
        for(const [at,,power] of events){
          const q=(t-at-.052*(j-9))/(1.05+.19*near)
          if(q>=0&&q<1){p=q;energy=power}
        }
      }
      const z=(near-.47)*246+31*Math.sin(seed+3*p)
      const scale=(camZ-z)/camZ
      const x=Math.sin(seed*5.1)*16+Math.sin(p*5+seed)*(12+p*22)+Math.cos(seed)*p*17
      const y=43+205*(1-Math.pow(1-p,1.22))
      const appear=ramp(p/.17)*(1-ramp((p-.61)/.39))
      const opacity=energy*appear*(.56+.37*near)*alpha
      m.visible=opacity>.005
      if(!m.visible)continue
      m.position.set((origin.x+x)*scale-origin.x,(origin.y+y)*scale-origin.y,z)
      m.scale.setScalar((.27+.182*near)*(.76+.24*appear)*(.99+.06*talk))
      m.rotation.set(-.18+.32*Math.sin(p*4+seed),-.33+.58*Math.sin(seed+p*4.6),.42*Math.cos(seed-p*5))
      m.material.uniforms.visibility.value=opacity
    }
  }
  return {state,init,lift}
})()
