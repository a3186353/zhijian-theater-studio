import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { inspectDraft } from '../入口/专项预检.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { SHA } from '../源码/存储.mjs';
import { 检查关键帧出图, auditKeyframeImageGenNodes } from '../源码/制作送模四视图.mjs';

function png(width = 640, height = 360, xLine = width / 2, yLine = height / 2) {
  function chunk(tag, bytes) {
    const out = Buffer.alloc(bytes.length + 12);
    out.writeUInt32BE(bytes.length);
    out.write(tag, 4);
    bytes.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3 + 1, pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const i = y * stride + 1;
    if (y === yLine) pixels.fill(255, i, i + width * 3);
    else if (xLine >= 0) pixels.fill(255, i + xLine * 3, i + xLine * 3 + 3);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const image = { name:'示例.png', base64:png().toString('base64') };
const anchor = { ...image, name:'水墨.png', role:'画风锚点纯图', asset_id:'PJ901-MEDIA-002' };
const person = { ...image, role:'清晰四视图', asset_id:'PJ901-CHAR-001' };
const prompt = '仅继承本剧锚点图的渲染材质与画风笔触，不拷贝锚点角色身份。水墨人物。';
const check = fields => inspectDraft({ 专项:'美术', images:[image], ...fields });
const art = fields => check({ prompt, ownerTag:'PJ901-CHAR-001@1.0.0', images:[anchor], ...fields });

test('美术预检核角色、换装及空景模板原槽，保留已填内容和普通括号', () => {
  const text = fs.readFileSync(new URL('../资料来源/角色与场景生图实战模板.md', import.meta.url), 'utf8');
  const slots = new Set(text.match(/〔[^〔〕\r\n]+〕/gu));
  assert.ok(slots.size > 10);
  for (const slot of slots) assert.ok(check({ prompt:'画面 ' + slot }).错误.some(e => e.includes(slot)));
  assert.deepEqual(check({ prompt:'〔水墨〕【背面结构显式锁定】[冷光]（右手）' }).错误, []);
});

test('人物定妆、群像与材质返修核实附图的同剧编号，立项首图豁免须另核', () => {
  for (const role of ['角色定妆', '材质返修']) {
    assert.deepEqual(art({ role }).错误, []);
    assert.match(art({ role, images:[person] }).错误.join(), /缺本剧画风锚点/u);
    assert.match(art({ role, images:[{ ...anchor, asset_id:'PJ902-MEDIA-002' }] }).错误.join(), /PJ902.*PJ901/u);
    assert.match(art({ role, images:[{ ...anchor, assetId:'PJ902-MEDIA-002' }] }).错误.join(), /冲突/u);
    assert.match(art({ role, images:[{ ...anchor, base64:'YWJj' }] }).错误.join(), /PNG/u);
  }
  assert.match(art({ ownerTag:'PJ901-GRP-001', images:[image] }).错误.join(), /缺本剧/u);
  for (const fields of [{role:'人物定妆'},{subjectType:'CHAR'},{prompt:'制作四视图，保持位置。'}]) {
    const viaMedia={ownerTag:'PJ901-MEDIA-019',...fields};
    assert.match(art({...viaMedia,images:[image]}).错误.join(),/缺本剧画风锚点/);
    assert.deepEqual(art({...viaMedia,images:[anchor]}).错误,[]);
  }
  assert.deepEqual(art({ ownerTag:'PJ901-LOC-001', images:[image] }).错误, []);
  assert.deepEqual(art({ images:[{ ...anchor, assetId:'PJ901-MEDIA-002@1.0.0' }] }).错误, []);
  const first = art({ role:'立项首图', images:[] });
  assert.equal(first.状态, 'prechecked');
  assert.match(first.警告.join(), /豁免/u);
  assert.throws(() => check({ images:[] }), /缺少/u);
});

test('锚点职责只在提示词首句核对，缺少声明或移至第二句提示人工', () => {
  assert.doesNotMatch(art({}).警告.join(), /首句/u);
  for (const text of ['画一个新人物。' + prompt, '仅继承画风。', '不要参考人物。']) {
    const r = art({ prompt:text });
    assert.match(r.警告.join(), /首句/u);
    assert.equal(r.状态, 'prechecked');
  }
});

test('双参考换装核本人四视图与服装正背图的顺序，单图换装不要求服装图', () => {
  const outfit = { ...image, role:'服装正背图', name:'衣服.png' };
  const pair = (...images) => art({ role:'双参考换装', images:[...images, anchor] }).错误;
  assert.deepEqual(pair(person, outfit), []);
  assert.deepEqual(pair({ ...person, asset_id:'PJ901-CHAR-001@2.0.0' }, outfit), []);
  assert.match(pair({ ...person, assetId:'PJ901-CHAR-002' }, outfit).join(), /冲突/u);
  assert.match(pair(outfit, person).join(), /图 1.*图 2/u);
  assert.match(pair(person).join(), /图 2/u);
  assert.match(pair({ ...person, asset_id:'PJ901-CHAR-002' }, outfit).join(), /角色编号/u);
  assert.deepEqual(art({ role:'单图换装', images:[person, anchor] }).错误, []);
});

test('常驻空景实测横向比例与居中十字白线，错位、缺线提示复核，普通图豁免', () => {
  const warn = (bytes, role = '常驻空景') => check({ images:[{ ...image, role, base64:bytes.toString('base64') }] }).警告.join();
  assert.doesNotMatch(warn(png()), /2×2|16:9/u);
  assert.match(warn(png(640, 360, 250)), /2×2/u);
  assert.match(warn(png(640, 360, -1)), /2×2/u);
  assert.match(warn(png(640, 360, 320, -1)), /2×2/u);
  assert.match(warn(png(360, 640)), /16:9/u);
  assert.doesNotMatch(warn(png(360, 640, -1), '剧情首帧'), /2×2|16:9/u);
});

test('水墨清晰四视图核横向尺寸和同剧锚点，普通立绘不套用画板比例', () => {
  const board = { ...person, base64:png(360, 640).toString('base64') };
  const audit = (pic, ref = anchor) => art({ images:[pic, ref] });
  assert.doesNotMatch(audit(person).警告.join(), /16:9/u);
  assert.match(audit(board).警告.join(), /16:9/u);
  assert.match(audit(person, { ...anchor, asset_id:'PJ902-MEDIA-002' }).错误.join(), /PJ902/u);
  assert.doesNotMatch(audit({ ...board, role:'立绘' }).警告.join(), /16:9/u);
});

test('画风基准目录 CLI 实数 0、1、3、4 张并核格式与短边，忽略说明文档', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'art-dir-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const dir = path.join(root, '画风基准');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '说明.md'), '示例');
  const run = (folder = dir) => {
    const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../入口/专项预检.mjs'), '--图片目录', folder],
      { input:JSON.stringify({ 专项:'美术', id:'style' }), encoding:'utf8', windowsHide:true });
    return JSON.parse(result.stdout);
  };
  const write = (index, bytes = png()) => fs.writeFileSync(path.join(dir, index + '.png'), bytes);
  assert.match(run().错误.join(), /实有 0 张/u);
  write(1);
  assert.equal(run().指标.length, 1);
  fs.writeFileSync(path.join(dir, '旧图.webp'), '非送模图');
  assert.match(run().警告.join(), /未核格式/u);
  write(2, Buffer.from('bad'));
  assert.match(run().错误.join(), /PNG/u);
  write(2, png(640, 298));
  assert.match(run().错误.join(), /300px/u);
  write(2);
  write(3);
  assert.equal(run().状态, 'prechecked');
  write(4);
  assert.match(run().错误.join(), /实有 4 张/u);
  const alias = path.join(root, '别名', '画风基准');
  fs.mkdirSync(path.dirname(alias));
  fs.symlinkSync(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inspectDraft({ 专项:'美术' }, alias), /链接/u);
  assert.match(run(alias).错误.join(), /链接/u);
});

