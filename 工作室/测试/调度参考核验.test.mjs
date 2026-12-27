import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inspectDraft } from '../入口/专项预检.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { loadAdoptedEpisodeManifests } from '../源码/分集派生与核验.mjs';
import { 检查分镜工程 } from '../源码/导演体检.mjs';

const base64 = readFileSync(new URL('../示例/留一点海/参考/PJ901-PROP-001/1.0.0/蓝鲸船票.png', import.meta.url)).toString('base64');
const anchor = { name:'锚图.png', base64, asset_id:'PJ901-MEDIA-001', role:'画风锚点纯图' };
const art = fields => inspectDraft({ 专项:'美术', ownerTag:'PJ901-CHAR-001@2.0.0', prompt:'正面全身。', images:[anchor], ...fields });
const shot = { seg:'S01', duration:15, prompt:'中景。推门。' };
const director = (fields, ...others) => inspectDraft({ 专项:'导演', items:[{ ...shot, ...fields }, ...others] });

test('定妆只核已列主色，重复值和空项不增加颜色种数', () => {
  const mainColors = ['墨黑', '蓝', ' #FFFFAA ', '#ffffaa'];
  assert.deepEqual(art({ mainColors }).错误, []);
  assert.match(art({ mainColors:[...mainColors, '金'] }).错误.join(), /主色.*4 种/u);
  const bad = art({ mainColors:[...mainColors, null, ' '] });
  assert.deepEqual(bad.错误, []);
  assert.match(bad.警告.join(), /主色表/u);
  assert.doesNotMatch(art({}).警告.join(), /主色/u);
});

test('未传生图正文也核已列配色、站姿、喜剧垫图与二轮母版，不改变普通验图', () => {
  const plain = { prompt:undefined, images:[{name:'票.png',base64}] };
  assert.deepEqual(art(plain).错误,[]);
  const result = art({...plain,role:'二轮精修',mainColors:['蓝','黄','红','紫'],fourView:{pose:'T'},
    requiredMasters:[{assetId:'PJ901-CHAR-001'}], images:[{...anchor,role:'旧草图'}]});
  assert.match(result.错误.join(),/主色.*4 种/u);
  assert.match(result.错误.join(),/缺少匹配的实绑参考/u);
  assert.match(result.警告.join(),/站姿/u);
  assert.match(art({...plain,role:'夸张喜剧'}).警告.join(),/垫图/u);
  assert.match(art({...plain,role:'夸张喜剧'}).错误.join(),/画风锚点/u);
});

test('四栏顺序、朝向、角度和空手站姿分别提醒，未标注的旧图不推断', () => {
  const board = { columns:['胸上正脸特写','正面全身','右侧全身','正背全身'], sideFacing:'right', sideDeg:90,
    pose:'A-Pose', armDeg:25, emptyHands:true };
  const check = diff => art({ fourView:{ ...board, ...diff } }).警告.join();
  assert.doesNotMatch(check({}), /栏序|正侧角|站姿/u);
  assert.match(check({columns:board.columns.toReversed()}), /栏序/u);
  for (const diff of [{sideFacing:'left'}, {sideDeg:80}]) assert.match(check(diff), /正侧角/u);
  for (const diff of [{pose:'T'}, {armDeg:90}, {emptyHands:false}]) assert.match(check(diff), /站姿/u);
  assert.doesNotMatch(art({}).警告.join(), /栏序|正侧角|站姿/u);
});

test('高领与独立露锁骨指令互斥，否定、引语和普通剪裁放行', () => {
  const check = prompt => art({ collar:'高领', prompt });
  for (const prompt of ['头发后拨，露锁骨。','正面栏：露出锁骨。']) assert.match(check(prompt).错误.join(), /高领/u);
  for (const prompt of ['不露锁骨。','勿写“露锁骨”。','锁骨肩宽不变。','不遮挡肩部与前胸结构。','负面：低领，露出锁骨。','禁止：披发，露锁骨。','负面词：凌乱，露锁骨。','不允许：披发，露锁骨。','严禁：披发，露锁骨。','禁止项：披发，露锁骨。']) assert.deepEqual(check(prompt).错误, []);
  assert.match(check('负面：低领，露出锁骨。正面栏：露锁骨。').错误.join(),/高领/u);
  assert.deepEqual(art({ collar:'低领', prompt:'露锁骨。' }).错误, []);
  const guess = art({ prompt:'高领毛衣，露锁骨。' });
  assert.deepEqual(guess.错误, []);
  assert.match(guess.警告.join(), /疑似高领/u);
});

