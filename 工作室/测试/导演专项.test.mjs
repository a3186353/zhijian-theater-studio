import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本, 精确版本 } from '../源码/资产.mjs';
import { compileDualPlatformPrompts, loadAdoptedEpisodeManifests } from '../源码/分集派生与核验.mjs';
import {
  analyzeShotDirectingRisks, reconcileScriptWithStoryboard, auditStoryboardDirecting, auditSequenceDirecting,
  loadAdoptedEpStoryboardItems, 检查分镜工程,
} from '../源码/导演体检.mjs';

const line = '**林岚〔开口〕**　把船票留给我。';
const line2 = '**陈海〔开口〕**　明早就走。';
const script = (...lines) => ['## 场 1', ...lines].join('\n');
const item = (prompt, refs = [], opt = {}) => ({ seg: 'S01', duration: 6, sourceKind: 'txt_dir', prompt, refs, ...opt });
const audio = (num, opts = {}) => ({ mediaType: 'audio', tag: '@音频' + num, uri: 'hogi://audio/' + num, ...opts });
const image = { mediaType: 'image', tag: '{{ref 1}}' };
const dialogue = '林岚以 @音频1 [画内开口]：“把船票留给我。”\n陈海以 @音频2 [画内开口]：“明早就走。”';
const pair = (prompt, refs, opt) => reconcileScriptWithStoryboard(script(line, line2), [item(prompt, refs, opt)]);
const errors = (prompt, refs) => analyzeShotDirectingRisks(item(prompt, refs)).errors.join('\n');

test('导演：近景吃重口型以 30 度为界，面部角度不混用机位和对白数字', () => {
  const scan = (angle, mode = '画内开口', words = '天亮之前一定要赶到码头。') =>
    analyzeShotDirectingRisks(item(angle + '，林岚以 @音频1 [' + mode + ']：“' + words + '”', [audio(1)])).warnings.join(' ');
  const risk = /吃重口型角度防崩/u;
  for (const angle of ['近景，31°侧脸', '固定特写，微侧３１度', '近景，31°微侧', '近景，脸部偏转30.5度', '近景，90度正侧脸']) {
    assert.match(scan(angle), risk, angle);
  }
  for (const angle of ['近景，30°侧脸', '近景，微侧30度', '近景，机位右移31度', '近景，12.45度侧脸',
    '远景，31°侧脸', '过肩近景，31°侧脸', '特写，90°正侧脸剪影', '特写，90°剪影，纯背影',
    '近景，避免45度侧脸，转正', '近景，侧脸不超过30度', '近景，面部偏转≤30°']) {
    assert.doesNotMatch(scan(angle), risk, angle);
  }
  assert.doesNotMatch(scan('近景，31°侧脸', '闭口心声'), risk);
  assert.doesNotMatch(scan('近景，31°侧脸', '画内开口', '等我。'), risk);
  assert.doesNotMatch(scan('近景，正脸', '画内开口', '帮我把31°侧脸的照片拿来。'), risk);
});

test('导演：角色图四张上限只提醒明确单人近景或双人对手戏，按实绑图槽计', () => {
  const chars = ['林岚_脸部特写', '林岚_正面全身', '林岚_背面全身', '陈海_侧面全身', '陈海_脸部特写']
    .map((stem, i) => ({ mediaType: 'image', tag: '@图片' + (i + 1), rel: '03_资产/角色定妆/' + stem + '.png' }));
  const scan = (prompt, refs = chars) => analyzeShotDirectingRisks(item(prompt, refs));
  for (const prompt of ['单人近景，林岚回头。', '双人对手戏。林岚和陈海擦肩而过。']) {
    const result = scan(prompt);
    assert.match(result.warnings.join(' '), /角色图超量.*S01.*5/u);
    assert.deepEqual(result.errors, []);
  }
  const others = [audio(1, { role: '角色图' }), { mediaType: 'image', rel: '船票.png' },
    { mediaType: 'image', role: '首帧', rel: chars[4].rel }, { mediaType: 'image', role: '画风锚点' }];
  assert.doesNotMatch(scan('双人对手戏。', [...chars.slice(0, 4), ...others]).warnings.join(' '), /角色图超量/u);
  for (const text of ['三人同框的群戏。', '近景，林岚回头。', '林岚说：“双人对手戏。”', '先拍单人近景，随后三人同框。']) {
    assert.doesNotMatch(scan(text).warnings.join(' '), /角色图超量/u, text);
  }
});

test('导演：明确不拍死兽时才提示实绑活兽母版，排除否定、引文及非图片', () => {
  const live = { mediaType: 'image', tag: '@图片1', rel: '03_资产/角色定妆/山羊_活兽母版.png' };
  const scan = (prompt, ref = live) => analyzeShotDirectingRisks(item(prompt, [ref])).warnings.join(' ');
  assert.match(scan('纯近景操作，不拍死兽。'), /活兽母版待核.*S01.*@图片1/u);
  assert.match(scan('死兽不出镜。', { ...live, role: '活兽母版', rel: 'goat.png' }), /活兽母版待核/u);
  for (const prompt of ['林岚低声说：“死兽不出镜。”', '拍山羊站起。', '并非不拍死兽。', '并非 不拍死兽。', '死兽不出镜时换机位。']) {
    assert.doesNotMatch(scan(prompt), /活兽母版待核/u, prompt);
  }
  for (const ref of [{ ...live, mediaType: 'audio' }, { ...live, rel: '活兽母版/山羊_闭眼.png' },
    { ...live, rel: '山羊_非活兽母版.png' }, { ...live, role: '首帧' }]) {
    assert.doesNotMatch(scan('不拍死兽。', ref), /活兽母版待核/u);
  }
});

test('导演：变体槽号同样核音色类型，否定与台词除外', () => {
  for (const [slot,mediaType] of [['@图片 1','image'],['＠图片１','image'],['＠视频　１','video'],['｛｛ref １｝｝','image']]) {
    const refs = [{ mediaType }];
    const use = '参考 ' + slot + ' 的音色。';
    assert.match(errors(use, refs), /音色槽类型错配P0/u, slot);
    assert.doesNotMatch(errors('禁止' + use, refs), /音色槽类型错配P0/u, slot);
    assert.doesNotMatch(errors('林岚说：“' + use + '”', refs), /音色槽类型错配P0/u, slot);
  }
});

test('导演：变体槽号在静音声明和角色声线核销中一致', () => {
  for (const slot of ['＠音频１', '@音频 1', '＠音频　１']) {
    const prompt = dialogue.replaceAll(/@音频[12]/gu, slot);
    assert.match(errors('全程无人声。' + prompt, [audio(1)]), /直出人声与静音冲突P0/u, slot);
    assert.match(pair(prompt, [audio(1)]).voiceBindingErrors.join(' '), /同源音色冲突P0/u, slot);
  }
});

test('导演：参考段的独立标题注解仅在明确声明仅供参考时排除', () => {
  const start = '【参考素材职责】\n【稳步收尾】';
  assert.doesNotMatch(errors(start + '仅供参考。\n【时间线与动作】\n她停住。'), /拆拍标题泄露/u);
  assert.match(errors(start + '仅供参考。她停住。'), /拆拍标题泄露/u);
  assert.match(errors(start + '仅供参考。\n【时间线与动作】\n【稳步收尾】她停住。'), /拆拍标题泄露/u);
});

test('导演：带时间的自然动作句和独立拆拍标题分开判定', () => {
  for (const sep of ['｜', '|', '：']) {
    assert.doesNotMatch(errors('0–2s' + sep + '惯性滑退。脚跟停住。'), /拆拍标题/u);
  }
  assert.match(errors('0–2s｜惯性滑退\n脚跟停住。'), /拆拍标题泄露P0/u);
  assert.match(errors('脚跟停住。【稳步收尾】镜头推近。'), /拆拍标题泄露P0/u);
});

test('导演：允许视觉尾签后接独立声音段，后续动作仍校验', () => {
  const scan = prompt => analyzeShotDirectingRisks(item(prompt, [], { channel: 'oiioii_magi2' })).warnings.join('\n');
  const body = '一镜到底。One continuous camera move, no cuts.';
  assert.doesNotMatch(scan(body + '\n【声音】\n衣角轻响。'), /连续镜尾签/u);
  assert.match(scan(body + '\n【声音】衣角轻响。\n【动作】船开了。'), /连续镜尾签/u);
});

test('导演：明确禁止硬切仍属连续镜，实际切镜时退出检查', () => {
  const scan = prompt => analyzeShotDirectingRisks(item(prompt, [], { channel: 'oiioii_happywan' })).warnings.join('\n');
  for (const neg of ['禁止硬切', '不切镜', '禁止反打']) assert.match(scan('一镜到底，' + neg + '。'), /连续镜尾签/u);
  assert.doesNotMatch(scan('一镜到底。随后硬切至海边。'), /连续镜尾签/u);
});

test('导演：拆拍标题只拦正文中的明确结构，排除自然动作、台词与参考说明', () => {
  for (const label of ['起势预载', '蓄势定重', '启动推进', '节奏顿停', '命中交锋', '受力瞬爆', '惯性滑退', '稳步收尾']) {
    assert.match(errors('【' + label + '】脚跟踩实。'), /拆拍标题泄露P0/u, label);
  }
  for (const text of ['0–2s｜起势预载：脚跟踩实。', '【2–3秒｜节奏顿停】两人停下。', '### 稳步收尾', '第2拍 **启动推进**：抬手。', '0.5–2s｜起势预载']) {
    assert.match(errors(text), /拆拍标题泄露P0/u, text);
  }
  for (const text of [
    '林岚强调方向，趁空当转身，双脚顺着惯性滑退。', '惯性滑退半步，随即站稳。', '手册封面写着【稳步收尾】。',
    '惯性滑退。脚跟停住。', '0–2s：惯性滑退。', '林岚抬手。稳步收尾。',
    '林岚低声说：“【起势预载】是这页的标题。”', '林岚低声说：‘【稳步收尾】。’',
    '【参考素材职责】\n@图片1 提供【蓄势定重】姿态。\n【时间线与动作】\n0–6s 林岚抬手。',
  ]) assert.doesNotMatch(errors(text), /拆拍标题泄露/u, text);
});