test('角色定妆生图词污染预检：拦截环形灯/彩光入瞳、水光肌油斑与 2D 写实毛孔，豁免防呆否定句及场景空景/首帧', () => {
  const baseLead = '仅继承本剧锚点图的渲染材质与画风笔触，不拷贝锚点角色身份。';

  // 1) 正向触发三类定妆污染告警
  const ringWarn = art({ role: '角色定妆', prompt: `${baseLead}3D 半写实角色设定图，双眼带明显环形灯高光与霓虹眼神光。` }).警告.join('\n');
  assert.match(ringWarn, /定妆入瞳光源污染提醒/u);

  const dewyWarn = art({ role: '清晰四视图', prompt: `${baseLead}3D 角色四视图，韩系水光肌皮肤配镜面油光质感。` }).警告.join('\n');
  assert.match(dewyWarn, /定妆肤质油斑风险提醒/u);

  const pore2dWarn = art({ role: '角色定妆', prompt: `${baseLead}精致 2D 赛璐璐韩漫平涂角色设定图，面部保留真实毛孔与清晰毛孔细节。` }).警告.join('\n');
  assert.match(pore2dWarn, /跨渲染宇宙材质冲突提醒/u);

  // 2) 标准生图实战模板中的正向防呆否定说明（无环形灯、无油亮水光、2D无写实毛孔、真人写实保微毛孔）零误报
  const cleanTemplateFilled = art({
    role: '角色定妆',
    prompt: `${baseLead}精致 2D 赛璐璐国漫角色设定图，双眼仅保留微弱自然的单点柔光眼神光（无环形灯圈光斑、无高饱和霓虹彩光入瞳），肤质呈克制柔哑光漫反射（无油亮水光镜面斑；2D 漫剧保持闭合净线与平涂色块净底且无写实毛孔噪点，真人写实保留偏哑光微毛孔细纹）。`,
  }).警告.join('\n');
  assert.doesNotMatch(cleanTemplateFilled, /定妆入瞳光源污染|定妆肤质油斑|跨渲染宇宙材质冲突/u);

  // 3) 真人写实定妆保留真实毛孔属合规，不报 2D 冲突
  const realHumanOk = art({
    role: '角色定妆',
    prompt: `${baseLead}真人写实电影级角色定妆图，哑光皮肤同时保留真实毛孔与细微皮肤纹理。`,
  }).警告.join('\n');
  assert.doesNotMatch(realHumanOk, /跨渲染宇宙材质冲突/u);

  // 4) 纯环境夜戏/赛博场景空景（LOC / 常驻空景）与剧情首帧/特效镜不受角色定妆规则误伤
  const cyberScene = check({
    ownerTag: 'PJ901-LOC-009@1.0.0',
    role: '常驻空景',
    images: [image],
    prompt: '2D 赛璐璐赛博夜市无人空景，街道上方悬挂环形灯牌与霓虹彩光，湿滑路面积水呈镜面油光反射。',
  }).警告.join('\n');
  assert.doesNotMatch(cyberScene, /定妆入瞳光源污染|定妆肤质油斑|跨渲染宇宙材质冲突/u);

  const vfxKeyframe = check({
    role: '剧情首帧',
    images: [image],
    prompt: '夜戏爆发特效镜，能量环形高光与彩光入瞳瞬间定格。',
  }).警告.join('\n');
  assert.doesNotMatch(vfxKeyframe, /定妆入瞳光源污染|定妆肤质油斑|跨渲染宇宙材质冲突/u);
});