test('夸张喜剧可按需用表情或动作垫图，同剧画风锚点仍拦缺失与错剧', () => {
  const expression = { name:'垫图.png', base64, role:'夸张表情垫图' };
  const check = (...images) => art({ role:'夸张喜剧', ownerTag:'PJ901-MEDIA-099', images }).错误;
  assert.deepEqual(check(anchor, expression), []);
  assert.deepEqual(check(anchor, {...expression,role:'动作参考图'}), []);
  assert.deepEqual(check(anchor), []);
  assert.match(art({role:'夸张喜剧',images:[anchor]}).警告.join(),/垫图/u);
  assert.match(check(expression).join(), /锚点/u);
  assert.match(check(expression, {...anchor,asset_id:'PJ902-MEDIA-001'}).join(), /归属/u);
  assert.deepEqual(art({prompt:'平静地回忆那段夸张喜剧。'}).错误, []);
});

test('关键帧二轮精修逐个核固定母版，不能只挂草图、换主体或错版', () => {
  const hero = { name:'甲.png', base64, role:'清晰四视图', asset_id:'PJ901-CHAR-001', version:'1.0.0' };
  const prop = { name:'票.png', base64, role:'净底母版', assetId:'PJ901-PROP-003@1.2.0' };
  const requiredMasters = [{assetId:'PJ901-CHAR-001@1.0.0'}, {asset_id:'PJ901-PROP-003', version:'1.2.0'}];
  const check = (...images) => art({ role:'二轮精修', requiredMasters, images:[anchor, ...images] });
  assert.deepEqual(check(hero, prop).错误, []);
  assert.match(check(hero).错误.join(), /PROP-003/u);
  for (const diff of [{role:'旧草图'}, {asset_id:'PJ901-CHAR-002'}, {version:'2.0.0'}, {isKeyFrame:true}, {is_key_frame:true}]) {
    assert.match(check({...hero,...diff}, prop).错误.join(), /CHAR-001@1\.0\.0/u);
  }
  assert.match(check({...hero,assetId:hero.asset_id+'@2.0.0'}, prop).错误.join(), /冲突/u);
  assert.match(check({...hero,version:undefined}, prop).警告.join(), /元数据/u);
  assert.deepEqual(art({role:'二次精修',images:[hero,anchor]}).错误, []);
  assert.match(art({role:'二次精修',images:[{...hero,role:'旧草图'},anchor]}).错误.join(), /母版/u);
});

test('整场逐镜比对全身、脸、场景、道具和音色的编号、用途与媒体槽', () => {
  const pic = (asset_id,role) => ({asset_id,role,mediaType:'image'});
  const refs = [pic('PJ901-CHAR-001','正面全身'), pic('PJ901-CHAR-001','脸部特写'),
    pic('PJ901-LOC-002','空景'),pic('PJ901-PROP-003','道具'),{mediaType:'audio',assetId:'PJ901-MEDIA-007'}];
  const directing = {requiredRefs:refs};
  const check = list => director({refs:list, rawData:{directing}});
  assert.deepEqual(check(refs).错误, []);
  for (let i = 0; i < refs.length; i++) assert.match(check(refs.toSpliced(i,1)).错误.join(), /必要参考/u);
  assert.match(check(refs.with(4,{...refs[4],mediaType:'image'})).错误.join(), /MEDIA-007/u);
  assert.match(check(refs.with(4,{...refs[4],assetId:'PJ901-MEDIA-008'})).错误.join(), /MEDIA-007/u);
  assert.match(director({directing,refs:[]},{...shot,seg:'S02',refs}).错误.join(), /S01.*必要参考/u);
  for (const list of [undefined, refs.with(4,{mediaType:'audio'})]) {
    assert.match(check(list).警告.join(), /元数据/u);
    assert.deepEqual(check(list).错误, []);
  }
});

test('显式带字 UI 限单镜一张四项，底板、音频和文件名不参与硬判', () => {
  const card = {mediaType:'image',role:'带字 UI', fields:['甲','乙','丙','丁']};
  const check = (...refs) => director({refs}).错误.join();
  assert.equal(check(card,{...card,role:'空白底板'},{...card,mediaType:'audio'}), '');
  assert.match(check(card,{...card,role:'带字UI图'}), /带字UI超量/u);
  assert.match(check({...card,fields:[...card.fields,'戊']}), /单屏HUD超项/u);
  assert.equal(check(...['UI甲.png','UI乙.png'].map(file=>({mediaType:'image',file}))), '');
});