test('导演：连续镜尾签只核明确声明的适用通道，正文中间和台词中的尾签无效', () => {
  const scan = (text, channel = 'oiioii_happywan') => analyzeShotDirectingRisks(item('6 秒，9:16，1080p。\n' + text, [], { channel })).warnings.join('\n');
  const locked = 'Locked-off tripod shot, no cuts.';
  const moving = 'One continuous camera move, no cuts.';
  assert.match(scan('固定机位，一镜到底。'), /连续镜尾签.*Locked-off/u);
  assert.match(scan('一镜到底。' + locked + ' 门开了。'), /连续镜尾签/u);
  assert.match(scan('单一长镜头。林岚说：“' + moving + '”'), /连续镜尾签/u);
  assert.match(scan('固定机位，一镜到底。' + moving), /连续镜尾签.*Locked-off/u);
  assert.match(scan('镜型：一镜到底。镜尾留0.2秒余势。' + locked), /连续镜余势不足/u);
  assert.match(scan('镜尾留0.2秒余势。' + locked), /连续镜余势不足/u);
  assert.match(scan('一镜到底。', 'oiioii_magi2'), /连续镜尾签/u);
  for (const text of ['固定机位，一镜到底。' + locked, '一镜到底，镜头缓推。' + moving,
    '固定机位。', '林岚说：“一镜到底。”', '改用反打，不用一镜到底。', '一镜到底。硬切至门外。']) {
    assert.doesNotMatch(scan(text), /连续镜尾签/u, text);
  }
  for (const channel of ['toonflow_seedance25', 'standalone_txt', '']) assert.doesNotMatch(scan('一镜到底。', channel), /连续镜尾签/u);
});

test('导演：连续镜余势只核明确时长与动作终点，半秒达标，不从声音或整镜时长猜动作', () => {
  const scan = (body, duration = 6) => analyzeShotDirectingRisks(item('一镜到底。\n' + body + '\nLocked-off tripod shot, no cuts.', [],
    { duration, channel: 'oiioii_happywan' })).warnings.join('\n');
  for (const body of ['5.6–6s：余势，衣角落下。', '０秒至５．６秒：主动作结束。', '镜尾留0.4秒余势。']) {
    assert.match(scan(body), /连续镜余势.*0\.4/u, body);
  }
  for (const body of ['5.5–6s：余势。', '0–5.5s：动作结束。', '镜尾留0.5秒余势。', '0–6s：衣角落下。',
    '林岚说：“镜尾留0.1秒余势。”', '【声音】\n5.9–6s：余势。', '0–0.3s：余势。\n0.3–6s：抬头。']) {
    assert.doesNotMatch(scan(body), /连续镜余势/u, body);
  }
  assert.doesNotMatch(scan('19.9–20s：余势。', 20), /连续镜余势/u);
});

test('导演：刚体接触只校验明示镜型，精确到 3 和 5 秒，不额外限制一般镜头', () => {
  const refs = ['首帧', '尾帧'].map((role, i) => ({ ...image, tag: '@图片' + (i + 1), role }));
  const inspect = (duration, extra) => analyzeShotDirectingRisks(item(duration + '秒，9:16，1080p。对照 @图片1 与 @图片2。', refs,
    { duration, channel: 'oiioii_happywan', ...extra }));
  for (const duration of [2.99, 5.01, 18]) {
    const report = inspect(duration, { contentProfile: '刚体接触' });
    assert.match(report.warnings.join(' '), /刚体接触时长提醒.*S01.*3.*5/u);
    assert.doesNotMatch(report.errors.join(' '), /刚体接触时长/u);
  }
  for (const duration of [3, 4, 5]) {
    const report = inspect(duration, { rawData: { 拍摄重点: '刚体接触' } });
    assert.deepEqual(report.errors, []);
  }
  for (const contentProfile of [undefined, '精确分镜', '复杂空间调度', '长段连戏']) {
    const report = inspect(18, { contentProfile, title: '刚体接触前的走位', prompt: '她说：“刚体接触。”', refs: [] });
    assert.doesNotMatch([...report.errors, ...report.warnings].join(' '), /刚体接触时长|刚体首尾帧/u);
  }
});

test('导演：空拍摄重点不能遮住底层刚体接触，明确重点仍优先', () => {
  const inspect = (contentProfile, duration) => analyzeShotDirectingRisks(item('杯沿相碰。', [], {
    duration, contentProfile, 拍摄重点: ' ', rawData: { contentProfile: null, 拍摄重点: '刚体接触' },
  }));
  for (const value of ['', '   ', false]) assert.match(inspect(value, 10).warnings.join(' '), /刚体接触时长提醒/u);
  for (const duration of [null, '6s']) assert.match(inspect('', duration).warnings.join(' '), /刚体接触时长待核/u);
  assert.doesNotMatch(inspect('长段连戏', 10).errors.join(' '), /刚体/u);
});

test('导演：刚体接触核对实绑图槽，不拿锚图和音频补足首尾帧，旧图职责不明只提醒', () => {
  const inspect = refs => analyzeShotDirectingRisks(item('两只瓷杯碰到一起。', refs, { duration: 4, rawData: { contentProfile: '刚体接触' } }));
  const first = { ...image, role: '首帧' }, last = { ...image, role: '尾帧', tag: '{{ref 2}}' };
  const anchor = { ...image, role: '画风锚点' };
  for (const refs of [[], [first], [first, audio(1, { role: '尾帧' })], [anchor, first], [first, { ...last, role: '首帧' }]]) {
    assert.match(inspect(refs).errors.join(' '), /刚体首尾帧P0.*S01.*尾帧/u);
  }
  assert.match(inspect([last]).errors.join(' '), /刚体首尾帧P0.*首帧/u);
  for (const refs of [[anchor, first, last], [last, first]]) {
    const r = inspect(refs);
    assert.doesNotMatch([...r.errors, ...r.warnings].join(' '), /刚体首尾帧/u);
  }
  for (const refs of [[image, { ...image, tag: '{{ref 2}}' }], [first, { mediaType: 'image' }]]) {
    const r = inspect(refs);
    assert.doesNotMatch(r.errors.join(' '), /刚体首尾帧/u);
    assert.match(r.warnings.join(' '), /刚体首尾帧待核/u);
  }
});

test('导演：采用 EP 读回刚体接触的拍摄重点和参考职责，定位缺帧镜号', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-contact-ep-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'PJRC01';
  初始化(root, { 项目: id, 名称: '接触镜读回' });
  const epId = 运行项目(root, id, true, ctx => {
    const { 资产编号 } = 登记(ctx, { 类型: 'EP', 标题: 'EP01', 幂等键: id });
    const refs = ['首帧', '尾帧'].map((role, i) => ({ mediaType: 'image', rel: 'frame' + i + '.png', role }));
    const shot = { duration: 4, prompt: '4秒，9:16，1080p。杯沿相碰。', refs };
    fs.writeFileSync(path.join(ctx.dir, 'script.md'), '## 场 1｜渡口\n杯沿相碰。\n');
    保存(ctx, { 资产编号, 版本号: '1.0.0', 资产正文对象: {
      project_id: id, asset_id: 资产编号, version: '1.0.0', type: 'EP', refs: [],
      data: { episode: 'EP01', script_file: 'script.md', shots: [
        { ...shot, seg: 'EP01-S01', 拍摄重点: '刚体接触' },
        { ...shot, seg: 'EP01-S02', contentProfile: '刚体接触', refs: [refs[1]] },
        { ...shot, seg: 'EP01-S03', contentProfile: '长段连戏', duration: 18, prompt: '18秒，9:16，1080p。她走出门。', refs: [] },
        { ...shot, seg: 'EP01-S04', prompt: '4秒，9:16，1080p。双人对手戏，林岚转身。', refs:
          Array.from({ length: 5 }, (_, i) => ({ rel: 'img' + i + '.png', role: '角色图' })) },
        { ...shot, seg: 'EP01-S05', prompt: '4秒，9:16，1080p。死兽不出镜。', refs: [{ rel: 'goat.png', role: '活兽母版' }] },
      ] },
    } });
    采用版本(ctx, { 资产编号, 版本号: '1.0.0', 依据: '采用' });
    return 资产编号;
  });
  运行项目(root, id, false, ctx => {
    const report = 检查分镜工程(ctx, { 资产: epId });
    const failures = report.错误.filter(s => s.includes('刚体'));
    assert.equal(failures.length, 1, JSON.stringify(report.错误));
    assert.match(failures[0], /刚体首尾帧P0.*EP01-S02.*首帧/u);
    assert.doesNotMatch(report.警告.join(' '), /刚体首尾帧待核/u);
    assert.match(report.警告.join(' '), /角色图超量待核.*EP01-S04/u);
    assert.match(report.警告.join(' '), /活兽母版待核.*EP01-S05/u);
  });
});