function artBatch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-art-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'PJ851';
  初始化(root, { 项目: id, 名称: '试片', 画幅: '16:9' });
  const dir = path.join(root, '项目', id);
  function write(name, bytes) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    return { 路径: name, sha256: SHA(bytes) };
  }
  const sc = '# 第1集 寻人\n## 场 1｜海边\n灯下举起铜钥匙。\n深青奖卡亮起，余额 8,100。\n获速度提升三倍。';
  运行项目(root, id, true, ctx => {
    const key = 登记(ctx, { 类型: 'SC', 标题: '第1集 寻人' }).资产编号;
    保存(ctx, { 资产编号: key, 版本号: '1.0.0', 资产正文对象: { project_id: id, asset_id: key,
      type: 'SC', version: '1.0.0', refs: [], data: { content: sc } } });
    采用版本(ctx, { 资产编号: key, 版本号: '1.0.0', 依据: '测试采用' });
  });
  const blank = png(640, 360, -1, -1), mark = png();
  const 图源 = { 钥匙: write('钥匙.png', mark), 海边: write('海边.png', blank), 奖卡: write('UI7.png', png(640,360,100)) };
  write('配置/美术取用.json', JSON.stringify({
    通道上限: { imagegen: 5 },
    图源: { ...图源, 旧破衣: { ...write('旧破衣.png', png(640, 360, 50)), 限用: '仅比衣料，不作母版' } },
    界面母版: {
      奖卡: { 母版: '奖卡', 界面: '私域', 标识: ['UI7', '奖励'] },
    },
  }));
  const sheet = '美术/依据/出图单.md';
  const run = (body, pending = false, output) => {
    write(sheet, '# 第1集 1.0.0\n' + body);
    return 运行项目(root, id, false, ctx => {
      const count = () => ctx.db.prepare('SELECT total_changes() AS n').get().n;
      const before = count();
      const result = 检查关键帧出图(ctx, { 来源: sheet, 仅待生成: pending, 输出: output });
      assert.equal(count(), before);
      return result;
    });
  };
  const frame = '## KF_E01_01_START_提灯\n- @图片1：[海边](<../../海边.png>)\n- @图片2：[钥匙](<../../钥匙.png>)\n- 参考上限：5\n';
  const card = '### 第一批 UI7_奖励\n- @图片1：[奖卡](<../../UI7.png>)\n- 参考上限：5\n';
  return { write, run, frame, card, blank, mark, dir, root, id };
}
const promptBlock = s => '\x60\x60\x60text\n' + s + '\n\x60\x60\x60\n';

