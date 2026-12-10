import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { SHA } from '../源码/存储.mjs';
import { readAdoptedEditorialHandoff } from '../源码/后期/采用版剪辑交接.mjs';
import { auditOpenFilmHandoff } from '../源码/后期/剪辑交接.mjs';
import { parseOpenFilmLook } from '../源码/后期/Look质检.mjs';
import { loadStoryboardItems, 解析看片回执 } from '../源码/盲审打包与回填.mjs';
import { 派生采用分集产物 } from '../源码/分集派生与核验.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 检查OpenFilm工程 } from '../源码/OpenFilm体检.mjs';
import { buildMasterAudioFilterGraph, isDuckTriggerEvent } from '../源码/后期/剪辑精修.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const TEST_BASE = path.join(ROOT, '工作室', '测试');

function makePng(width, height) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  return buf;
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=',
  'base64',
);

function seedEditorialFixture(temp, projectId) {
  const init = 初始化(temp, { 项目: projectId, 名称: '剪辑交接闭环测试' });
  const projDir = path.join(init.项目目录, '交付', 'OpenFilm工程', 'EP01_test');
  fs.mkdirSync(path.join(projDir, 'assets'), { recursive: true });
  const scriptText = '# 场1\n主角开口说话，切至演播室反应。\n';
  fs.writeFileSync(path.join(init.项目目录, 'EP01.md'), scriptText, 'utf8');
  const s1Bytes = Buffer.from('CLIP_S01_RAW');
  const s2Bytes = Buffer.from('CLIP_S02_RAW');
  const voBytes = Buffer.from('VOICE_S01_RAW');
  const swapBytes = Buffer.from('VOICE_SWAPPED_RAW');
  fs.writeFileSync(path.join(projDir, 'S01.mp4'), s1Bytes);
  fs.writeFileSync(path.join(projDir, 'S02.mp4'), s2Bytes);
  fs.writeFileSync(path.join(projDir, 'assets', 'vo1.wav'), voBytes);
  fs.writeFileSync(path.join(projDir, 'assets', 'swapped.wav'), swapBytes);
  const s1Sha = SHA(s1Bytes);
  const s2Sha = SHA(s2Bytes);
  const voSha = SHA(voBytes);

  let epId;
  let scriptId;
  运行项目(temp, projectId, true, ctx => {
    scriptId = 登记(ctx, { 类型: 'SC', 标题: '第1集定稿剧本', 幂等键: `${projectId}-sc` }).资产编号;
    保存(ctx, {
      资产编号: scriptId,
      版本号: '1.0.0',
      资产正文对象: { project_id: projectId, asset_id: scriptId, version: '1.0.0', type: 'SC', refs: [], data: {} },
      文件: [{ 相对路径: 'EP01.md', 来源相对路径: 'EP01.md' }],
    });
    采用版本(ctx, { 资产编号: scriptId, 版本号: '1.0.0', 依据: '冻结剧本' });

    epId = 登记(ctx, { 类型: 'EP', 标题: 'EP01', 幂等键: `${projectId}-ep` }).资产编号;
    保存(ctx, {
      资产编号: epId,
      版本号: '1.0.0',
      资产正文对象: {
        project_id: projectId,
        asset_id: epId,
        version: '1.0.0',
        type: 'EP',
        refs: [{ asset_id: scriptId, version: '1.0.0' }],
        data: {
          epNum: 1,
          episode: 'EP01',
          shots: [
            { seg: 'S01', duration: 4, prompt: '4s 主场' },
            { seg: 'S02', duration: 4, prompt: '4s 演播室' },
          ],
          editorialHandoff: {
            approvedBy: '导演审计测试',
            script: { assetId: scriptId, version: '1.0.0', sha256: SHA(scriptText) },
            publicOverlayDomains: ['live'],
            beats: [
              {
                beatId: 'b_voice',
                scriptRef: '场1',
                fact: '主角对白不能被零增益静音或换源',
                kind: 'required',
                shotIds: ['S01'],
                channels: ['sound'],
                protectedSources: [{ sha256: voSha, channel: 'sound', windowSec: [0.5, 2.5] }],
              },
              {
                beatId: 'b_studio',
                scriptRef: '场1',
                fact: '演播室反应镜头不得叠加直播弹幕',
                kind: 'required',
                shotIds: ['S02'],
                channels: ['picture'],
                protectedSources: [{ sha256: s2Sha, channel: 'picture', windowSec: [0, 2] }],
              },
            ],
            comments: [
              { commentId: 'C01', beatId: 'b_voice', allowedDomains: ['live'], user: '观众A', text: '稳了' },
            ],
          },
        },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.0.0', 依据: '初版采用' });
  });
  return { dir: init.项目目录, projDir, epId, s1Sha, s2Sha, voSha };
}

test('P0-1: readAdoptedEditorialHandoff 缺 ctx.db 时自动只读开库并正确返回，不报缺少项目数据库', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.audit-p01-'));
  try {
    const { dir, epId } = seedEditorialFixture(temp, 'AUDIT01');
    // CLI 后期命令传入的 ctx 不含 db 句柄
    const res = readAdoptedEditorialHandoff({ id: 'AUDIT01', dir }, epId, 'EP01');
    assert.equal(res.errors.length, 0, JSON.stringify(res.errors));
    assert.equal(res.adopted?.episodeAssetId, epId);
    assert.equal(res.adopted?.episodeVersion, '1.0.0');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('P0-4 / P1-P1 / P1-P2: 剪辑交接拦截全窗0增益静音、带合法弹幕的live_hud越域与Studio音频换源', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.audit-handoff-'));
  try {
    const { dir, projDir, epId, s2Sha, voSha } = seedEditorialFixture(temp, 'AUDIT02');
    const handoffInfo = readAdoptedEditorialHandoff({ id: 'AUDIT02', dir }, epId, 'EP01');
    assert.equal(handoffInfo.errors.length, 0, JSON.stringify(handoffInfo.errors));

    const timeline = {
      episodeId: 'EP01',
      episodeAssetId: epId,
      editorialIdentity: handoffInfo.adopted,
      fps: 24,
      shots: [
        { id: 'S01', pictureDomain: 'live', video: { src: 'S01.mp4', in: 0, out: 4, muted: true } },
        { id: 'S02', pictureDomain: 'studio', video: { src: 'S02.mp4', in: 0, out: 4, muted: false } },
      ],
      beatBindings: [
        { beatId: 'b_voice', clipId: 'vo_1', adoptedShotId: 'S01', channel: 'sound', aspect: '16:9', sourceWindowSec: [0.5, 2.5], frames: [12, 60], sourceSha256: voSha },
        { beatId: 'b_studio', clipId: 'S02', channel: 'picture', aspect: '16:9', sourceWindowSec: [0, 2], frames: [96, 144], sourceSha256: s2Sha },
      ],
      audioTracks: {
        vo: [{ id: 'vo_1', shotId: 'S01', src: 'assets/vo1.wav', at: 0, in: 0, out: 4 }],
        danmaku: [{ id: 'dm_vo1', src: 'assets/vo1.wav', at: 1.0, in: 0, out: 1.5, commentId: 'C01', speaker: '观众A' }],
      },
      comments: [
        {
          commentId: 'C01',
          text: '稳了',
          textFrames: [24, 48],
          trigger: { beatId: 'b_voice', frame: 12, audience: 'heard', action: '开口' },
          voice: { disposition: 'voiced', eventId: 'dm_vo1', speaker: '观众A', sourceSha256: voSha, allowedFrames: [24, 60] },
        },
      ],
    };

    const plan = {
      fps: 24,
      totalFrames: 192,
      solvedShots: [
        { id: 'S01', at: 0, startFrame: 0, endFrame: 96, assetRel: 'S01.mp4', clipIn: 0, clipOut: 4, speed: 1 },
        { id: 'S02', at: 4, startFrame: 96, endFrame: 192, assetRel: 'S02.mp4', clipIn: 0, clipOut: 4, speed: 1 },
      ],
      editorialOverlays: [
        {
          id: 'hud_1',
          windows: [
            {
              id: 'w_cross_studio',
              start: 0.5,
              end: 6.0, // 跨入 studio 域 (4..8s)，即使含合法 commentId C01 也必须拦截!
              comments: [{ commentId: 'C01', at: 1.0, end: 2.0, msg: '稳了', user: '观众A', voiceVip: true }],
            },
          ],
        },
      ],
      audioEvents: [
        { id: 'vo_1', track: 'vo', role: 'voice', shotId: 'S01', at: 0, inSec: 0, outSec: 4, speed: 1, volume: 1, srcRel: 'assets/vo1.wav', sourceSha256: voSha },
        { id: 'dm_vo1', track: 'danmaku', role: 'danmaku', at: 1.0, inSec: 0, outSec: 1.5, speed: 1, volume: 1, srcRel: 'assets/vo1.wav', sourceSha256: voSha },
      ],
      nativeClipBaseline: {
        vo_1: { attrs: { src: 'assets/vo1.wav#t=0,4' } },
        dm_vo1: { attrs: { src: 'assets/vo1.wav#t=0,1.5' } },
      },
    };

    const html = [
      '<!doctype html><html><body>',
      '<section id="track_main_picture">',
      '<video id="S01" src="S01.mp4#t=0,4" at="0" muted></video>',
      '<video id="S02" src="S02.mp4#t=0,4" at="4"></video>',
      '</section>',
      '<section id="track_hud"><iframe id="hud_1" src="hud.html" at="0" dur="8"></iframe></section>',
      '<section id="track_vo"><audio id="vo_1" src="assets/vo1.wav#t=0,4" at="0" overrides=\'[{"volume":[[0,0],[3,0],[4,1]]}]\'></audio></section>',
      '<section id="track_danmaku"><audio id="dm_vo1" src="assets/swapped.wav#t=0,1.5" at="1.0"></audio></section>',
      '</body></html>',
    ].join('');

    const res = auditOpenFilmHandoff({
      ctx: { id: 'AUDIT02', dir },
      projDir,
      timeline,
      plan,
      html,
      formal: true,
    });
    assert.ok(res.errors.some(e => e.includes('w_cross_studio') && e.includes('studio')), `应拦截跨入禁域的 live_hud 窗口: ${JSON.stringify(res.errors)}`);
    assert.ok(res.errors.some(e => e.includes('b_voice') && (e.includes('被剪掉') || e.includes('静音') || e.includes('无有效'))), `应拦截全窗 0 增益静音: ${JSON.stringify(res.errors)}`);
    assert.ok(res.errors.some(e => e.includes('C01') && e.includes('绑音')), `应拦截 Studio 音频换源: ${JSON.stringify(res.errors)}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('P1-P3: Look质检 24/25/30fps 单帧闪白中点 0 误杀', () => {
  for (const fps of [24, 25, 30]) {
    for (let f = 1; f <= 40; f++) {
      const start = f / fps;
      const end = (f + 1) / fps;
      const mid = (start + end) / 2;
      const stdout = [
        `! one flat color halfway through: ${mid.toFixed(3)}s (flash_clip)`,
        '✓ 10 frames drawn twice, in two shuffled orders: same t, same picture',
        '♪ mix -14.0 LUFS integrated · true peak -1.5 dBTP',
      ].join('\n');
      const parsed = parseOpenFilmLook({
        stdout,
        stderr: '',
        mode: 'preview',
        fps,
        windows: [{ type: 'impact', flatClipId: 'flash_clip', startFrame: f, endFrame: f + 1 }],
      });
      assert.equal(parsed.errors.length, 0, `fps=${fps} frame=${f} mid=${mid.toFixed(3)}s 不应误杀: ${JSON.stringify(parsed)}`);
    }
  }
});

test('P0-2 / P1-C7a / P2: HappyWan oiioii_composition 正确归类、看片回执计数互斥不双算 3B Flow', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.audit-hw-'));
  try {
    const init = 初始化(temp, { 项目: 'AUDIT03', 名称: 'HappyWan归类测试', 画幅: '9:16' });
    const oiDir = path.join(init.项目目录, '生产过程', '制作准备', 'OiiOii_EP01');
    fs.mkdirSync(oiDir, { recursive: true });
    const compPath = path.join(oiDir, 'oiioii_composition.json');
    fs.writeFileSync(compPath, JSON.stringify({
      nodes: [{
        client_id: 'c_hw_1',
        title: 'EP1-S01｜整场连拍',
        prompt: '35 秒，9:16，1080p。整场连拍动作自然推进。',
        generation_config: { duration: 35, resolution: '1080p', ratio: '9:16', model_version: 'happywan-1080p' },
        references: [],
      }],
    }, null, 2), 'utf8');

    const loaded = loadStoryboardItems(init.项目目录, compPath);
    assert.equal(loaded.items.length, 1);
    assert.equal(loaded.items[0].channel, 'oiioii_happywan');
    assert.match(loaded.items[0].modelLabel, /HappyWan/);

    const receiptPath = path.join(init.项目目录, 'receipt.md');
    fs.writeFileSync(receiptPath, [
      '<<<MEDIA_AUDIT_JSON>>>',
      JSON.stringify({
        verdict: 'REVISE',
        summary: '1条通过，1条Flow局修，1条补拍。',
        items: [
          { clip_id: 'S01.mp4', tier: '1_keep', summary: '正常通过', action: '保留' },
          { clip_id: 'S02.mp4', tier: '3_post_fix', flow_pack_hint: '重绘右下角乱码', summary: '局部文字瑕疵', action: 'Flow局部重绘' },
          { clip_id: 'S03.mp4', tier: '5_must_reroll', summary: '关键因果丢失', root_cause: 'prompt_bug', action: '补拍短段' },
        ],
      }, null, 2),
      '<<<END_MEDIA_AUDIT_JSON>>>',
    ].join('\n'), 'utf8');

    const parsed = 解析看片回执({ id: 'AUDIT03', dir: init.项目目录 }, { 回执: receiptPath });
    assert.equal(parsed.零积分消化数, 1);
    assert.equal(parsed.Flow局修积分消化数, 1);
    assert.equal(parsed.需拍板或重抽数, 1);
    assert.equal(parsed.零积分消化数 + parsed.Flow局修积分消化数 + parsed.需拍板或重抽数, 3);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('P1-C1 / P1-C7b: 派生采用分集产物校验 版本号 并在参考图替换字节后拒绝复活旧 hogi:// URI', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.audit-derive-'));
  try {
    const init = 初始化(temp, { 项目: 'AUDIT04', 名称: '派生测试', 画幅: '16:9' });
    const wsDir = path.join(init.项目目录, '生产过程', '制作准备', 'Toonflow工作区');
    const refFile = path.join(wsDir, '03_资产', 'hero.png');
    fs.mkdirSync(path.dirname(refFile), { recursive: true });
    fs.writeFileSync(refFile, makePng(640, 360));

    let epId;
    运行项目(temp, 'AUDIT04', true, ctx => {
      epId = 登记(ctx, { 类型: 'EP', 标题: 'EP01', 幂等键: 'audit04-ep1' }).资产编号;
      保存(ctx, {
        资产编号: epId,
        版本号: '1.0.0',
        资产正文对象: {
          project_id: 'AUDIT04',
          asset_id: epId,
          version: '1.0.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: 'EP01.json',
            oiioii_dir: 'OiiOii_EP01',
            shots: [{
              seg: 'EP1-S01',
              title: '冰缝突变',
              duration: 8,
              aspect_ratio: '16:9',
              model: 'HappyWan',
              resolution: '1080p',
              prompt: '8 秒，16:9，1080p。参考 @图片1 主角跃过冰缝。',
              refs: [{ mediaType: 'image', rel: '03_资产/hero.png' }],
            }],
          },
        },
      });
      采用版本(ctx, { 资产编号: epId, 版本号: '1.0.0', 依据: '初版采用' });

      // 传错 版本号 必须抛错，不可静默忽略!
      assert.throws(() => 派生采用分集产物(ctx, { 资产: epId, 版本号: '9.9.9' }), /9\.9\.9|版本/);

      const d1 = 派生采用分集产物(ctx, { 资产: epId, 版本号: '1.0.0' });
      assert.equal(d1.状态, 'ready');

      // 模拟旧版 drafts_result 缺少 refSha256s 且绑定旧 URI，然后替换磁盘图片字节并发布 1.1.0
      const drPath = path.join(wsDir, 'OiiOii_EP01', 'oiioii_drafts_result.json');
      const drObj = JSON.parse(fs.readFileSync(drPath, 'utf8'));
      drObj.mapping[0].refUris = ['hogi://image/old_stale_uri'];
      delete drObj.mapping[0].refSha256s;
      fs.writeFileSync(drPath, JSON.stringify(drObj, null, 2), 'utf8');

      fs.writeFileSync(refFile, Buffer.concat([makePng(640, 360), Buffer.from('NEW_BYTES_V2')]));
      保存(ctx, {
        资产编号: epId,
        版本号: '1.1.0',
        资产正文对象: {
          project_id: 'AUDIT04',
          asset_id: epId,
          version: '1.1.0',
          type: 'EP',
          refs: [],
          data: {
            episode: 'EP01',
            canvas_file: 'EP01.json',
            oiioii_dir: 'OiiOii_EP01',
            shots: [{
              seg: 'EP1-S01',
              title: '冰缝突变v2',
              duration: 8,
              aspect_ratio: '16:9',
              model: 'HappyWan',
              resolution: '1080p',
              prompt: '8 秒，16:9，1080p。参考 @图片1 主角跃过冰缝。',
              refs: [{ mediaType: 'image', rel: '03_资产/hero.png' }],
            }],
          },
        },
      });
      采用版本(ctx, { 资产编号: epId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '换图升版' });
      派生采用分集产物(ctx, { 资产: epId, 版本号: '1.1.0' });

      const compAfter = JSON.parse(fs.readFileSync(path.join(wsDir, 'OiiOii_EP01', 'oiioii_composition.json'), 'utf8'));
      assert.ok(
        !JSON.stringify(compAfter).includes('hogi://image/old_stale_uri'),
        '替换本地参考图后绝不能从旧 drafts_result 复活过期的 hogi:// URI',
      );

      // 连续二次派生（未上传前仍为 pending 占位 URI，同时历史跨集条目无 refSha256s）：同样绝不能复活旧 URI!
      const drAfter1 = JSON.parse(fs.readFileSync(drPath, 'utf8'));
      drAfter1.mapping.push({
        seg: 'EP00-OLD',
        ep: 'EP00',
        status: 'generated',
        refLocalPaths: ['03_资产/hero.png'],
        refUris: ['hogi://image/old_stale_uri'],
      });
      fs.writeFileSync(drPath, JSON.stringify(drAfter1, null, 2), 'utf8');
      派生采用分集产物(ctx, { 资产: epId, 版本号: '1.1.0' });
      const compAfter2 = JSON.parse(fs.readFileSync(path.join(wsDir, 'OiiOii_EP01', 'oiioii_composition.json'), 'utf8'));
      assert.ok(
        !JSON.stringify(compAfter2).includes('hogi://image/old_stale_uri'),
        '未上传前连续二次派生同样绝不能从无 SHA 历史条目复活旧 hogi:// URI',
      );
    });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('P1-C5 / P1-C8b / P1-C9 / OpenFilm .archived: 过窄参考图阻断、回退理由审计前缀、新剧默认9:16、归档工程跳过', () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.audit-misc-'));
  try {
    const initDefault = 初始化(temp, { 项目: 'AUDIT916', 名称: '默认竖屏新剧' });
    const policy = JSON.parse(fs.readFileSync(path.join(initDefault.项目目录, '配置', '同步规则.json'), 'utf8'));
    assert.equal(policy.aspectRatio, '9:16');

    运行项目(temp, 'AUDIT916', true, ctx => {
      const id = 登记(ctx, { 类型: 'WORLD', 标题: 'W', 幂等键: 'rb-test' }).资产编号;
      保存(ctx, { 资产编号: id, 版本号: '1.0.0', 资产正文对象: { project_id: 'AUDIT916', asset_id: id, version: '1.0.0', type: 'WORLD', refs: [], data: { content: 'v1' } } });
      保存(ctx, { 资产编号: id, 版本号: '1.1.0', 资产正文对象: { project_id: 'AUDIT916', asset_id: id, version: '1.1.0', type: 'WORLD', refs: [], data: { content: 'v2' } } });
      采用版本(ctx, { 资产编号: id, 版本号: '1.1.0', 依据: '升版' });
      采用版本(ctx, { 资产编号: id, 版本号: '1.0.0', 基于版本: '1.1.0', 允许回退: true, 依据: '确认需要回退到稳态版本' });
      const row = ctx.db.prepare('SELECT 依据 FROM 采用 WHERE 资产编号 = ?').get(id);
      assert.match(row.依据, /^\[应急回退:1\.1\.0->1\.0\.0\]/);
    });

    const tfDir = path.join(initDefault.项目目录, '生产过程', '制作准备', 'Toonflow工作区');
    fs.mkdirSync(path.join(tfDir, 'refs'), { recursive: true });
    fs.writeFileSync(path.join(tfDir, 'refs', 'narrow_strip.png'), makePng(200, 600));
    fs.writeFileSync(path.join(tfDir, 'refs', 'stub_1x1.png'), PNG_1X1);
    fs.writeFileSync(path.join(tfDir, 'refs', 'good_hd.png'), makePng(640, 360));

    const makeCanvas = (name, imgRel) => {
      const p = path.join(tfDir, name);
      fs.writeFileSync(p, JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          { id: 'i1', type: 'imageNode', data: { label: '参考', outputs: { image: { value: { url: imgRel } } } } },
          {
            id: 'v1',
            type: 'remote-videoGenerationNode',
            data: {
              label: 'EP1-S01｜测试',
              duration: 6,
              ratio: '9:16',
              resolution: '720p',
              model: ['newApiVideo', 'seedance2.5-720-max'],
              prompt: '6 秒，9:16，720p。参考 {{ref 1}}，0–6s：中景平推人物抬手。',
            },
          },
        ],
        edges: [{ id: 'e1', source: 'i1', target: 'v1', sourceHandle: 'image', targetHandle: 'in' }],
      }, null, 2), 'utf8');
      return p;
    };

    const repNarrow = auditStoryboardDirecting({ projectDir: initDefault.项目目录, sourceAbs: makeCanvas('c_narrow.json', 'refs/narrow_strip.png') });
    assert.ok(repNarrow.错误.some(e => e.includes('[参考图过窄阻断P0]') && e.includes('200x600')), JSON.stringify(repNarrow.错误));

    const repStub = auditStoryboardDirecting({ projectDir: initDefault.项目目录, sourceAbs: makeCanvas('c_stub.json', 'refs/stub_1x1.png') });
    assert.ok(!repStub.错误.some(e => e.includes('[参考图过窄阻断P0]')), JSON.stringify(repStub.错误));

    const repGood = auditStoryboardDirecting({ projectDir: initDefault.项目目录, sourceAbs: makeCanvas('c_good.json', 'refs/good_hd.png') });
    assert.ok(!repGood.错误.some(e => e.includes('[参考图过窄阻断P0]')), JSON.stringify(repGood.错误));

    const ofBase = path.join(initDefault.项目目录, '交付', 'OpenFilm工程');
    const activeDir = path.join(ofBase, 'EP01_active');
    const archDir = path.join(ofBase, 'EP00_warehouse');
    fs.mkdirSync(activeDir, { recursive: true });
    fs.mkdirSync(archDir, { recursive: true });
    fs.writeFileSync(path.join(activeDir, 'film.html'), '<html><body><video src="a.mp4"></video></body></html>', 'utf8');
    fs.writeFileSync(path.join(activeDir, 'a.mp4'), Buffer.from('00'));
    fs.writeFileSync(path.join(archDir, 'film.html'), '<html><body><video src="missing.mp4"></video></body></html>', 'utf8');
    fs.writeFileSync(path.join(archDir, '.archived'), '{"archived":true}', 'utf8');

    const autoCheck = 检查OpenFilm工程({ id: 'AUDIT916', dir: initDefault.项目目录 }, {});
    assert.equal(autoCheck.体检工程数, 1);
    assert.deepEqual(autoCheck.已跳过归档工程, ['交付/OpenFilm工程/EP00_warehouse']);

    const explicitCheck = 检查OpenFilm工程({ id: 'AUDIT916', dir: initDefault.项目目录 }, { 工程: '交付/OpenFilm工程/EP00_warehouse' });
    assert.equal(explicitCheck.体检工程数, 1);
    assert.equal(explicitCheck.状态, 'blocked');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('盲审回归: isDuckTriggerEvent 与 bgm_only 无触发器滤镜图零悬空输出口', () => {
  assert.equal(isDuckTriggerEvent({ section: 'track_vo_main' }), true);
  assert.equal(isDuckTriggerEvent({ section: 'track_vo_main', duckTrigger: false }), false);
  assert.equal(isDuckTriggerEvent({ section: 'track_bgm', duckTrigger: true }), false);
  assert.equal(isDuckTriggerEvent({ section: 'track_sfx' }), false);
  assert.equal(isDuckTriggerEvent({ section: 'track_sfx', duckTrigger: true }), true);

  // duckBgm 开启 + 含非触发 SFX 但 0 个 duckTrigger 时，bgm_only 不得生成悬空 [a2]
  const gNoTrig = buildMasterAudioFilterGraph(
    [
      { section: 'track_bgm', at: 0, in: 0, out: 4, volume: 0.5 },
      { section: 'track_sfx', at: 1, in: 0, out: 1, volume: 0.8 },
    ],
    { totalDuration: 4, audioMix: { duckBgm: true }, outputTarget: 'bgm_only' },
  );
  assert.ok(gNoTrig.includes('[a1]'));
  assert.ok(!gNoTrig.includes('[a2]'), `无触发器的 bgm_only 滤镜图不得留下悬空非 BGM 输出口 [a2]: ${gNoTrig}`);

  // 含默认人声轨 track_vo_main（未手写 duckTrigger:true）时，bgm_only 仍应执行侧链闪避
  const gWithVo = buildMasterAudioFilterGraph(
    [
      { section: 'track_bgm', at: 0, in: 0, out: 4, volume: 0.5 },
      { section: 'track_vo_main', at: 1, in: 0, out: 2, volume: 1.0 },
    ],
    { totalDuration: 4, audioMix: { duckBgm: true }, outputTarget: 'bgm_only' },
  );
  assert.ok(gWithVo.includes('sidechaincompress'), `常规 track_vo_main 应触发 bgm_only 侧链压乐: ${gWithVo}`);
});