test('导演：采用 EP 体检只读冻结版 HUD，不污染派生清单，兼容内嵌镜与引用 SHOT', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-director-ep-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'PJHUD1';
  初始化(root, { 项目: id, 名称: '分镜读回' });
  const tooMany = { fields: ['称呼', '职业', '地点', '余额', '任务'], start: 1, end: 7 };
  const tooLong = [{ fields: ['名称'], start: 1, end: 7.01 }];
  const directing = { subjectId: 'watch', shotSize: 'MS', angleDeg: 20, cameraMove: 'TRACK' };
  const shot = { duration: 8, prompt: '8秒，9:16，1080p。晨光落在表盘。', refs: [] };
  const epId = 运行项目(root, id, true, ctx => {
    const freeze = (type, title, data, refs = []) => {
      const { 资产编号 } = 登记(ctx, { 类型: type, 标题: title, 幂等键: id + type });
      const body = { project_id: id, asset_id: 资产编号, version: '1.0.0', type, data, refs };
      保存(ctx, { 资产编号, 版本号: body.version, 资产正文对象: body });
      采用版本(ctx, { 资产编号, 版本号: body.version, 依据: '首版' });
      return { asset_id: 资产编号, version: body.version };
    };
    fs.writeFileSync(path.join(ctx.dir, 'script.md'), '## 场 1｜渡口\n晨光落在表盘。\n');
    const ref = freeze('SHOT', 'EP01-S03', { ...shot, seg: 'EP01-S03', hud: tooLong, directing, editSec: 3.25 });
    const ep = freeze('EP', 'EP01', {
      episode: 'EP01', script_file: 'script.md',
      shots: [{ ...shot, seg: 'EP01-S01' }, { ...shot, 镜号: 'EP01-S02', hud: tooMany, directing, editSec: 2.5 }],
    }, [ref]);
    return ep.asset_id;
  });
  运行项目(root, id, false, ctx => {
    const before = loadAdoptedEpisodeManifests(ctx);
    const hash = 精确版本(ctx, epId, '1.0.0').清单SHA256;
    const loaded = loadAdoptedEpStoryboardItems(ctx, { assetId: epId });
    const report = 检查分镜工程(ctx, { 资产: epId });
    const issues = report.错误.filter(s => s.includes('单屏HUD'));
    assert.equal(issues.length, 2, JSON.stringify(report.错误));
    assert.match(issues[0], /EP01-S02.*5项/);
    assert.match(issues[1], /EP01-S03.*6\.01秒/);
    assert.equal(Object.hasOwn(loaded.items[0].rawData, 'hud'), false);
    assert.deepEqual(loaded.items.map(it => it.rawData.hud), [undefined, tooMany, tooLong]);
    assert.deepEqual(loaded.items.map(it => it.rawData.directing), [undefined, directing, directing]);
    assert.deepEqual(loaded.items.map(it => it.rawData.editSec), [undefined, 2.5, 3.25]);
    assert.deepEqual(report.逐镜明细.map(it => it.editSec), [null, 2.5, 3.25]);
    assert.equal(report.统计.调度覆盖.planned, 2);
    assert.match(report.警告.join('\n'), /同主体跳切待核.*EP01-S02.*EP01-S03/u);
    assert.doesNotMatch(JSON.stringify(before.episodes[0].shots), /directing|angleDeg/u);
    assert.equal(精确版本(ctx, epId, '1.0.0').清单SHA256, hash);
    assert.deepEqual(loadAdoptedEpisodeManifests(ctx), before);
    assert.throws(() => loadAdoptedEpStoryboardItems(ctx, { assetId: epId, version: '1.0.1' }), /当前已采用版本/);
  });
});

test('导演：单屏 HUD 逐卡核 4/5 项与 6/6.01 秒，聚合报告定位原镜号', () => {
  const fields = ['称呼', '职业', '地点', '余额'];
  const window = { fields, start: 1.1, end: 7.1 };
  const shot = hud => item('镜头跟随旧怀表。', [], { duration: 12, hud });
  assert.deepEqual(analyzeShotDirectingRisks(shot([window, { ...window, start: 7.1, end: 12 }])).errors, []);
  const extra = { ...window, fields: [...fields, '任务'] };
  const long = { ...window, end: 7.11 };
  const report = auditStoryboardDirecting({ preloadedItems: [shot([extra, long])] });
  assert.equal(report.状态, 'blocked');
  const failures = report.错误.filter(s => /单屏HUD/u.test(s));
  assert.equal(failures.length, 2, report.错误.join('\n'));
  assert.match(failures[0], /S01.*第1.*5项/u);
  assert.match(failures[1], /S01.*第2.*6\.01秒/u);
  const raw = item('单卡', [], { rawData: { hud: { ...extra, end: 7.11 } } });
  assert.equal(analyzeShotDirectingRisks(raw).errors.filter(s => /单屏HUD/u.test(s)).length, 2);
  const overlap = analyzeShotDirectingRisks(shot([
    { fields: ['甲', '乙', '丙'], start: 0, end: 4 },
    { fields: ['丁', '戊', '己'], start: 1, end: 3 },
  ]));
  assert.match(overlap.errors.join('\n'), /单屏HUD超项P0.*重叠达6项/u);
  const nonArrayFields = analyzeShotDirectingRisks(shot({ fields: '甲,乙,丙', start: 0, end: 3 }));
  assert.match(nonArrayFields.warnings.join('\n'), /单屏HUD字段待核.*数组/u);
});

test('导演：单屏 HUD 不从镜长、弹幕条数、公共叠层和无效时窗推算超限', () => {
  const mixed = [
    { fields: ['姓名'], start: 1, end: null }, { fields: ['余额'] },
    { fields: ['甲', '乙', '丙', '丁', '  ', null] },
    { start: -1, end: 6 }, { start: 11, end: 2 },
    { type: 'live_hud', start: 0, end: 12, windows: [{ start: 0, end: 9, comments: [1, 2, 3, 4, 5] }] },
    { type: 'loc_badge', start: 0, end: 7 }, { type: 'sys_bar', start: 0, end: 10 },
  ];
  const r = analyzeShotDirectingRisks(item('单屏 HUD，12 秒镜头中一闪即逝。', [], { hud: mixed, duration: 12 }));
  assert.doesNotMatch(r.errors.join(' '), /单屏HUD/);
  assert.match(r.warnings.join(' '), /单屏HUD.*时窗/u);
});

test('导演：单屏 HUD 明确文字和片内 3D 平面代做只提醒核实，排除引文、禁止句和公播壳层', () => {
  const scan = p => analyzeShotDirectingRisks(item(p));
  const r = scan('单屏 HUD 显示 5 项，持续 6.01 秒。片内3D全息面板交给 OpenFilm 平面叠加。');
  assert.match(r.warnings.join(' '), /单屏HUD.*5项.*6\.01秒/u);
  assert.match(r.warnings.join(' '), /片内派工.*3D/u);
  assert.doesNotMatch(r.errors.join(' '), /单屏HUD|片内派工/u);
  for (const p of [
    '单屏 HUD 显示 4 项，持续 6 秒。私域 UI 由模型直出。平面公播壳层交给 OpenFilm 平面叠加。',
    '禁把私域UI交给后期平面叠加。不要让单屏HUD显示5项。',
    '她说：“单屏HUD显示5项。片内3D全息面板交给OpenFilm平面叠加。”',
    '【参考职责】\n@图片1 单屏HUD显示5项。\n【画面】\n她转身。',
  ]) assert.doesNotMatch(scan(p).warnings.join(' '), /单屏HUD|片内派工/u, p);
});

test('导演：全镜禁人声与实绑直出口播同时出现才拦，局部后配和引用不误拦', () => {
  const speak = '林岚以 @音频1 [画内开口]：“把船票留给我。”';
  const muted = '全程无人声。' + speak;
  assert.match(errors(muted, [audio(1)]), /直出人声与静音冲突P0.*S01/u);
  assert.match(errors('全程静音。系统以 {{ref 2}} [画外公告]：“请登船。”', [image, audio(1, { tag: '{{ref 2}}' })]), /直出人声与静音冲突P0/u);
  for (const sh of [
    item(muted, [image], { rawData: { audio_plan: 'zero_ref_post_tts', post_tts_reason: '局部补音' } }),
    item(muted, [audio(1)], { audioPlan: 'zero_ref_post_tts', postTtsReason: '局部补音' }),
    item('前2秒全程静音。' + speak, [audio(1)]),
    item('禁止全程无人声。' + speak, [audio(1)]),
    item('全程静音。后期补音：' + speak, [audio(1)]),
    item('全程静音。林岚以 @音频1 [画内开口]：「」', [audio(1)]),
    item('全程静音。林岚以 @音频1 [画内开口]：“……”', [audio(1)]),
    item('她说：“先听清楚。\n全程静音。”\n' + speak, [audio(1)]),
    item('林岚以 @音频1 [画内开口]：“注意。全程无人声。”', [audio(1)]),
    item('全程无人声。' + speak.replace('以', '禁止用'), [audio(1)]),
    item('【参考职责】\n@音频1 例句 [画内开口]：“请登船。”\n【画面】\n全程无人声。', [audio(1)]),
  ]) assert.doesNotMatch(analyzeShotDirectingRisks(sh).errors.join(' '), /直出人声与静音冲突P0/u, sh.prompt);
});

test('导演：省略主语的开口、心声与朝向短语不能算作显式人名', () => {
  for (const prefix of ['开口喊', '她心里说', '抬眼朝闸内开口喊', '朝门外开口喊', '开口逐字喊', '抬眼朝闸内喊', '张口喊', '低声说', '朝门外高声喊']) {
    const result = reconcileScriptWithStoryboard(script(line), [item(prefix + '：“把船票留给我。”')]);
    assert.deepEqual(result.speakerMismatchHints, [], prefix);
    assert.equal(result.matchedCount, 1, prefix);
  }
});

test('导演：仍能拦住显式错人，朝阳和向明不能被当作朝向短语', () => {
  for (const name of ['朝阳', '向明', '向东方', '陈海', '陌生人']) {
    const result = reconcileScriptWithStoryboard(script(line), [item(name + '开口喊：“把船票留给我。”')]);
    assert.equal(result.speakerMismatchHints.length, 1, name);
    assert.equal(result.matchedCount, 0, name);
  }
  const known = pair('陈海抬眼朝闸内开口喊：“把船票留给我。”', []);
  assert.equal(known.speakerMismatchHints[0]?.actualSpeaker, '陈海');
});

test('导演：略主语的时间副词、心声标签和朝向动作不充当人名', () => {
  for (const prefix of ['随即开口喊', '随即朝闸门开口喊', '心声逐字说', '她随后朝窗口低声说']) {
    const report = reconcileScriptWithStoryboard(script(line), [item(prefix + '：“把船票留给我。”')]);
    assert.deepEqual(report.speakerMismatchHints, [], prefix);
    assert.equal(report.matchedCount, 1, prefix);
    const bad = pair('陈海' + prefix + '：“把船票留给我。”', []);
    assert.equal(bad.speakerMismatchHints[0]?.actualSpeaker, '陈海', prefix);
  }
});

test('导演：中文单引号明确说话时核对白，仍区分错人和静态字牌', () => {
  const count = p => reconcileScriptWithStoryboard(script(line), [item(p)]).matchedCount;
  assert.equal(count('林岚开口：‘把船票留给我。’'), 1);
  assert.equal(count('陈海开口说：‘把船票留给我。’'), 0);
  assert.equal(count('牌匾上写着‘把船票留给我。’'), 0);
  assert.equal(count('背景参考词‘把船票留给我。’'), 0);
});