test('美术物理硬检通用不写死单集：查实物、通道上限、分层不打架、带前缀UI与限用提示', t => {
  const { run, frame, write, blank } = artBatch(t);
  const good = frame + promptBlock('@图片1 的海边，参考 @图片2 提灯。');
  assert.equal(run(good).状态, 'passed');
  // 换任意普通集/标题名无需在 JSON 写死原句，也能正常通过物理硬检
  assert.equal(run(good.replace('提灯', '新集任意镜头')).状态, 'passed');
  // 超出通道上限必须拦截并提示换通道或显式分层
  const overCap = run(frame.replace('- 参考上限：5', '- 参考上限：1') + promptBlock('@图片1 @图片2 提灯。'));
  assert.match(overCap.错误.join(), /参考容量/u);
  // 显式标注制作方式：分层时，不互相死锁（允许分层各自只挂该层参考）
  const layered = '## KF_E01_01_人物层\n- 制作方式：分层\n- 参考上限：2\n- @图片1：[海边](<../../海边.png>)\n' + promptBlock('只做人物支撑层 @图片1');
  assert.equal(run(layered).状态, 'passed');
  // 不存在/越界参考图必须拦截
  assert.match(run(good.replace('钥匙.png', '不存在.png')).错误.join(), /美术实物/u);
  assert.match(run(good.replace('钥匙.png', '../越界.png')).错误.join(), /美术实物/u);
  // 挂入限用旧图给出明确警告
  const limited = run(frame.replace('钥匙.png', '旧破衣.png') + promptBlock('@图片1 参考 @图片2'));
  assert.match(limited.警告.join(), /美术限用/u);
  assert.equal(run('无任务').状态, 'blocked');
  // 登记图源被同名篡改立即报美术依据阻断
  write('钥匙.png', blank);
  assert.match(run(good).错误.join(), /对照实物/u);
});

test('同编号底图不能免检角色道具。显式局修核遮罩像素0漂移，独立审图记录与SHA联动', t => {
  const same = auditKeyframeImageGenNodes({ items: [{ id: 'KF_E01_01', refs: [{ file: 'KF_E01_01.png' }],
    prompt: '明月握铜钥匙，露出正脸。' }], catalog: { characters: ['明月'], props: [] } });
  assert.match(same.errors.join(), /角色参考不全/u);
  const { run, frame, write, mark, blank } = artBatch(t);
  const src = frame + '- 制作方式：局修\n- 遮罩：遮罩.png\n候选 · [图](<../关键帧/新图.png>)\n' + promptBlock('修 @图片1 天空，锁 @图片2。');
  write('美术/依据/遮罩.png', mark);
  const dest = '美术/关键帧/新图.png';
  const destInfo = write(dest, mark);
  const ok = run(src);
  assert.deepEqual(ok.错误, []);
  assert.equal(ok.状态, 'pending_review');
  assert.equal(ok.待看图数, 1);
  // 独立审图通过（按 SHA-256 绑定）后状态转 passed；一旦改图（SHA 变）自动回到 pending_review
  write('生产过程/制作准备/静帧验收记录.json', JSON.stringify({
    records: [{ sha256: destInfo.sha256, episode:1, shot:'S01', position:'start', 对照摘要:ok.美术核对[0].对照摘要, status: 'approved', reviewer: '独立审图子代理', note: '1:1 无穿帮' }],
  }));
  const reviewedOk = run(src);
  assert.equal(reviewedOk.状态, 'passed',reviewedOk.错误.join());
  assert.match(run(src.replace('天空','海面')).错误.join(),/对照摘要/u);
  assert.equal(reviewedOk.待看图数, 0);
  // 独立审图退回则直接阻断
  write('生产过程/制作准备/静帧验收记录.json', JSON.stringify({
    records: [{ sha256: destInfo.sha256, status: 'rejected', reviewer: '独立审图子代理', note: '右腿穿帮' }],
  }));
  assert.match(run(src).错误.join(), /静帧退回.*右腿穿帮/u);
  // 坏 JSON 静帧验收记录不能崩流程，应转成可读阻断错误
  write('生产过程/制作准备/静帧验收记录.json', '{broken json');
  assert.match(run(src).错误.join(), /静帧验收.*解析失败/u);
  // 清理审图记录，验证局修硬门禁
  write('生产过程/制作准备/静帧验收记录.json', JSON.stringify({ records: [] }));
  assert.equal(run(src, true).已检关键帧数, 0);
  assert.match(run(src.replace('- 遮罩：遮罩.png', '')).错误.join(), /局修遮罩/u);
  write(dest, png(480, 360));
  assert.match(run(src).错误.join(), /局修尺寸/u);
  write(dest, png(640, 360, 120));
  const drift = run(src);
  assert.match(drift.错误.join(), /遮罩外改动/u);
  assert.notEqual(ok.美术核对[0].对照摘要, drift.美术核对[0].对照摘要);
  write('美术/依据/遮罩.png', blank);
  assert.match(run(src).错误.join(), /无有效局部范围/u);
});