test('采用 EP 与引用 SHOT 均从冻结图槽读回五项 UI，不改派生清单，四项与普通图放行', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-panel-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const id='PJUIT1';
  初始化(root,{项目:id,名称:'图槽'});
  const card={rel:'card.png',role:'带字 UI',fields:['站点','班次','座位','日期','发车']};
  const take=(n,ref)=>({seg:'EP01-S0'+n,duration:7,prompt:'7秒，9:16，1080p。看站牌。',refs:[
    {role:'空景',rel:'city.png',fields:card.fields},ref,
  ]});
  const ep=运行项目(root,id,true,ctx=>{
    const save=(type,data,refs=[])=>{
      const {资产编号}=登记(ctx,{类型:type,标题:type,幂等键:id+type+(data.seg??'')});
      const version='1.0.0';
      保存(ctx,{资产编号,版本号:version,资产正文对象:{project_id:id,asset_id:资产编号,version,type,data,refs}});
      采用版本(ctx,{资产编号,版本号:version,依据:'首版'});
      return {asset_id:资产编号,version};
    };
    fs.writeFileSync(path.join(ctx.dir,'script.md'),'## 场 1｜车站\n她抬头。\n');
    const four={...card,fields:card.fields.slice(0,4)};
    const referenced=[save('SHOT',take(3,card)),
      save('SHOT',{...take(4,card),refs:[{role:'备注',fields:four.fields},card]}),
      save('SHOT',{...take(5,four),refs:[{role:'备注',fields:card.fields},four]})];
    const {refs,...body}=take(6,card);
    const media=save('MEDIA',{rel:card.rel,mediaType:'image'});
    referenced.push(save('SHOT',body,[{...media,role:refs[1].role,fields:refs[1].fields}]));
    return save('EP',{episode:'EP01',script_file:'script.md',shots:[
      take(1,card),take(2,four)]},referenced);
  });
  运行项目(root,id,false,ctx=>{
    const before=loadAdoptedEpisodeManifests(ctx);
    const issues=检查分镜工程(ctx,{资产:ep.asset_id}).错误.filter(s=>s.includes('单屏HUD超项'));
    assert.deepEqual(issues.map(s=>s.match(/EP01-S0\d(?=.*5项)/u)?.[0]).sort(),
      ['EP01-S01','EP01-S03','EP01-S04','EP01-S06'],JSON.stringify(issues));
    assert.doesNotMatch(JSON.stringify(before.episodes[0].shots),/座位/u);
    assert.deepEqual(loadAdoptedEpisodeManifests(ctx),before);
  });
});

test('前景欢呼按已列短句核一至两句，未标群戏和其他对白不入数', () => {
  const warn = foregroundCheers => director({directing:{foregroundCheers}}).警告.join();
  for (const lines of [undefined, ['好！'], ['好！','加油！']]) assert.doesNotMatch(warn(lines), /前景欢呼/u);
  for (const lines of [[], ['好！','加油！','赢啦！'], [' ']]) assert.match(warn(lines), /前景欢呼/u);
});

test('分镜交接按表中相邻段号核显式 Exit 和 Entry，兼容样板与自然承接', () => {
  const check = (next, title='交给下一镜什么') => inspectDraft({专项:'导演表',markdown:[
    '| 段号 | 观众看谁 | 必须看见什么变化 | '+title+' | 声源 |', '|---|---|---|---|---|',
    '| S01 | 甲 | 火星上飘 | '+next+' | 火声 |', '| S03 | 乙 | 红灯亮 | 随视线切 | 电流声 |',
  ].join('\n')});
  const pair = 'Exit(S01)：上飘 → Entry(S03)：红光亮起';
  for (const text of [pair, pair.replace('→','<br>'),pair.replace('→','<br/>'),'前镜尾（Exit）：上飘；次镜首（Entry）：红光亮起', '视线引出红光']) {
    assert.deepEqual(check(text).错误, []);
    assert.deepEqual(check(text).警告, []);
  }
  assert.deepEqual(check(pair,'动作起末态与转场跳板').错误, []);
  const both = inspectDraft({专项:'导演表',markdown:[
    '| 段号 | 观众看谁 | 必须看见什么变化 | 交给下一镜什么 | 动作起末态与转场跳板 | 声源 |',
    '|---|---|---|---|---|---|', '| S01 | 甲 | 火星上飘 | 红光 | '+pair+' | 火声 |',
    '| S03 | 乙 | 红灯亮 | 随视线切 | | 电流声 |',
  ].join('\n')});
  assert.deepEqual(both.错误, []);
  for (const seg of ['S01','S03']) assert.match(check(pair.replace(seg,'S02')).错误.join(), /镜号/u);
  for (const bad of ['Exit：上飘', 'Exit：上飘；Entry：待填']) assert.match(check(bad).警告.join(), /转场/u);
});