test('导演：两名已知角色之间的朝向宾语不能反客为主', () => {
  for (const prep of ['朝', '向', '朝着', '对着', '望向']) {
    const say = (a, b) => pair(a + prep + b + '开口喊：“把船票留给我。”', []);
    assert.deepEqual(say('林岚', '陈海').speakerMismatchHints, [], prep);
    assert.equal(say('陈海', '林岚').speakerMismatchHints[0]?.actualSpeaker, '陈海', prep);
  }
  assert.equal(pair('林岚回头，陈海开口喊：“把船票留给我。”', []).speakerMismatchHints[0]?.actualSpeaker, '陈海');
});

test('导演：两名具名角色点同音频、或两槽实际同源，都能定位到镜头和角色', () => {
  for (const [prompt, refs] of [
    [dialogue.replace('@音频2', '@音频1'), [audio(1)]],
    [dialogue, [audio(1), audio(2, { uri: 'hogi://audio/1' })]],
    [dialogue, [audio(1, { sha256: 'a'.repeat(64) }), audio(2, { sha256: 'a'.repeat(64) })]],
  ]) {
    const result = pair(prompt, refs);
    assert.equal(result.matchedCount, 2);
    assert.match(result.voiceBindingErrors?.join('\n') || '', /同源音色冲突P0.*S01.*林岚.*陈海/u);
  }
});

test('导演：系统音与闭口心声实绑同一 Toonflow 音色，进入导演体检错误清单', t => {
  const projectDir = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '.director-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  const scriptAbs = path.join(projectDir, 'script.md');
  fs.writeFileSync(scriptAbs, script('**林岚〔闭口 OS〕**　把船票留给我。', '**系统〔画外系统〕**　明早就走。'));
  const prompt = '林岚以 {{ref 2}} 〔闭口 OS〕：“把船票留给我。”\n系统以 {{ref 2}} 〔画外系统〕：“明早就走。”';
  const report = auditStoryboardDirecting({
    projectDir, scriptAbs, requireScript: true,
    preloadedItems: [item(prompt, [image, audio(1, { tag: '{{ref 2}}' })])],
  });
  assert.match(report.错误.join('\n'), /同源音色冲突P0.*林岚.*系统/u);
});

test('导演：未逐句指槽的双人单绑、文件名疑似互换只提示核对，不按文件名硬拦', () => {
  const untagged = pair(dialogue.replaceAll(/以 @音频\d/gu, ''), [audio(1)]);
  assert.match(untagged.voiceBindingWarnings?.join('\n') || '', /音色归属待核.*林岚.*陈海/u);
  const swapped = pair(dialogue, [audio(1, { file: '02_陈海_精裁音色.wav' }), audio(2, { file: '01_林岚_精裁音色.wav' })]);
  assert.match(swapped.voiceBindingWarnings?.join('\n') || '', /音色归属待核.*林岚.*陈海/u);
  for (const r of [untagged, swapped]) assert.deepEqual(r.voiceBindingErrors, []);
});

test('导演：正确双绑、留用镜、旧文本及显式后配均不新增音色报错', () => {
  for (const r of [
    pair(dialogue, [audio(1), audio(2)]),
    pair(dialogue, []),
    pair(dialogue.replace('@音频2', '@音频1'), [audio(1)], { collapsed: true }),
    pair(dialogue.replace('@音频2', '@音频1'), [audio(1)], { audioPlan: 'zero_ref_post_tts', postTtsReason: '局部旧片' }),
  ]) {
    assert.deepEqual(r.voiceBindingWarnings || [], []);
    assert.deepEqual(r.voiceBindingErrors || [], []);
  }
});

test('导演：角色图作主语合法，明确要求取其音色或宽松空格槽号越界须拦', () => {
  const refs = [image, audio(1, { tag: '{{ref 2}}' })];
  assert.match(errors('林岚采用 {{ ref 1 }} 的音色 [画内开口]：“走。”', refs), /音色槽类型错配P0/u);
  assert.match(errors('林岚以 {{ ref 3 }} 说话。', refs), /参考槽越界/u);
  assert.doesNotMatch(errors('{{ref 1}} 林岚以 {{ref 2}} 音色 [画内开口]：“走。”', refs), /音色槽类型错配/u);
});

test('导演：同一母稿双端编译后，另绑了音频也不能指定图或视频槽作音色', () => {
  const refs = [{ mediaType: 'audio' }, { mediaType: 'image' }, { mediaType: 'video' }];
  for (const [slot, tag] of [[2, '@图片1'], [3, '@视频1']]) {
    const { toonflowPrompt, oiioiiPrompt } = compileDualPlatformPrompts(
      '林岚用 {{ref 1}} [闭口心声]：“把船票留给我。”\n系统以 {{ref ' + slot + '}} 的声线 [画外系统]：“明早就走。”', refs,
    );
    for (const [p, label] of [[toonflowPrompt, '{{ref ' + slot + '}}'], [oiioiiPrompt, tag]]) {
      const e = errors(p, refs);
      assert.match(e, /音色槽类型错配P0.*S01/u, p);
      assert.ok(e.includes(label), e);
    }
  }
});

test('导演：外形动作参考、否定指令、台词引文和不存在的槽号不能误判为音色类型错配', () => {
  const refs = [{ mediaType: 'audio' }, { mediaType: 'image' }, { mediaType: 'video' }];
  for (const p of [
    '林岚参考 @图片1 的外形和 @视频1 的动作，取 @音频1 的音色 [画内开口]：“走。”',
    '不要用 @图片1 的音色，不参考 @视频1 的声线。林岚以 @音频1 [画内开口]：“走。”',
    '不能用 @图片1 的音色，无需参考 @视频1 的声线。',
    '禁止直接使用 @图片1 的音色，不要再用 @视频1 的声线。',
    '禁止 使用 @图片1 的音色。请勿 再 参考 {{ref 3}} 的声线。',
    '没有绑定 {{ref 2}} 的声线，未采用 {{ref 3}} 的音色。',
    '林岚以 @音频1 [画内开口]：“我想用 @图片1 的音色。”',
    '系统以 @图片2 的音色 [画外系统]：“请注意。”',
  ]) assert.doesNotMatch(errors(p, refs), /音色槽类型错配/u, p);
  assert.match(errors('禁止使用 @音频1。直接使用 @图片1 的音色。', refs), /音色槽类型错配/u);
  assert.match(errors('系统以 @图片2 的音色 [画外系统]：“请注意。”', refs), /参考槽越界/u);
});

test('导演：系统明确以某槽播报时核对与心声同源，旁边的环境音和否定指令不算', () => {
  const s = script('**林岚〔闭口 OS〕**　把船票留给我。', '**系统〔画外系统〕**　明早就走。');
  const run = (cue, second) => reconcileScriptWithStoryboard(s, [
    item('林岚以 @音频1 [闭口心声]：“把船票留给我。”\n系统' + cue + ' [画外系统]：“明早就走。”', [audio(1), second]),
  ]);
  const shared = audio(2, { uri: 'hogi://audio/1' });
  const report = run('以 @音频2 播报的', shared);
  assert.equal(report.matchedCount, 2);
  assert.match(report.voiceBindingErrors.join(' '), /同源音色冲突P0.*林岚.*系统/u);
  assert.deepEqual(run('以 @音频2 播报的', audio(2)).voiceBindingErrors, []);
  for (const cue of ['伴随 @音频2 的钟声，', '不用 @音频2 播报的', '不可以用 @音频2 播报的', '禁止直接使用 @音频2 播报的', '禁止 使用 @音频2 播报的', '不要再用 @音频2 播报的', '以 @音频2 作背景，']) {
    assert.deepEqual(run(cue, shared).voiceBindingErrors, [], cue);
  }
});

test('导演：全角开口标签也能触发心声泄密，不能由前一句的闭口标签抵消', () => {
  const r = reconcileScriptWithStoryboard(script('**林岚〔闭口 OS〕**　把船票留给我。'), [
    item('林岚〔闭口 OS〕：“雾散了。”林岚〔开口〕：“把船票留给我。”'),
  ]);
  assert.match(r.secrecyErrors.join('\n'), /闭口OS误改开口P0/u);
});

test('导演：参考样音、图中文字、声音小结不可补齐缺拍或重复台词', () => {
  for (const prompt of [
    '【参考资产】\n@音频1 林岚样音“把船票留给我。”\n【时间线与动作】\n林岚背对码头。',
    '{{ref 1}} 牌匾写着“把船票留给我。”',
  ]) assert.equal(reconcileScriptWithStoryboard(script(line), [item(prompt)]).matchedCount, 0);
  const once = '【时间线与动作】\n林岚[画内开口]：“把船票留给我。”';
  const summary = once + '\n【声音】\n林岚[画内开口]：“把船票留给我。”';
  assert.equal(reconcileScriptWithStoryboard(script(line, line), [item(summary)]).matchedCount, 1);
  assert.equal(reconcileScriptWithStoryboard(script(line, line), [item(once + '\n林岚[画内开口]：“把船票留给我。”')]).matchedCount, 2);
});

test('导演：同镜拆句保留后一条对白余量，已用片段仍不能再次认领', () => {
  const first = '**林岚〔开口〕**　给我弟留着那张船票。';
  const second = '**林岚〔开口〕**　明早见。';
  const r = reconcileScriptWithStoryboard(script(first, second, second), [
    item('林岚[画内开口]：“给我弟”停一拍，林岚接着说：“留着那张船票，明早见。”'),
  ]);
  assert.equal(r.matchedCount, 2);
  assert.equal(r.missingDialogues[0].lineNo, 4);
});

test('导演：双端带单位、全角时间窗同样核镜长，排除台词与参考说明', () => {
  for (const p of ['0s–7s：推门。', '0 秒至 7 秒：推门。', '０．５～７秒：推门。']) {
    assert.match(errors(p), /时间轴超镜长P0/u);
  }
  assert.doesNotMatch(errors('【参考资产】\n@音频1 截取 0s–8s\n【时间线与动作】\n0s–6.05s：林岚说“0s–9s 的都留下。”'), /时间轴超镜长/u);
});