test('界面核漏单、带前缀命名不绕过、母版实绑与公私域，不再靠关键词误杀', t => {
  const { run, frame, card, write, mark } = artBatch(t);
  // 带「第一批」前缀的 UI 节点不再绕过检查，且提示词写「仅改数字」不会误触发局修遮罩
  const good = card + promptBlock('@图片1 仅改数字为 8,100，禁止使用晶核。');
  assert.equal(run(good).状态, 'passed');
  // 漏挂已定调母版必须拦
  assert.match(run(good.replace('UI7.png', '海边.png')).错误.join(), /UI母版/u);
  // 公私域冲突必须拦
  assert.match(run(good.replace('- @图片1','- 界面归属：公播\n- @图片1')).错误.join(), /UI权限/u);
  // 未登记的新 UI 编号必须拦（要求先定调两案拍板）
  assert.match(run(good.replace('UI7_奖励', 'UI70_新卡')).错误.join(), /UI继承/u);
  // 散落未入出图单的界面图照常拦截
  write('美术/界面/UI7_奖励.png', mark);
  const r = run(frame + promptBlock('@图片1 海边，@图片2 为参考。'));
  assert.match(r.错误.join(), /漏列资产.*UI7/u);
  const after = run(frame + promptBlock('海边') + good.replace('- @图片1', '候选 · [图](<../界面/UI7_奖励.png>)\n- @图片1'));
  assert.deepEqual(after.错误, []);
  assert.equal(after.待看图数, 1);
});

test('同屏对照只引用原件，隔离过程图，对转义和输出路径作保护', t => {
  const { run, frame, write, blank, dir } = artBatch(t);
  write('美术/过程.png', blank);
  write('美术/关键帧/候选.png', blank);
  const src = frame + '过程参照 · [图](<../过程.png>)\n' + promptBlock('海边') +
    frame.replace('提灯', '提灯<script>').replace('../../海边.png', '../过程.png') +
    '候选 · [图](<../关键帧/候选.png>)\n' + promptBlock('保留海边和钥匙');
  const result = run(src, false, '美术/对照.html');
  assert.equal(result.待看图数, 1);
  assert.equal(result.美术核对[1].一代底图, '海边.png');
  const html = fs.readFileSync(path.join(dir, '美术/对照.html'), 'utf8');
  assert.match(html, /1 张候选.*1 张过程图/u);
  assert.doesNotMatch(html, /<script>/iu);
  const links = [...html.matchAll(/src="([^"]+)"/gu)];
  assert.ok(links.length >= 3);
  for (const [, uri] of links) assert.ok(fs.existsSync(path.resolve(dir, '美术', decodeURIComponent(uri))));
  assert.throws(() => run(src, false, '海边.png'), /覆盖/u);
  assert.throws(() => run(src, false, '美术/依据/出图单.md'), /覆盖/u);
});

