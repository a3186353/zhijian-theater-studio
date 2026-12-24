import test from 'node:test';
import assert from 'node:assert/strict';
import { addOrbitDebuts, orbitCue, orbitPcm, usesOrbit, patchOrbitAudio } from '../源码/后期/星轨人物.mjs';
import { collectOpenFilmInlineOverlays } from '../源码/后期/字幕与叠层时窗.mjs';

const defaults = { charBadgeStyle: 'orbit-v4', hudStyle: 'clear-glass' };
const normalize = (opts = {}, fps = 24) => orbitCue({ name: '测试人物', start: 0, end: 2.5, ...opts }, {}, fps, 1920, 1080);

test('星轨仅接管已选用的项目人物标签，保留其他 HUD 和旧式模板', () => {
  assert.equal(usesOrbit({ type: 'char_badge' }, defaults), true);
  for (const type of ['live_hud','loc_badge','sys_bar','legacy_reference']) {
    assert.equal(usesOrbit({ type }, defaults), false);
  }
  assert.equal(usesOrbit({ type: 'char_badge' }, {}), false);
  assert.equal(usesOrbit({ type: 'char_badge',charBadgeStyle:'clear-glass' }, defaults), false);
});

test('星轨首秀按已标注时窗补挂，跳过画外音、复现和已有的手排标签', () => {
  const timeline = {
    shots: [{id:'a',hud:{type:'char_badge',name:'曹云飞'}}],
    debutCharacters: ['只列名单', {name:'曹云飞',shotId:'a'}, {name:'孔敏',shotId:'b',role:'试排'},
      {name:'孔敏',shotId:'c'}, {name:'播报',start:0,isOffscreenVoiceOnly:true},
      {name:'复现',start:1,isEpisodeDebut:false}, {name:'甲',start:0}],
  };
  const inline = collectOpenFilmInlineOverlays(timeline);
  assert.equal(addOrbitDebuts(inline,timeline,{}),inline);
  const result = addOrbitDebuts(inline,timeline,defaults);
  assert.equal(result.length,2);
  assert.deepEqual(result[1].cues.map(c => c.name),['孔敏','甲']);
  assert.equal(result[1].cues[0].anchorShotId,'b');
  assert.equal(addOrbitDebuts(result,timeline,defaults),result);
  assert.equal(inline.length,1);
});

test('星轨字数、左右留白和边缘限位，允许无身份及独立音量', () => {
  const left=normalize({name:'莉莉'}), right=normalize({name:'李冰儿',side:'right',role:'研究员'});
  assert.equal(left.role,'');
  assert.ok(left.x<right.x);
  const long=normalize({x:1930,y:-1000,scale:1.3});
  assert.ok(long.box.x+long.box.w<=1920 && long.box.y>=0);
  for(const options of [{sfxVolume:0},{muteDefaultSfx:true},{sfx:'external.wav'}])assert.ok(normalize(options).muted);
  assert.throws(()=>normalize({preset:'missing'}),/星轨场景/);
  assert.throws(()=>normalize({name:' '}),/必填/);
  assert.throws(()=>normalize({end:6.1}),/最长/);
  assert.throws(()=>normalize({start:1,end:0}),/时窗/);
  assert.deepEqual(patchOrbitAudio([], {hasAudio:true})(),['-map','0:a:0','-c:a','copy']);
});

function sourceWav(frames){
  const buf=Buffer.alloc(44+frames*12000);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);
  buf.writeUInt16LE(1,20);buf.writeUInt16LE(2,22);buf.writeUInt32LE(48000,24);
  buf.writeUInt32LE(288000,28);buf.writeUInt16LE(6,32);buf.writeUInt16LE(24,34);
  buf.write('data',36);buf.writeUInt32LE(buf.length-44,40);
  buf.writeIntLE(-12345,44+1400*6,3);buf.writeIntLE(22345,buf.length-12000-900*6+3,3);
  return buf;
}
test('星轨五款基准时长精确复用原采样，延长仅加停留段，结尾无漂移', () => {
  for(const [preset,frames,out] of [['frost',63,20],['home',37,11],['family',56,18],['lily',71,20],['bing',63,20]]){
    const src=sourceWav(frames), c=normalize({preset,end:frames/24});
    assert.equal(c.out,out);
    assert.deepEqual(Buffer.from(orbitPcm(src,c,24)),src);
    const data=Buffer.from(orbitPcm(src,normalize({preset,end:5}),24));
    assert.equal(data.length,44+120*12000);
    assert.equal(data.readIntLE(44+1400*6,3),-12345);
    assert.equal(data.readIntLE(data.length-12000-900*6+3,3),22345);
    assert.ok(data.subarray(44+30*12000,44+90*12000).every(v=>v===0));
  }
});
test('星轨短镜头与异帧率仍匹配视频帧长，样本边界正确', () => {
  for(const fps of [24,25,30,60]){
    const cue=normalize({preset:'frost',end:1.5},fps);
    const buf=Buffer.from(orbitPcm(sourceWav(63),cue,fps));
    assert.equal(buf.length,44+Math.round(cue.to*48000/fps)*6);
    assert.equal(buf.readUInt32LE(40),buf.length-44);
    assert.ok(buf.subarray(-Math.floor(48000/fps)*6).every(v=>v===0));
    assert.ok(cue.out < cue.to/2 && cue.rate>0);
  }
  assert.throws(()=>orbitPcm(Buffer.alloc(88),normalize(),24),/格式/);
});