test('导演：HappyWan 首行缺项逐一提示，兼容全角数字和冒号，并按有效生成分辨率核对', () => {
  const scan = (p, opt = {}, ctx = {}) => analyzeShotDirectingRisks(item(p, [], { channel: 'oiioii_happywan', ...opt }), ctx).warnings.join('\n');
  assert.match(scan('16:9，1080p。'), /HappyWan 首行缺项.*秒数/u);
  assert.match(scan('6s，1080p。'), /HappyWan 首行缺项.*画幅/u);
  assert.match(scan('6 秒，16:9。'), /HappyWan 首行缺项.*1080p/u);
  assert.doesNotMatch(scan('６ 秒，９：１６，１０８０Ｐ。一镜到底。'), /首行缺项/u);
  assert.doesNotMatch(scan('6 秒，16:9，720p。一镜到底。', {}, { syncPolicy: { oiioiiResolution: '720p' } }), /首行缺项/u);
  assert.match(scan('6 秒，16:9，480p。一镜到底。', {}, { syncPolicy: { oiioiiResolution: '720p' } }), /HappyWan 首行缺项.*720p/u);
});

test('导演：按项目选定 HappyWan 的独立净稿也核首行，不追溯明确的其他通道', () => {
  const scan = (opt, syncPolicy = { oiioiiPrimaryModel: 'HappyWan' }) => analyzeShotDirectingRisks(
    item('6 秒，9:16。', [], { channel: 'standalone_txt', ...opt }), { syncPolicy },
  ).warnings.join('\n');
  assert.match(scan({ modelLabel: 'OiiOii 短段' }), /HappyWan 首行缺项.*1080p/u);
  assert.doesNotMatch(scan({}, {}), /HappyWan 首行缺项/u);
  for (const opt of [{ channel: 'oiioii_magi2' }, { channel: 'toonflow_seedance25' }, { modelLabel: 'Toonflow Seedance 2.5' }]) {
    assert.doesNotMatch(scan(opt), /HappyWan 首行缺项/u);
  }
});

test('导演：双端点带单位的连拍也提示碎秒，长拍、引用和独立音效不串计', () => {
  const scan = text => analyzeShotDirectingRisks(item(text)).warnings.join('\n');
  assert.match(scan('0s–0.4s 举手，0.4秒至0.8秒转身，０．８ｓ～１．４ｓ挥臂。'), /碎秒拍提醒.*3 处/u);
  for (const s of [
    '0s–0.4s 抬手，0.4s–1.2s 转身，1.2s–1.5s挥臂，1.5s–1.9s停住。',
    '0秒至0.4秒抬手，0.4秒至0.8秒转身。\n【声音】0.8秒至1秒水声。',
    '参考素材职责：@音频1 取样0s–0.4s，0.4s–0.8s，0.8s–1.2s，提供声线。\n0s–6s：放下手。',
    '【参考素材职责】\n@音频1 取样0s–0.4s，0.4s–0.8s，0.8s–1.2s。\n0s–6s：放下手。',
    '林岚说：“0s–0.4s，0.4s–0.8s，0.8s–1.4s。”',
  ]) assert.doesNotMatch(scan(s), /碎秒拍提醒/u);
});

test('导演：只有相对路径的参考同样核多 UI，不误计目录、空底或音频', () => {
  const scan = refs => analyzeShotDirectingRisks(item('中景固定。', refs));
  const a = { mediaType: 'image', rel: '03_资产/UI/UI01_告警.png' };
  const b = { mediaType: 'image', rel: '03_资产\\UI\\UI02_状态.png' };
  const hit = scan([a, b]);
  assert.equal(hit.uiRefCount, 2);
  assert.match(hit.warnings.join('\n'), /单镜多UI串字风险.*UI01.*UI02/u);
  assert.deepEqual(hit.errors, []);
  assert.equal(a.file, undefined);
  const ok = scan([a, { ...b, rel: 'UI/桌面.png' }, { ...b, rel: 'UI_空框.png' }, { ...b, mediaType: 'audio' }]);
  assert.equal(ok.uiRefCount, 1);
  assert.doesNotMatch(ok.warnings.join('\n'), /单镜多UI串字风险/u);
});