test('美术联检补齐反例：配置损坏硬阻断、通道容量统一（大小写与画布）、非标准标题不漏检、空复用合成拦截与审图缺项冲突', t => {
  const { run, frame, card, write, blank, mark, dir, root, id } = artBatch(t);

  // 1) 损坏 配置/美术取用.json 必须硬阻断（不再仅警告放行）
  write('配置/美术取用.json', '{broken');
  const badCfg = run(card.replace('UI7.png', '海边.png') + promptBlock('@图片1 挂错母版'));
  assert.equal(badCfg.状态, 'blocked');
  assert.match(badCfg.错误.join('\n'), /配置文件解析失败/u);
  // 移走配置时，UI 任务无法核准母版，必须阻断
  fs.rmSync(path.join(dir, '配置/美术取用.json'));
  const noCfg = run(card + promptBlock('@图片1 测试无配置'));
  assert.equal(noCfg.状态, 'blocked');
  assert.match(noCfg.错误.join('\n'), /未找到 配置\/美术取用\.json/u);

  // 恢复合法配置
  const b2 = artBatch(t);
  for (let i = 1; i <= 6; i++) b2.write(`r${i}.png`, png(640, 360, 20 * i));
  const sixRefs = [1, 2, 3, 4, 5, 6].map(i => `- @图片${i}：[图${i}](<../../r${i}.png>)`).join('\n');

  // 2) 参考容量大小写统一：imagegen 与 ImageGen 挂 6 张图均阻断
  const capLower = b2.run(`## KF_E01_01_测试\n- 工具：imagegen\n${sixRefs}\n` + promptBlock('@图片1 @图片2 @图片3 @图片4 @图片5 @图片6'));
  assert.match(capLower.错误.join('\n'), /参考容量/u);
  const capUpper = b2.run(`## KF_E01_01_测试\n- 工具：ImageGen\n${sixRefs}\n` + promptBlock('@图片1 @图片2 @图片3 @图片4 @图片5 @图片6'));
  assert.match(capUpper.错误.join('\n'), /参考容量/u);

  // 画布节点写 工具/model 为 imagegen 挂 6 张图（未另写参考上限）同样必须拦截
  const canvasRel = '生产过程/制作准备/Toonflow工作区/12 制作｜测试.json';
  const imgNodes = [1, 2, 3, 4, 5, 6].map(i => ({
    id: `img-${i}`, type: 'imageNode', data: { label: `图${i}`, filePath: `../../../r${i}.png` },
  }));
  const edges = [1, 2, 3, 4, 5, 6].map(i => ({ id: `e${i}`, source: `img-${i}`, target: 'gen-1' }));
  b2.write(canvasRel, JSON.stringify({
    toonflowCanvas: true,
    nodes: [...imgNodes, {
      id: 'gen-1', type: 'imageGenerationNode',
      data: { label: 'KF_E01_02_画布超限', model: '["provider","ImageGen"]', prompt: '{{ref 1}} {{ref 2}} {{ref 3}} {{ref 4}} {{ref 5}} {{ref 6}}' },
    }],
    edges,
  }));
  const canvasRep = 运行项目(b2.root, b2.id, false, ctx => 检查关键帧出图(ctx, { 来源: canvasRel }));
  assert.equal(canvasRep.状态, 'blocked');
  assert.match(canvasRep.错误.join('\n'), /参考容量/u);

  // 3) 混合出图单含非标准标题「P2｜蓝色天浆果」引用不存在图片，不得漏检
  const mixed = b2.frame + promptBlock('@图片1 海边 @图片2 钥匙')
    + '\n## P2｜蓝色天浆果\n- 制作方式：整图\n- @图片1：[缺图](<../../不存在的天浆果.png>)\n' + promptBlock('@图片1 蓝色天浆果');
  const mixedRep = b2.run(mixed);
  assert.equal(mixedRep.已检关键帧数, 2);
  assert.equal(mixedRep.状态, 'blocked');
  assert.match(mixedRep.错误.join('\n'), /P2｜蓝色天浆果.*不存在/u);

  // 4) 空合成 / 空原图复用任务（只有标题和制作方式）必须阻断
  const emptyReuse = b2.run('## KF_E01_03_空复用\n- 制作方式：原图复用\n');
  assert.equal(emptyReuse.状态, 'blocked');
  assert.match(emptyReuse.错误.join('\n'), /空复用项/u);
  const emptyComp = b2.run('## KF_E01_04_空合成\n- 制作方式：合成\n');
  assert.equal(emptyComp.状态, 'blocked');
  assert.match(emptyComp.错误.join('\n'), /空合成项/u);

  // 5) 静帧验收记录只写 approved 无审图人/依据 或 同摘要冲突，均不能判通过
  const outInfo = b2.write('美术/关键帧/单图.png', b2.blank);
  const oneTask = b2.frame + '候选 · [图](<../关键帧/单图.png>)\n' + promptBlock('@图片1 海边 @图片2 钥匙');
  b2.write('生产过程/制作准备/静帧验收记录.json', JSON.stringify({
    records: [{ sha256: outInfo.sha256, status: 'approved' }],
  }));
  const missingReviewer = b2.run(oneTask);
  assert.equal(missingReviewer.状态, 'blocked');
  assert.match(missingReviewer.错误.join('\n'), /静帧缺项/u);
  assert.equal(missingReviewer.待看图数, 1);

  b2.write('生产过程/制作准备/静帧验收记录.json', JSON.stringify({
    records: [
      { sha256: outInfo.sha256, status: 'rejected', reviewer: '审图A', note: '穿帮', reviewedAt: '2026-12-22T09:00:00Z' },
      { sha256: outInfo.sha256, status: 'approved', reviewer: '审图B', note: '通过', reviewedAt: '2026-12-21T09:00:00Z' },
    ],
  }));
  const conflicted = b2.run(oneTask);
  assert.equal(conflicted.状态, 'blocked');
  assert.match(conflicted.错误.join('\n'), /静帧冲突/u);

  // 6) 静帧验收记录同时写 records 和 记录 双键 -> 结构无效必须阻断
  b2.write('生产过程/制作准备/静帧验收记录.json', JSON.stringify({
    records: [{ sha256: outInfo.sha256, status: 'approved', reviewer: 'A', note: 'ok' }],
    记录: [{ sha256: outInfo.sha256, status: 'rejected', reviewer: 'B', note: 'bad' }],
  }));
  const dualKey = b2.run(oneTask);
  assert.equal(dualKey.状态, 'blocked');
  assert.match(dualKey.错误.join('\n'), /不可同时包含 records 与 记录/u);

  // 7) 通道最长键优先：同时配 imagegen:5 与 imagegen_pro:8 时，imagegen_pro 挂 6 张图不误被 imagegen 截断
  //    且显式 UI 编号（如 UI64）命中后不被其他用途的通用关键词（如「鉴别卡」）串扰双匹配
  const b3 = artBatch(t);
  for (let i = 1; i <= 6; i++) b3.write(`p${i}.png`, png(640, 360, 20 * i));
  const mA = b3.write('UI56.png', png(640, 360, 140));
  const mB = b3.write('UI44.png', png(640, 360, 180));
  b3.write('配置/美术取用.json', JSON.stringify({
    通道上限: { imagegen: 5, imagegen_pro: 8 },
    图源: { UI56: mA, UI44: mB },
    界面母版: {
      双目标预警: { 母版: 'UI56', 界面: '私域', 标识: ['UI56', 'UI64', '双目标'] },
      单品鉴宝: { 母版: 'UI44', 界面: '私域', 标识: ['UI44', 'UI71', '鉴别卡'] },
    },
  }));
  const sixProRefs = [1, 2, 3, 4, 5, 6].map(i => `- @图片${i}：[图${i}](<../../p${i}.png>)`).join('\n');
  const proOk = b3.run(`## KF_E01_09_高容量通道\n- 工具：imagegen_pro\n${sixProRefs}\n` + promptBlock('@图片1 @图片2 @图片3 @图片4 @图片5 @图片6'));
  assert.equal(proOk.状态, 'passed');
  const ui64NoCollide = b3.run('## UI64_丛林利齿虎与莽角牛猎杀鉴别卡_2K\n- 制作方式：套版\n- 界面归属：私域\n- @图片1：[UI56](<../../UI56.png>)\n');
  assert.equal(ui64NoCollide.状态, 'passed', ui64NoCollide.错误.join('\n'));
});

test('明确编号不得被用途、公私域或模糊词覆盖，UI 母版配置残缺须报错', t => {
  const { run, write, card, dir, blank } = artBatch(t);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '配置/美术取用.json'), 'utf8'));
  const original = card + promptBlock('@图片1 模板');
  const wrong = original.replace('UI7.png', '海边.png');
  for (const bad of [{}, { 界面母版: {} }, { 查表: {} }, { 通道上限: { imagegen: 5, ImageGen: 8 } },
    { 界面母版: { 奖卡: { 标识: ['UI7'], 界面: '私域', 母版: [] } } },
    { 界面母版: { 奖卡: { 标识: ['UI7'], 界面: '私域' } } },
    { 图源: { 奖卡: { 路径: '海边.png' } } },
    { 图源: { 奖卡: { 路径: '海边.png', sha256: false } } }]) {
    write('配置/美术取用.json', JSON.stringify(Object.keys(bad).length ? { ...cfg, ...bad } : {}));
    const rep = run(wrong);
    assert.equal(rep.状态, 'blocked', JSON.stringify(bad));
    assert.match(rep.错误.join(), /配置文件|对照实物/u);
  }
  cfg.图源.公播 = write('角标.png', blank);
  cfg.界面母版.演播室 = { 母版: '公播', 界面: '公播', 标识: ['UI66B', '角标'] };
  write('配置/美术取用.json', JSON.stringify(cfg));
  const ui = '## UI66B_演播室角标\n- 制作方式：套版\n- 界面归属：公播\n- @图片1：[角标](<../../角标.png>)\n';
  assert.equal(run(ui).状态, 'passed');
  const longTitle = ui.replace('## UI66B', '## ' + '稿'.repeat(28) + 'UI66B');
  assert.equal(run(longTitle).状态, 'passed', '标题截断不能把 UI66B 误认成 UI66');
  const pair = run(ui.replace('UI66B', 'UI-01｜UI31B'));
  assert.equal(pair.错误.filter(e => e.includes('UI继承')).length, 1);
  const privateSwap = ui.replace('公播', '私域\n- 美术用途：奖卡').replace('角标.png', 'UI7.png');
  const errors = run(privateSwap).错误.join();
  for (const tag of ['UI权限', 'UI用途', 'UI母版']) assert.ok(errors.includes(tag), errors);
  assert.match(run(original.replace('UI7_奖励', 'UI999_奖励')).错误.join(), /UI继承/u);
  assert.match(run(original.replace('UI7_奖励', 'UI_999_奖励')).错误.join(), /UI继承/u);
});