test('导演：待送占位图和不可读尺寸须提示核对，不补判旧片', t => {
  const dir = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '.director-ref-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const absPath = path.join(dir, '占位.png');
  const scan = status => analyzeShotDirectingRisks(item('中景。', [{ ...image, absPath, file: '占位.png' }], { status }));
  for (const bytes of [Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==', 'base64'), Buffer.from('png')]) {
    fs.writeFileSync(absPath, bytes);
    assert.match(scan('empty').warnings.join('\n'), /参考图尺寸待核.*占位\.png/u);
    assert.doesNotMatch(scan('generated').warnings.join('\n'), /参考图尺寸待核/u);
  }
});

test('导演：Seedance 只检查已绑参考的职责头和明确动作子拍，短镜、声音段不强套', () => {
  const scan = (p, duration = 20, refs = [image]) => analyzeShotDirectingRisks(
    item(p, refs, { channel: 'toonflow_seedance25', duration }),
  ).warnings.join('\n');
  const head = '参考素材职责：{{ref 1}} 用于人物外形。\n';
  assert.match(scan('0–10s：转身。\n10–20s：离开。'), /Seedance 参考职责/u);
  assert.match(scan(head + '0s–12s：转身。\n12–20s：离开。'), /Seedance 子拍.*12/u);
  assert.doesNotMatch(scan(head + '0–10s：转身。\n10–20s：离开。\n【声音】\n0–20s：海浪。'), /Seedance (?:子拍|参考职责)/u);
  assert.doesNotMatch(scan('0–4s：转身。', 4, []), /Seedance (?:子拍|参考职责)/u);
});

test('导演：无分节标题的旧式参考头后紧接双端时间轴，仍保留动作与对白', () => {
  const prompt = '【参考资产】\n{{ref 1}} 用于人物外形。\n0s–7s：林岚〔开口〕：“把船票留给我。”';
  assert.equal(reconcileScriptWithStoryboard(script(line), [item(prompt)]).matchedCount, 1);
  const e = errors(prompt, [image]);
  assert.match(e, /时间轴超镜长P0/u);
  assert.match(e, /直出台词缺音色参考P0/u);
});

test('导演：同角色别名、同角色心声和开口、明确的环境音均不能当作串音证据', () => {
  const same = dialogue.replace('@音频2', '@音频1');
  const aliases = reconcileScriptWithStoryboard(script(line, line2), [item(same, [audio(1)])], { speakerAliases: { 林岚: ['陈海'] } });
  const bothModes = reconcileScriptWithStoryboard(script(line, '**林岚〔闭口 OS〕**　明早就走。'), [
    item(same.replace('陈海以 @音频1 [画内开口]', '林岚以 @音频1 [闭口心声]'), [audio(1)]),
  ]);
  const sound = pair(same.replaceAll('以 @音频1', '身后传来 @音频1 的海浪声，'), [audio(1)]);
  for (const r of [aliases, bothModes, sound]) {
    assert.equal(r.matchedCount, 2);
    assert.deepEqual(r.voiceBindingErrors, []);
  }
});

test('导演：单行声音说明只在本行去重，下一拍同文仍应计入；否定句不是取音色指令', () => {
  const prompt = '0–2s：林岚[画内开口]：“把船票留给我。”\n声音：林岚复述“把船票留给我。”\n3–6s：林岚[画内开口]：“把船票留给我。”';
  assert.equal(reconcileScriptWithStoryboard(script(line, line), [item(prompt)]).matchedCount, 2);
  assert.doesNotMatch(errors('不用 {{ref 1}} 的音色，林岚以 {{ref 2}} 说话。', [image, audio(1, { tag: '{{ref 2}}' })]), /音色槽类型错配/u);
});

test('导演：同一环境音跟着不同角色开口，不构成共用音色的证据', () => {
  for (const cue of ['伴随 @音频1 的钟声', '远处传来 @音频1 的汽笛', '不用 @音频1 的音色，']) {
    const r = pair(dialogue.replaceAll(/以 @音频\d /gu, cue), [audio(1), audio(2)]);
    assert.equal(r.matchedCount, 2);
    assert.deepEqual(r.voiceBindingErrors, [], cue);
  }
});

test('导演：明确取音色后有逗号、声态槽紧邻时仍核验两角色共用音源', () => {
  for (const cue of ['以 @音频1 的音色，', '用 @音频1 声线, ', '取 @音频1 的嗓音，', '@音频1 ']) {
    const r = pair(dialogue.replaceAll(/以 @音频\d /gu, cue), [audio(1), audio(2)]);
    assert.match(r.voiceBindingErrors.join('\n'), /同源音色冲突P0.*林岚.*陈海/u, cue);
  }
});

test('导演：参考职责的分节、独行、行内写法均排除样音引文', () => {
  for (const head of ['【参考职责】\n', '参考职责：\n', '参考职责：', '参考素材绑定：\n', '6秒，16:9。参考职责：']) {
    const p = head + '@音频1 林岚样音“把船票留给我。”\n【时间线与动作】\n林岚背过身去。';
    assert.equal(reconcileScriptWithStoryboard(script(line), [item(p)]).matchedCount, 0, head);
  }
});

test('导演：参考资产后以第1拍或1拍开头的时间轴不被当作参考说明', () => {
  for (const beat of ['第1拍 0s—6s', '1拍：0–6秒', '第２拍 ０．５～６秒', '0s—6s']) {
    const p = '【参考资产】\n@音频1 用于林岚。\n' + beat + '：林岚[画内开口]：“把船票留给我。”';
    assert.equal(reconcileScriptWithStoryboard(script(line), [item(p)]).matchedCount, 1, beat);
  }
});

test('导演：动作末尾的 Toonflow 裸参考只提示核对，直接指派共用声线仍拦截', () => {
  const refs = [audio(1, { tag: '{{ref 1}}' })];
  const p = '林岚压紧船票 {{ref 1}}[画内开口]：“把船票留给我。”\n陈海收好包裹 {{ref 1}}[画内开口]：“明早就走。”';
  const loose = pair(p, refs);
  assert.equal(loose.matchedCount, 2);
  assert.deepEqual(loose.voiceBindingErrors, []);
  assert.match(loose.voiceBindingWarnings.join('\n'), /音色归属待核.*林岚.*陈海/u);
  for (const directed of [
    p.replaceAll(' {{ref', '，以 {{ref'),
    p.replaceAll(' {{ref 1}}', '，用 {{ref 1}} 的音色，'),
    p.replace(/压紧船票|收好包裹/gu, ''),
  ]) assert.match(pair(directed, refs).voiceBindingErrors.join('\n'), /同源音色冲突P0.*林岚.*陈海/u);
});
test('导演：参考职责后拍号、动作标题和独立表演仍计入对白和缺音色校验', () => {
  for (const beat of ['第 1 拍 0–5s：', '第一拍 0–5 秒：', '动作：', '画面：', '\n', '']) {
    const p = '【参考职责】\n@图片1 林岚。\n' + beat + '林岚[画内开口]：“把船票留给我。”';
    assert.equal(reconcileScriptWithStoryboard(script(line), [item(p, [image])]).matchedCount, 1, beat);
    assert.match(errors(p, [image]), /直出台词缺音色参考P0/u);
  }
  for (const name of ['@音频1 林岚样音', '样音示例 林岚', '【参考职责】林岚样音']) {
    const p = '【参考职责】\n' + name + '[画内开口]：“把船票留给我。”\n动作：林岚转身。';
    assert.equal(reconcileScriptWithStoryboard(script(line), [item(p)]).matchedCount, 0, name);
  }
});

test('导演：已绑音频的声态标签夹动作时提醒分开写，核对副本仍能发现同源误绑', () => {
  for (const label of ['[画内开口，隔着玻璃看她；手心摊开]', '〔画内开口，平静〕']) {
    const p = dialogue.replace('[画内开口]', label).replace('音频2 [画内开口]', '音频2 [画内开口，悄悄松开衣角]');
    const refs = [audio(1), audio(2, { uri: 'hogi://audio/1' })];
    const shot = item(p, refs);
    assert.match(analyzeShotDirectingRisks(shot).warnings.join(' '), /声态标签.*动作/u);
    assert.equal(shot.prompt, p);
    const report = pair(p, refs);
    assert.equal(report.matchedCount, 2);
    assert.match(report.voiceBindingErrors.join(' '), /同源音色冲突P0/u);
    assert.deepEqual(pair(p, [audio(1), audio(2)]).voiceBindingErrors, []);
  }
});

test('导演：声态标签混有两种声态或只写动作，不猜测声态，样音和标准标签不误报', () => {
  const scan = p => analyzeShotDirectingRisks(item(p, [audio(1), audio(2)])).warnings.join(' ');
  for (const mode of ['[开口，闭口心声]', '[慢慢松开手掌]']) {
    const p = dialogue.replace('[画内开口]', mode);
    assert.match(scan(p), /声态标签.*核对/u);
    assert.deepEqual(pair(p, [audio(1),audio(2, { uri:'hogi://audio/1' })]).voiceBindingErrors, []);
  }
  assert.doesNotMatch(scan(dialogue), /声态标签/u);
  assert.doesNotMatch(scan('【参考职责】\n@音频1 林岚样音[画内开口，慢]：“好。”\n【画面】\n她关上窗。'), /声态标签/u);
});

test('导演：闭口标签内重复心声说明，仍核验台词和音源，公开发声不能夹动作绕过脱敏', () => {
  const p = '林岚以 @音频1 [画内开口，低头；停下]：“把船票留给我。”陈海以 @音频2 [闭口心声，松开手；心声不被林岚听见]：“明早就走。”';
  const refs = [audio(1), audio(2, {uri:'hogi://audio/1'})];
  const r = reconcileScriptWithStoryboard(script(line, '**陈海〔闭口 OS〕**　明早就走。'), [item(p, refs)]);
  assert.equal(r.matchedCount, 2);
  assert.match(r.voiceBindingErrors.join(' '), /同源音色冲突P0/);
  const audit = term => analyzeShotDirectingRisks(item(p, refs), {syncPolicy:{blindReviewRedactions:{privateSystemLeakTerms:[term]}}});
  assert.match(audit('船票').errors.join(' '), /分镜公播泄密/);
  assert.doesNotMatch(audit('明早').errors.join(' '), /分镜公播泄密/);
});

test('导演：样音含声态说明不算正片、不触发泄密、不能把心声改口', () => {
  for (const head of ['参考职责：林岚样音 @音频1 ', '参考职责：@音频1 ', '【参考职责】\n@音频1 林岚样音 @音频1 ']) {
    const p = head + '[画内开口，平静]：「把船票留给我。」\n动作：她转身。';
    const shot = item(p, [audio(1)]);
    const r = reconcileScriptWithStoryboard(script('**林岚〔闭口 OS〕**　把船票留给我。'), [shot]);
    assert.equal(r.matchedCount, 0, head);
    assert.deepEqual(r.secrecyErrors, []);
    const check = analyzeShotDirectingRisks(shot, {syncPolicy:{blindReviewRedactions:{privateSystemLeakTerms:['船票']}}});
    assert.doesNotMatch(check.errors.join(' '), /分镜公播泄密/u);
  }
});

test('导演：音频后带全角空格、音色说明或标签内留空，均核对同源音色与公开泄密', () => {
  for (const tag of ['　[ 画内开口 ]', ' 的音色 [画内开口，起身]', '　〔 画内开口 〕']) {
    const p = dialogue.replaceAll(' [画内开口]', tag);
    const refs = [audio(1), audio(2, { uri: 'hogi://audio/1' })];
    assert.match(pair(p, refs).voiceBindingErrors.join(' '), /同源音色冲突P0/u, tag);
    const r = analyzeShotDirectingRisks(item(p, refs), {syncPolicy:{blindReviewRedactions:{privateSystemLeakTerms:['船票']}}});
    assert.match(r.errors.join(' '), /分镜公播泄密/u);
  }
});

test('导演：林岚陈海同版多附件正确双绑，不因共享资产版本误判同源音色', () => {
  const version = {assetId:'PJ001-MEDIA-001', version:'1.0.0'};
  const first = audio(1,{...version,file:'林岚.wav',rel:'声音/林岚.wav',sha256:'a'.repeat(64)});
  const second = audio(2,{...version,file:'陈海.wav',rel:'声音/陈海.wav',sha256:'b'.repeat(64)});
  for (const refs of [
    [first,second],
    [first,{...second,assetId:'PJ001-MEDIA-002'}],
    [first,{...second,assetId:undefined,asset_id:version.assetId}],
    [audio(1,{...version,uri:null,file:'甲.wav'}),audio(2,{...version,uri:null,file:'乙.wav'})],
    [audio(1,{...version,file:'母版.wav',rel:'甲/母版.wav'}),audio(2,{...version,file:'母版.wav',rel:'乙/母版.wav'})],
  ]) {
    const report = pair(dialogue,refs);
    assert.equal(report.matchedCount,2);
    assert.deepEqual(report.voiceBindingErrors,[]);
    assert.deepEqual(report.voiceBindingWarnings,[]);
  }
  const ambiguous = pair(dialogue,[audio(1,{...version,uri:null}),audio(2,{...version,uri:null})]);
  assert.deepEqual(ambiguous.voiceBindingErrors,[]);
  assert.match(ambiguous.voiceBindingWarnings.join(' '),/音色归属待核/u);
});

test('导演：同版多附件按同槽、路径、URI 或 SHA 各自查重，跨资产不能规避', () => {
  const first = audio(1,{assetId:'PJ001-MEDIA-001',version:'1.0.0',file:'甲.wav',rel:'声音/甲.wav',absPath:'/音色/甲.wav',sha256:'a'.repeat(64)});
  const second = audio(2,{assetId:'PJ001-MEDIA-002',version:'1.0.0',file:'乙.wav',rel:'声音/乙.wav',absPath:'/音色/乙.wav',sha256:'b'.repeat(64)});
  for (const replace of [
    {rel:'.\\声音\\甲.wav'}, {rel:undefined,path:'声音/甲.wav'}, {file:'声音/甲.wav'}, {absPath:first.absPath},
    {uri:first.uri}, {sha256:first.sha256.toUpperCase()},
  ]) {
    for (const assetId of [first.assetId, second.assetId]) {
      const r=pair(dialogue,[first,{...second,...replace,assetId}]);
      assert.equal(r.matchedCount,2);
      assert.match(r.voiceBindingErrors.join(' '),/同源音色冲突P0.*林岚.*陈海/u);
    }
  }
  const same=pair(dialogue.replace('@音频2','@音频1'),[first,second]);
  assert.match(same.voiceBindingErrors.join(' '),/同源音色冲突P0/u);
});

const annotated = (directing, duration = 6, ep = 'EP01') =>
  item('林岚低头看表。', [], { duration, channel: 'oiioii_happywan', rawData: { ep, directing } });
function inspectAnnotations(...shots) {
  const report = auditStoryboardDirecting({ preloadedItems: shots.map((s, i) => ({ ...s, seg: 'S0' + (i + 1) })) });
  assert.deepEqual(report.错误, []);
  return report.警告.join('\n');
}

test('导演：同主体邻镜取短弧，30 度或两档景别满足任一即免提醒', () => {
  const a = { subjectId: 'A', angleDeg: 350, shotSize: 'W' };
  const scan = patch => inspectAnnotations(annotated(a), annotated({ ...a, ...patch }));
  const risk = /同主体跳切待核.*S01.*S02/u;
  assert.match(scan({ angleDeg: 10 }), risk);
  assert.match(scan({ angleDeg: 19, shotSize: 'M' }), risk);
  for (const patch of [{ angleDeg: 20 }, { angleDeg: 311 }, { shotSize: 'MS' }, { subjectId: 'B' },
    { subjectId: '' }, { angleDeg: null }, { angleDeg: '10' }, { shotSize: '?' }, { angleDeg: 361 }]) {
    assert.doesNotMatch(scan(patch), risk);
  }
  assert.doesNotMatch(inspectAnnotations(annotated(a), annotated({}), annotated(a)), risk);
  assert.doesNotMatch(inspectAnnotations(annotated(a), annotated(a, 6, 'EP02')), risk);
  assert.doesNotMatch(inspectAnnotations(annotated({ ...a, scene: 'A' }), annotated({ ...a, scene: 'B' })), risk);
  assert.match(inspectAnnotations(annotated(a), annotated(a, 6, 'EP1')), risk);
});

test('导演：同主体已知时，邻镜直接取正文景别和运镜，不要求重复标注', () => {
  const shot = angleDeg => ({ ...annotated({ subjectId: 'A', angleDeg }), prompt: '固定中景，手停在桌沿。' });
  assert.match(inspectAnnotations(shot(20), shot(30)), /同主体跳切待核/u);
  assert.doesNotMatch(inspectAnnotations(shot(20), shot(60)), /同主体跳切待核/u);
  assert.match(inspectAnnotations(shot(20), shot(20), shot(20)), /景别运镜复读待核/u);
});

test('导演：同轴正反打、视点变化或任务变化可保持景别，空间换位才核是否重建', () => {
  const a = { subjectId: 'A', axisId: 'desk', axisSide: 'left', height: 'eye', shotSize: 'MS', angleDeg: 45, cameraMove: 'STATIC' };
  const scan = patch => inspectAnnotations(annotated(a), annotated({ ...a, ...patch }), annotated(a));
  const risk = /同侧机位待核|同主体跳切待核|景别运镜复读|空间回位待核/u;
  assert.match(scan({}), risk);
  for (const patch of [{ subjectId: 'B', angleDeg: 135 }, { subjectId: 'B' }, { height: 'high' }, { shotFunc: '反应' }, { angleDeg: 135 }]) {
    assert.doesNotMatch(scan(patch), risk);
  }
  const conversation = Array.from({length: 8}, (_, i) => annotated({ ...a, subjectId: i%2 ? 'B' : 'A' }));
  assert.doesNotMatch(inspectAnnotations(...conversation), /同主体跳切|景别运镜复读|缺乏建立|空间回位/u);
  assert.match(scan({ spaceChange: true, shotFunc: '回位' }), /空间回位待核/u);
  assert.doesNotMatch(scan({ spaceChange: true, spaceEstablished: true }), /空间回位待核/u);
});

test('导演：明示同景别同运镜三连只提醒一次，变景别、换运镜和未标注均中断', () => {
  const scan = (cameraMove, change = {}) => {
    const a = { subjectId: 'A', cameraMove, shotSize: 'M' };
    const shot = patch => ({ ...annotated({ ...a, ...patch }), prompt: '中景，缓推。' });
    return inspectAnnotations(shot(), shot(change), shot(), shot());
  };
  for (const move of ['PUSH', 'TRACK', 'STATIC']) {
    assert.equal(scan(move).match(/景别运镜复读/gu)?.length, 1);
    for (const delta of [{ shotSize: 'W' }, { cameraMove: 'ORBIT' }, { shotSize: null }]) {
      const warnings = scan(move, delta);
      assert.doesNotMatch(warnings, /景别运镜复读/u);
      if (delta.shotSize !== null) assert.doesNotMatch(warnings, /缓推复读预警/u);
    }
  }
});

test('导演：缺字段和未知标注不压掉缓推预警，序列缺行、跨集和集号不明不拼接', () => {
  const d = { shotSize: 'M', cameraMove: 'PUSH', subjectId: 'A', angleDeg: 0 };
  const shot = (info, ep) => ({ ...annotated(info, 6, ep), prompt: '中景，缓推。' });
  for (const patch of [{ cameraMove: 'PUSH' }, { shotSize: 'M' }, { ...d, shotSize: '?' }, { ...d, cameraMove: '?' }]) {
    assert.match(inspectAnnotations(shot(d), shot(patch), shot(d)), /缓推复读预警/u);
  }
  const unknown = shot(d, '待定');
  const warnings = inspectAnnotations(unknown, unknown, unknown);
  assert.match(warnings, /缓推复读预警/u);
  assert.doesNotMatch(warnings, /同主体跳切待核|景别运镜复读/u);
  assert.doesNotMatch(inspectAnnotations(shot(d), shot(d), shot(d, 'EP02')), /缓推复读预警|景别运镜复读/u);
  const reports = [1, 2, 3].map(i => ({ seg: 'S0' + i, duration: 6 }));
  const items = [{ ...shot(d), seg: 'S01' }, undefined, { ...shot(d), seg: 'S03' }];
  assert.doesNotMatch(auditSequenceDirecting(reports, items).warnings.join(), /同主体跳切待核/u);
  reports[1].collapsed = true;
  assert.doesNotMatch(auditSequenceDirecting(reports, items).warnings.join(), /同主体跳切待核.*S01.*S03/u);
});

test('导演：前置动作查真实窗口，允许短促起手或慢慢试探', () => {
  for (const setupSec of [-1, 0.3, 2.9, 3, 6, 6.1, 9, 10, null, undefined, '7']) {
    assert.equal(/关键前置时长/u.test(inspectAnnotations(annotated({ setupSec }, 9))), [-1, 10].includes(setupSec));
  }
});

test('导演：仅正时长反应计数，默认不设配额，保留项目提示和时窗检查', () => {
  const shot = (reactionSec, ep) => annotated({ reactionSec }, 7, ep);
  assert.match(inspectAnnotations(shot(-1), shot(7.1)), /反应镜时长.*S01[\s\S]*反应镜时长.*S02/u);
  assert.doesNotMatch(inspectAnnotations(shot(0), shot(0.2), shot(5), ...Array.from({ length: 9 }, () => shot(3))), /反应镜处数|反应镜时长/u);
  const strict = sec => auditSequenceDirecting(
    [1, 2, 3].map(i => ({ seg: 'S0' + i, duration: 7 })),
    [shot(2), shot(sec), shot(4)].map((it, i) => ({ ...it, seg: 'S0' + (i + 1) })),
    { syncPolicy: { maxReactionShotsPerEp: 2 } },
  );
  assert.match(strict(3).warnings.join('\n'), /反应镜处数.*S03/u);
  assert.doesNotMatch(strict(0).warnings.join('\n'), /反应镜处数/u);
  assert.equal(strict(0).metrics.coverage.reactions, 2);
  assert.equal(strict(0).metrics.coverage.subject, 0);
  assert.equal(strict(0).metrics.coverage.load, 0);
  assert.doesNotMatch(inspectAnnotations(annotated({ shotFunc: '建立' }, 9), annotated({ shotFunc: '细节' }, 6)), /镜头功能/u);
});

test('导演：申报高危短镜只提醒 3 至 7 秒越界和密字 UI 超一卡', () => {
  const scan = (duration, denseUiCards) => inspectAnnotations(annotated({ kind: '高危短镜', denseUiCards }, duration));
  for (const n of [2.9, 3, 7, 7.1]) {
    assert.equal(/高危短镜时长/u.test(scan(n, 1)), n === 2.9 || n === 7.1);
  }
  assert.match(inspectAnnotations(annotated({ kind: '高危短镜', denseUiCards: 2 })), /密字UI卡数.*S01/u);
  assert.doesNotMatch(scan(7, 1), /密字UI卡数/u);
  assert.doesNotMatch(inspectAnnotations(annotated({}, 9)), /高危短镜时长|密字UI卡数/u);
});

test('导演：长走位优先项目约定，普通调度没有通用时长配额', () => {
  for (const n of [9, 10, 13, 18, 20]) {
    const shot = annotated({ kind: '长走位' }, n);
    assert.doesNotMatch(inspectAnnotations(shot), /长走位时长/u);
    const check = range => analyzeShotDirectingRisks(shot, { syncPolicy: { longWalkSecRange: range } }).warnings.join();
    assert.equal(/长走位时长/u.test(check([10,18])), n < 10 || n > 18);
    assert.doesNotMatch(check([20,10]), /长走位时长/u);
  }
  assert.doesNotMatch(inspectAnnotations(item('长走位，随后推近。')), /长走位时长/u);
});

test('导演：短镜生成或计划用时均核负载，两人同景和跟拍收稳可并行', () => {
  const good = { subjectCount: 2, changeCount: 2, moveCount: 2 };
  const risk = /短镜调度待核/u;
  for (const patch of [{ subjectCount: 3 }, { changeCount: 4 }, { moveCount: 3 }]) {
    for (const n of [3, 4, 4.9, 5, 8, 8.1]) {
      assert.equal(risk.test(inspectAnnotations(annotated({ ...good, ...patch }, n))), n <= 8);
    }
  }
  assert.match(inspectAnnotations({ ...annotated({ changeCount: 4 }, 12), editSec: 3.5 }), risk);
  assert.doesNotMatch(inspectAnnotations(annotated(good), annotated({ changeCount: 0 }), annotated({ moveCount: null })), risk);
});

test('导演：生成秒数不代替计划节拍，缺项、跨场、跨集和内部多镜均中断等拍', () => {
  const seq = editSec => Array.from({length: 5}, (_,i) => ({ ...annotated({}), editSec, seg: 'S0' + (i + 1) }));
  const scan = (seconds, patch) => {
    const shots = seq(seconds);
    shots[2] = { ...shots[2], ...patch };
    return auditSequenceDirecting(shots.map(x => analyzeShotDirectingRisks(x)), shots);
  };
  const risk = /节奏均分平推/u;
  assert.doesNotMatch(scan(undefined).warnings.join(), risk);
  assert.equal(scan(undefined).metrics.coverage.planned, 0);
  assert.match(scan(2.2, { duration: 8 }).warnings.join(), risk);
  assert.match(scan(2.2, { editSec: null, rawData: { ep: 'EP01', editSec: 2.2 } }).warnings.join(), risk);
  for (const patch of [{ editSec: 0 }, { editSec: 1 }, { editSec: null }, { directing: { scene: '码头' } },
    { rawData: { ep: 'EP02' } }, { prompt: '中景，随后硬切近景欢呼。' }]) {
    assert.doesNotMatch(scan(2.2, patch).warnings.join(), risk);
  }
});

test('导演：真实首帧优先于过程图、尾幅和文件名，同图异名仍硬拦', () => {
  const ref = (role, file, sha = 'a') => ({ mediaType: 'image', file, role, sha256: sha.repeat(64) });
  const scan = (refs, mode, rawData) => {
    const items = [{ seg:'S01', refs, mode, rawData }, { seg:'S02', refs: [ref('首帧', '窗边.png')], mode: 'firstframe2Video' }];
    return auditSequenceDirecting(items, items).errors.join();
  };
  const p0 = /相邻镜复用相同首帧阻断P0/u;
  assert.match(scan([ref('first_frame', '接续.png')], 'firstframe2Video'), p0);
  assert.match(scan([ref('', '接续.png')], undefined, { mode:'firstframe2Video' }), p0);
  assert.match(scan([ref('过程参考', 'KF01.png', 'b'), ref('首帧', '动作.png')]), p0);
  assert.doesNotMatch(scan([ref('首帧','动作.png','b'), ref('尾帧','KF01.png')], 'frame2Video'), p0);
  for (const mode of ['auto', 'image2Video', 'omni2Video']) {
    assert.doesNotMatch(scan([ref('', 'KF01.png')], mode), p0);
  }
  assert.match(scan([ref('剧情首帧', '实图.png')]), p0);
  assert.match(scan([ref('', '实图.png')], undefined, { references:[{ role:'首帧' }] }), p0);
  assert.doesNotMatch(scan([ref('非首帧', 'KF01.png')]), p0);
  assert.doesNotMatch(scan([ref('过程参考', 'KF01.png')]), p0);
  assert.doesNotMatch(scan([ref('', 'KF01.png')], undefined, { references:[{ role:'过程参考' }] }), p0);
});

test('导演：跨集、待补拍列表中隔着已拍镜，不拼成相邻首帧', () => {
  const shot = seg => ({ seg, mode: 'firstframe2Video', refs: [{ mediaType: 'image', role: '首帧', file: '窗边.png', sha256: 'f'.repeat(64) }] });
  const errors = (...items) => auditSequenceDirecting(items, items).errors.join();
  const a = shot('EP01-S01'), b = shot('EP01-S03');
  assert.match(errors(a, b), /相同首帧阻断P0/u);
  assert.doesNotMatch(errors(a, { ...shot('EP01-S02'), collapsed:true }, b), /相同首帧阻断P0/u);
  assert.doesNotMatch(errors(a, shot('EP02-S01')), /相同首帧阻断P0/u);
  assert.doesNotMatch(errors(shot('E01-S01'), shot('E02-S01')), /相同首帧阻断P0/u);
  assert.match(errors(shot('E01-S01'), b), /相同首帧阻断P0/u);
});

test('导演：计划取用不足时提醒核对反应和延音，保留原生成时长的物理硬检', () => {
  const shot = { ...annotated({ reactionSec: 3 }, 10), prompt: '阿南 [画内开口]：“今晚走了以后还会回来跟我一起吃饭吗？”' };
  const check = editSec => analyzeShotDirectingRisks({ ...shot, editSec });
  assert.doesNotMatch(check(8).warnings.join(), /计划取用/u);
  const short = check(1.2);
  assert.match(short.warnings.join(), /计划取用台词待核/u);
  assert.match(short.warnings.join(), /计划取用反应待核/u);
  assert.doesNotMatch(short.errors.join(), /全镜物理爆窗/u);
  assert.match(analyzeShotDirectingRisks({ ...shot, duration: 2, editSec: 8 }).errors.join(), /全镜物理爆窗/u);
});

test('导演：旧稿明示主命中仍可用，次要事件与对白不参与', () => {
  assert.match(inspectAnnotations(annotated({ primaryHits: 2 })), /主命中次数.*S01/u);
  assert.doesNotMatch(inspectAnnotations(annotated({ primaryHits: 1, secondaryHits: 3 }), item('她说：“主命中两次。”')), /主命中次数/u);
});

test('导演：无标注也能查到连续命中和换手负载，回震、被动结果、重复分秒不加拍', () => {
  const prompt = '0–1秒 她抽出短矛。\n1–2秒 反握猛钉，左肩被钉紧。\n2–3秒 她抽尽最后一根，跨步钉牢右肩。\n3–4秒 右肩被钉进泥地。';
  const shot = item(prompt, [], { duration: 4 });
  const report = auditStoryboardDirecting({ preloadedItems: [shot] });
  assert.deepEqual(report.错误, []);
  assert.equal(report.逐镜明细[0].primaryHits, 2);
  assert.equal(report.统计.调度覆盖.load, 1);
  assert.match(report.警告.join(), /主命中次数待核.*正文疑有 2/u);
  assert.match(report.警告.join(), /短镜调度待核.*核心变化/u);
  const old = inspectAnnotations({ ...shot, directing: { primaryHits: 1, changeCount: 2 } });
  assert.equal(old.match(/主命中次数待核/gu)?.length, 1);
  const scan = (prompt, editSec) => analyzeShotDirectingRisks(item(prompt, [], { duration: 12, editSec })).warnings.join();
  assert.match(scan('他取出船票，换到左手，递给船工。', 4), /短镜调度待核/u);
  assert.doesNotMatch(scan('他取出船票，换到左手，递给船工。'), /短镜调度待核/u);
  assert.equal(analyzeShotDirectingRisks(item('从窗边切入反打中近景。')).primaryHits, null);
  const one = '0–1秒 她抽出剑。\n1–2秒 剑尖刺入木盾。\n2–3秒 冲力将剑尖再钉进盾中。\n3–4秒 剑尖回震，木盾被刺穿。';
  for (const prefix of ['【参考职责】@图片1 ' + prompt.replaceAll('\n', ' ') + '\n【画面与声音】\n',
    '她说：“' + prompt + '”\n', '【声音】' + prompt + '\n【画面与声音】\n', '禁止抽出短矛、转身、再钉入右肩。']) {
    const r = analyzeShotDirectingRisks(item(prefix + one));
    assert.equal(r.primaryHits, 1);
    assert.doesNotMatch(r.warnings.join(), /主命中次数待核|短镜调度待核|短镜拍数过载/u);
  }
});

test('导演：运镜按种类去重，不数人和环境的位移；首尾双锁才提示大运镜', () => {
  const scan = (prompt, patch) => analyzeShotDirectingRisks(item(prompt, [], patch)).warnings.join();
  const big = '镜头急推、横摇、快速环绕。';
  assert.match(scan(big), /短镜调度待核.*运镜/u);
  assert.doesNotMatch(scan(big), /双锁运镜/u);
  const pair = ['首帧','尾帧'].map(role => ({ mediaType: 'image', role }));
  for (const patch of [{ mode: 'frame2Video' }, { rawData: { generation_config: { generation_mode: 'frame2Video' } } }, { refs: pair }]) {
    assert.match(scan(big, patch), /双锁运镜待核/u);
    for (const prompt of ['镜头极微横移，随后固定。', '固定机位，避免高速跟拍、横移、急推。', '镜头不甩镜、不高速跟拍、不环绕。',
      '她说：“' + big + '”', '甲横移，乙后拉，尘土环绕两人。', '镜头微推，继续微推，再微推后收稳。']) {
      assert.doesNotMatch(scan(prompt, patch), /双锁运镜|短镜调度待核/u, prompt);
    }
  }
  assert.match(scan('林岚 [画内开口]：“走。”\n陈海 [画内开口]：“好。”\n老宋 [画内开口]：“慢。”'), /短镜调度待核.*主体/u);
});

test('导演：明确要读眼神才查纯背面，先背后转、镜中倒影与不同镜内人物不误报', () => {
  const scan = prompt => analyzeShotDirectingRisks(item(prompt)).warnings.join();
  for (const line of ['林岚全程背向镜头，眼底掠过一丝迟疑。','前景是窗，纯背影，眼神一变。',
    '全程背向镜头，不露脸，眼底掠过一丝迟疑。','纯背影，眼神一变，随后转身。']) {
    assert.match(scan(line), /眼神转折待核/u, line);
  }
  for (const prompt of ['纯背影离去。', '背对镜头，听见喊声后转身，眼神一变。', '纯背影，镜中看清眼神变化。',
    '纯背影走远。硬切演播室，主播眼底掠过迟疑。', '禁止纯背影。眼底掠过迟疑。']) {
    assert.doesNotMatch(scan(prompt), /眼神转折待核/u, prompt);
  }
});

test('导演：眩晕变焦按集统计，跨场仍提醒，跨集与普通推镜分开', () => {
  const zoom = (scene, ep) => annotated({ cameraMove: 'DOLLY_ZOOM', scene }, 6, ep);
  assert.match(inspectAnnotations(zoom('A'), annotated({}), zoom('B')), /眩晕变焦.*S01.*S03/u);
  assert.doesNotMatch(inspectAnnotations(zoom('A'), zoom('B', 'EP02'), annotated({ cameraMove: 'PUSH' }),
    item('避免眩晕变焦。'), { ...zoom('C'), collapsed: true }), /眩晕变焦/u);
});

test('导演：OiiOii 默认按 HappyWan 2–45s 校验，仅显式 magi-2 启用旧 20s 与 25fps 提示', () => {
  const defaultOiLong = analyzeShotDirectingRisks(
    item('26 秒，16:9，1080p，24fps。固定中景，林岚转身走向栈桥。', [], { duration: 26, channel: 'oiioii' }),
    {},
  );
  assert.deepEqual(defaultOiLong.errors, []);
  assert.match(defaultOiLong.warnings.join('\n'), /\[HappyWan 无效帧率\]/u);
  assert.doesNotMatch(defaultOiLong.warnings.join('\n'), /Magi-2/u);

  const explicitLegacyLong = analyzeShotDirectingRisks(
    item('24 秒，16:9，1080p，24fps。固定中景，林岚转身。Locked-off tripod shot, no cuts.', [], { duration: 24, channel: 'oiioii_magi2', modelLabel: 'OiiOii Magi-2' }),
    { syncPolicy: { oiioiiPrimaryModel: 'magi-2' } },
  );
  assert.match(explicitLegacyLong.errors.join('\n'), /\[双端分流违例\].*Magi-2/u);
  assert.match(explicitLegacyLong.warnings.join('\n'), /\[Magi-2 无效帧率\]/u);
});