test('参考容量按精确通道、模型和声明上限共同核对，未知容量不得无声通过', t => {
  const { root, id, dir, write, run } = artBatch(t);
  const config = JSON.parse(fs.readFileSync(path.join(dir, '配置/美术取用.json'), 'utf8'));
  config.通道上限['gpt-image-2.6-flare'] = 16;
  write('配置/美术取用.json', JSON.stringify(config));
  const nRefs = Array.from({ length: 17 }, (_, i) => write('图' + i + '.png', png(640, 360, 200 + i)));
  const audit = (fields, n = 6) => {
    const inputs = nRefs.slice(0, n);
    const canvasObj = {
      nodes: [...inputs.map((f, i) => ({ type: 'imageNode', id: 'i' + i, data: { url: f.路径 } })),
        { type: 'imageGenerationNode', id: 'out', data: { label: 'LOC-01', prompt: '原样保留空景', ...fields } }],
      edges: inputs.map((f, i) => ({ id: 'e' + i, source: 'i' + i, target: 'out' })),
    };
    return 运行项目(root, id, false, ctx => auditKeyframeImageGenNodes({ ctx, projectDir: dir, canvasObj }));
  };
  for (const fields of [{}, { 工具: '未知通道' }, { model: 'imagegenesis' }]) {
    assert.match(audit(fields).errors.join(), /参考容量待核/u);
  }
  for (const model of ['["newApiImage","gpt-image-2.6-flare"]', ['供应商', 'gpt-image-2.6-flare'],
    { model: 'gpt-image-2.6-flare' }]) {
    assert.equal(audit({ model }, 16).status, 'passed');
    assert.match(audit({ model }, 17).errors.join(), /参考容量/u);
    assert.match(audit({ model, 工具: 'ImageGen' }).errors.join(), /参考容量/u);
  }
  assert.match(audit({ 工具: '未知', model: 'ImageGen', 参考上限: 20 }).errors.join(), /参考容量/u);
  assert.equal(audit({ 参考上限: 6 }).status, 'passed');
  const md = '## LOC-01\n- 工具：gpt-image-2.6-flare\n- 模型：ImageGen\n'
    + nRefs.slice(0, 6).map((f, i) => '- @图片' + (i + 1) + '：../../' + f.路径).join('\n')
    + '\n' + promptBlock('@图片1 @图片2 @图片3 @图片4 @图片5 @图片6');
  assert.match(run(md).错误.join(), /参考容量.*上限 5/u);
  assert.equal(run('## KF_E01_01\n- 制作方式：原图复用\n- @图片1：../../海边.png\n').状态, 'passed');
});
