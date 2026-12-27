import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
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
import { 检查OpenFilm工程, auditTimelineFilterAndSpeedHazards, collectVoiceBgmSnrWarnings } from '../源码/OpenFilm体检.mjs';
import { auditProjectAssetParity } from '../源码/上下文审计.mjs';
import { cleanEpisodeProjectResidue } from '../源码/后期/收尾清理.mjs';
import { buildMasterAudioFilterGraph, isDuckTriggerEvent } from '../源码/后期/剪辑精修.mjs';
import { renderLiveHudPage } from '../源码/后期/HUD模板.mjs';
import { buildAssContent, wrapAssSubtitleText, 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';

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
          { clip_id: 'S02.mp4', tier: '3_post_fix', repair_in_sec: 1.0, repair_out_sec: 4.5, flow_pack_hint: '重绘右下角乱码', summary: '局部文字瑕疵', action: 'Flow局部重绘' },
          { clip_id: 'S03.mp4', tier: '5_must_reroll', summary: '关键因果丢失', root_cause: 'causal_missing', action: '补拍短段' },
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

test('叠层与混音引擎修缮回归: live_hud 坐标对齐、silenceDrops 多轨/duckDb、系统字幕与单条 marginV、防拆词折行、3位小数帧对齐', async () => {
  // 1. live_hud: .danmaku-dock 下沉至 bottom:168px / height:220px，baseCardY 对齐真实底边且无 948 硬编码
  const liveHtml = renderLiveHudPage({
    duration: 10,
    fps: 24,
    width: 1920,
    height: 1080,
    tempText: '异星寒林 -14℃',
    windows: [
      { start: 0.5, end: 4.0, tempText: '旧巴熊洞 · 暖火', comments: [{ at: 1.0, msg: '测试VIP', voiceVip: true }] },
    ],
  });
  assert.ok(liveHtml.includes('.danmaku-dock { left: 50px; bottom: 168px; width: 980px; height: 220px;'), '1080p danmaku-dock 应下沉至 bottom:168px / height:220px');
  assert.ok(!liveHtml.includes('const baseCardY = 948'), '不得再出现硬编码偏移 948px');
  assert.ok(liveHtml.includes('vpBottomY: 912') && liveHtml.includes('const baseCardY = dockBottomY + dmShiftY + y;'), 'GOLD_RIM_MOTES 应使用缓存零回流底边坐标且兜底 1080-168=912');
  assert.ok(liveHtml.includes('"tempText": "旧巴熊洞 · 暖火"') && liveHtml.includes('w.tempText ?? TIMELINE_CFG.tempText'), '窗口级 tempText 覆写应完整生效');
  // 1b. v5.4.3+ 根治右上角抽搐、帧内回流、GPU合成MPO冲突与顶部粒子禁区回归锁
  assert.ok(/\.dock-stage\s*\{[^}]*position:\s*absolute;/u.test(liveHtml), '.dock-stage 必须用 position:absolute 锚定 #liveLayer 而非浏览器 viewport');
  assert.ok(!/\.dock-stage\s*\{[^}]*preserve-3d/u.test(liveHtml), '.dock-stage 应去除 preserve-3d 避免 D3D11 MPO 合成冲突');
  assert.ok(/\.likes-dock\s*\{[^}]*position:\s*absolute;/u.test(liveHtml), '.likes-dock 必须用 position:absolute 锚定 #liveLayer');
  assert.ok(liveHtml.includes('html[data-pass="combined"] .plate-bg,') && liveHtml.includes('mix-blend-mode: normal !important;'), 'live_hud combined 预览应禁用无效 backdrop-filter 与 mix-blend-mode:screen 防 Electron D3D11 MPO 闪烁');
  assert.ok(liveHtml.includes('{ x: 1684, y: 220, w: 220, h: 660 }'), 'LIVE_ZONES 右侧粒子区必须避开顶部铭牌区（y>=160px）');
  assert.ok(liveHtml.includes('float surfNodes = 0.0;'), '3D 地球应关闭 540p 下易闪点的表面显隐白点');
  assert.ok(liveHtml.includes('width: 1920,') && liveHtml.includes('height: 1080,'), 'window.film 应声明显式 width/height 使 OpenFilm 识别为 reflows:false');
  assert.ok(liveHtml.includes('disableFlicker: true') && liveHtml.includes('smoothExit: true'), 'live_hud 必须关闭 2 帧故障闪黑并启用同步渐隐退场');
  assert.ok(liveHtml.includes('satBackMask = smoothstep(-0.8, 1.4, satRp.y)'), '3D 地球卫星背面遮挡必须使用 smoothstep 渐变消除 1 帧硬跳');
  assert.ok(liveHtml.includes('lockStablePlateWidths()') && liveHtml.includes('measureStaticGeometry()'), 'live_hud 必须预锁跨窗文本宽度并缓存静态几何坐标');
  const scriptMatch = liveHtml.match(/<script type="module">([\s\S]*?)<\/script>/u);
  assert.ok(scriptMatch?.[1], 'live_hud 应包含可校验的 module 脚本');
  const frameBodyIdx = scriptMatch[1].indexOf('frame(t) {');
  assert.ok(frameBodyIdx > 0, '应存在 window.film.frame(t)');
  const frameBody = scriptMatch[1].slice(frameBodyIdx);
  assert.ok(!frameBody.includes('getBoundingClientRect('), 'window.film.frame(t) 内严禁每帧调用 getBoundingClientRect 触发强制回流');
  assert.ok(!frameBody.includes('.style.height ='), 'window.film.frame(t) 内严禁每帧改 .style.height（应改用 scaleY）');
  assert.ok(!frameBody.includes('.style.left ='), 'window.film.frame(t) 内严禁每帧改 .style.left（应改用 translate3d）');
  assert.ok(!frameBody.includes('easeOutBack('), 'live_hud 四角括弧入场严禁使用 easeOutBack 过冲扫穿铭牌');
  assert.ok(!frameBody.includes('rotateY('), 'live_hud 顶栏滑入应保持纯 2D translate3d 避免 3D 合成闪烁');
  assert.ok(frameBody.includes('if (RENDER_PASS !== \'base\' && fxDirty)'), 'fxGlowCanvas 必须带 fxDirty 守卫避免空帧全屏 clearRect 标脏');
  assert.ok(frameBody.indexOf('const nextTempText =') < frameBody.indexOf('telPlate.style.transform ='), 'tempText 更新必须在写 telPlate.style.transform 之前完成');

  const tmpDir = fs.mkdtempSync(path.join(TEST_BASE, '.overlay-fixer-reg-'));
  try {
    const tmpScript = path.join(tmpDir, 'live_hud_check.mjs');
    fs.writeFileSync(tmpScript, scriptMatch[1], 'utf8');
    execFileSync(process.execPath, ['--check', tmpScript], { stdio: 'pipe' });

    // 2. silenceDrops 支持 duckDb 别名 + tracks:['bgm','ambience'] + duckTrigger:false 弹幕不触发压乐 + 真实 FFmpeg 实测压低
    assert.equal(isDuckTriggerEvent({ section: 'track_vo_danmaku' }), true);
    assert.equal(isDuckTriggerEvent({ section: 'track_vo_danmaku', duckTrigger: false }), false);

    const dropGraph = buildMasterAudioFilterGraph(
      [
        { id: 'bgm1', section: 'track_bgm', at: 0, in: 0, out: 3.0, duration: 3.0, volume: 0.6 },
        { id: 'amb1', section: 'track_ambience', at: 0.5, in: 0, out: 2.5, duration: 2.5, volume: 0.6 },
        { id: 'dm1', section: 'track_vo_danmaku', at: 1.0, in: 0, out: 1.0, duration: 1.0, volume: 0.5, preset: 'danmaku_l', duckTrigger: false },
      ],
      {
        totalDuration: 3.0,
        audioMix: {
          duckBgm: { splitBand: true, splitHz: 180, threshold: 0.045, ratio: 2.8, attackMs: 25, releaseMs: 260 },
          silenceDrops: [{ at: 1.2, duration: 0.6, duckDb: -24, tracks: ['bgm', 'ambience'], fadeOutMs: 25, fadeInMs: 25 }],
        },
      },
    );
    assert.ok(!dropGraph.includes('sidechaincompress'), '全部弹幕设 duckTrigger:false 且无其他触发轨时不应触发侧链压死 BGM');
    assert.ok(dropGraph.includes('stereotools=balance_out=-0.14'), 'danmaku_l 预设应带轻左声像');
    assert.ok(dropGraph.includes('[a2_pre]') && dropGraph.includes('0.0631'), 'silenceDrops 应支持 duckDb(-24dB≈0.0631) 并作用于 track_ambience');

    // 实测 FFmpeg 运行：仅 ambience + bgm 双轨在 [1.2, 1.8] 均被 duckDb:-24 压低 ≥ 18dB
    const bins = resolveMediaBinaries();
    const ambOnlyDropGraph = buildMasterAudioFilterGraph(
      [{ id: 'amb1', section: 'track_ambience', at: 0.4, in: 0, out: 2.6, duration: 2.6, volume: 0.5 }],
      {
        totalDuration: 3.0,
        audioMix: {
          silenceDrops: [{ at: 1.2, duration: 0.6, duckDb: -24, tracks: ['bgm', 'ambience'], fadeOutMs: 25, fadeInMs: 25 }],
        },
      },
    );
    const ambDropWav = path.join(tmpDir, 'amb_drop.wav');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-t', '3.0', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
      '-f', 'lavfi', '-t', '2.6', '-i', 'sine=frequency=440:sample_rate=48000',
      '-filter_complex', ambOnlyDropGraph,
      '-map', '[aout]', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le',
      ambDropWav,
    ], { env: bins.env });
    const readRms = (wavAbs, s, e) => {
      const r = spawnSync(bins.ffmpeg, ['-hide_banner', '-nostats', '-ss', String(s), '-to', String(e), '-i', wavAbs, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-'], { encoding: 'utf8', env: bins.env });
      const vals = [...String(r.stderr || '').matchAll(/RMS level dB:\s*([-\d.]+)/giu)].map(m => Number(m[1]));
      return vals[vals.length - 1];
    };
    const ambBefore = readRms(ambDropWav, 0.55, 1.05);
    const ambDuring = readRms(ambDropWav, 1.30, 1.70);
    const ambAfter = readRms(ambDropWav, 1.95, 2.50);
    assert.ok(ambDuring < ambBefore - 18 && ambDuring < ambAfter - 18, `ambience 在 silenceDrop 窗内应被压低 ≥18dB: before=${ambBefore} during=${ambDuring} after=${ambAfter}`);

    // 3. ASS 字幕样式 MobileSystem (冰青色) vs MobileInner (暖淡金色)、单条 marginV/fontSize、语义防拆词折行
    const assText = buildAssContent('EP05_test', [
      { start: 0.5, end: 2.0, text: '主角内心独白。', style: 'inner' },
      { start: 2.2, end: 4.5, text: '检测到天浆果，返还20积分每千克。', style: 'system', marginV: 20, fontSize: 64 },
      { start: 5.0, end: 7.0, text: '手写\\N强制换行', style: 'main' },
    ], {}, { width: 1920, height: 1080 });
    assert.ok(assText.includes('Style: MobileInner,') && assText.includes(',&H00B8E6FF,'), 'MobileInner 应为 ASS BGR 暖淡金色 (&H00B8E6FF)');
    assert.ok(assText.includes('Style: MobileSystem,') && assText.includes(',&H00FFEC88,'), 'MobileSystem 应为 ASS BGR 冰青色 (&H00FFEC88)');
    assert.ok(assText.includes(',MobileSystem,,0,0,20,,{\\fs64}'), '单条字幕应支持 marginV 覆写列与 fontSize 覆盖标签');
    assert.ok(assText.includes('手写\\N强制换行'), '手写 \\N 短句应原样保留');

    const w1 = wrapAssSubtitleText('咱闺女以后不得去京市认婆婆啊？', 12);
    assert.ok(!w1.includes('去京\\N市'), `不得拆断「京市」: ${w1}`);
    const w2 = wrapAssSubtitleText('说实话，你是冲人家属优先分配去的吧？', 16);
    assert.ok(!w2.includes('冲人家\\N属') && w2.startsWith('说实话，\\N'), `应优先在逗号断行且不拆断「家属」: ${w2}`);
    const w3 = wrapAssSubtitleText('被小猴子拿石头砸得哇哇叫的武道！', 14);
    assert.ok(!w3.includes('拿\\N石头'), `不得拆断动宾「拿石头」: ${w3}`);

    // 4. shots 3 位小数 out (122/24 = 5.083333 -> 写 5.083) 不再触发 Math.floor 丢 1 帧
    const init = 初始化(tmpDir, { 项目: 'IP_FALIGN', 名称: '帧对齐回归测试' });
    const projDir = path.join(init.项目目录, '交付', 'OpenFilm工程', 'EP_FALIGN');
    fs.mkdirSync(path.join(projDir, 'raw'), { recursive: true });
    const clipPath = path.join(projDir, 'raw', 'clip_8s.mp4');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=24:d=6.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an',
      clipPath,
    ], { env: bins.env });
    fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_FALIGN',
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [
        { id: 'S1_122f', video: { src: 'raw/clip_8s.mp4', in: 0, out: 5.083, muted: true } },
        { id: 'S2_97f', video: { src: 'raw/clip_8s.mp4', in: 1.042, out: 5.083, muted: true } },
      ],
    }, null, 2), 'utf8');
    const comp = await 编译时间线({ id: 'IP_FALIGN', dir: init.项目目录 }, { 工程: projDir, 跳过体检: true });
    assert.equal(comp.状态, 'passed');
    assert.equal(comp.总帧数, 122 + 97, `3 位小数帧边界写法应精准对齐 122+97=219 帧，不得丢 1 帧（实得 ${comp.总帧数}）`);
    const plan = JSON.parse(fs.readFileSync(path.join(projDir, '.pipeline-cache', 'compiled_plan.json'), 'utf8'));
    assert.equal(plan.solvedShots[0].durationFrames, 122);
    assert.equal(plan.solvedShots[0].speed, 1);
    assert.equal(plan.solvedShots[1].durationFrames, 97);
    assert.equal(plan.solvedShots[1].speed, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C2–C5 门禁回归: 光流融脸/eval=frame抖动/低码压黑/人声BGM信噪比/弹幕压主角/收尾孤岛资产扫描', () => {
  // C2 & C3: filter / speed / CRF / brightness crush hazards
  const badTimeline = {
    render: { crf: 23 },
    shots: [
      { id: 'S_jitter', video: { src: 'a.mp4', vf: 'scale=iw*1.04:ih*1.04:eval=frame,minterpolate=mi_mode=mci' } },
      { id: 'S_crush', video: { src: 'b.mp4', vf: 'eq=brightness=-0.18:contrast=1.1' } },
      { id: 'S_clean', video: { src: 'c.mp4', vf: 'curves=all=0/0 0.5/0.55 1/1' } },
    ],
  };
  const hz = auditTimelineFilterAndSpeedHazards(badTimeline);
  assert.ok(hz.some(w => w.includes('[像素抖动风险C2]') && w.includes('S_jitter')), `应拦截 eval=frame 抖动: ${hz}`);
  assert.ok(hz.some(w => w.includes('[光流融脸风险C2]') && w.includes('S_jitter')), `应拦截 minterpolate 融脸: ${hz}`);
  assert.ok(hz.some(w => w.includes('[画质压缩风险C3]') && w.includes('CRF=23')), `应拦截高 CRF 糊块: ${hz}`);
  assert.ok(hz.some(w => w.includes('[暗部压死风险C3]') && w.includes('S_crush')), `应拦截 eq 压黑: ${hz}`);
  assert.ok(!hz.some(w => w.includes('S_clean')), `正常 curves 镜头不得误报: ${hz}`);

  const tmpDir = fs.mkdtempSync(path.join(TEST_BASE, '.audit-c2c5-'));
  try {
    // C4: VO vs BGM low SNR + Danmaku louder than lead VO
    const bins = resolveMediaBinaries();
    const quietVo = path.join(tmpDir, 'vo_quiet.wav');
    const loudDm = path.join(tmpDir, 'dm_loud.wav');
    const loudBgm = path.join(tmpDir, 'bgm_loud.wav');
    execFileSync(bins.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-t', '2.0', '-i', 'sine=frequency=440:sample_rate=48000', '-af', 'volume=-22dB', '-ar', '48000', '-ac', '1', quietVo], { env: bins.env });
    execFileSync(bins.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-t', '1.2', '-i', 'sine=frequency=520:sample_rate=48000', '-af', 'volume=-12dB', '-ar', '48000', '-ac', '1', loudDm], { env: bins.env });
    execFileSync(bins.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-t', '3.0', '-i', 'sine=frequency=220:sample_rate=48000', '-af', 'volume=-16dB', '-ar', '48000', '-ac', '2', loudBgm], { env: bins.env });

    const snrWarns = collectVoiceBgmSnrWarnings({
      projDir: tmpDir,
      timeline: { audioMix: { duckBgm: false } },
      voiceItems: [
        { id: 'vo_1', section: 'vo_main', src: 'vo_quiet.wav', absPath: quietVo, volume: 1, clipStart: 0, clipEnd: 1.8, start: 0.2, end: 2.0 },
        { id: 'vo_2', section: 'vo_main', src: 'vo_quiet.wav', absPath: quietVo, volume: 1, clipStart: 0, clipEnd: 1.8, start: 2.2, end: 4.0 },
        { id: 'dm_1', section: 'danmaku_l', src: 'dm_loud.wav', absPath: loudDm, volume: 1, clipStart: 0, clipEnd: 1.0, start: 4.2, end: 5.2 },
      ],
      bgmItems: [
        { id: 'bgm_1', section: 'bgm', src: 'bgm_loud.wav', absPath: loudBgm, volume: 1, clipStart: 0, clipEnd: 3.0, start: 0.0, end: 3.0 },
      ],
      getBins: () => bins,
    });
    assert.ok(snrWarns.some(w => w.includes('[弹幕压过主角人声C4]') && w.includes('dm_1')), `应拦截弹幕压过主角: ${snrWarns}`);
    assert.ok(snrWarns.some(w => w.includes('[人声配乐信噪比偏低C4]') && w.includes('vo_1')), `应拦截 BGM 压人声: ${snrWarns}`);

    // C5: Orphan footage & unfrozen 终版2K首帧 / UI_*.png
    const init = 初始化(tmpDir, { 项目: 'AUDIT_C5', 名称: '孤岛资产测试' });
    const projDir = init.项目目录;
    const rawClipDir = path.join(projDir, '生产过程', '回片素材', 'EP5_5.4.0');
    const tfDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
    const kfFinalDir = path.join(tfDir, '03_资产', '分集关键帧', 'EP5', '终版2K首帧');
    const uiDir = path.join(tfDir, '03_资产', 'UI与HUD');
    fs.mkdirSync(rawClipDir, { recursive: true });
    fs.mkdirSync(path.join(tfDir, '02_回片'), { recursive: true });
    fs.mkdirSync(kfFinalDir, { recursive: true });
    fs.mkdirSync(uiDir, { recursive: true });
    fs.writeFileSync(path.join(rawClipDir, 'orphan_clip.mp4'), 'stub');
    fs.writeFileSync(path.join(kfFinalDir, 'KF_ORPHAN_2K.png'), makePng(64, 64));
    fs.writeFileSync(path.join(uiDir, 'UI_ORPHAN_CARD.png'), makePng(64, 64));
    // Seed one adopted MEDIA so SQLite media audit activates
    const seededImg = path.join(uiDir, 'UI_SEEDED.png');
    fs.writeFileSync(seededImg, makePng(64, 64));
    运行项目(tmpDir, 'AUDIT_C5', true, ctx => {
      const reg = 登记(ctx, { 类型: 'MEDIA', 标题: '种子媒体', 幂等键: 'c5-seed' });
      保存(ctx, {
        资产编号: reg.资产编号,
        版本号: '1.0.0',
        文件: [{ 相对路径: 'UI_SEEDED.png', 来源相对路径: path.relative(projDir, seededImg).replace(/\\/g, '/') }],
        资产正文对象: { project_id: 'AUDIT_C5', asset_id: reg.资产编号, type: 'MEDIA', version: '1.0.0', refs: [], data: { 附件列表: [{ 文件: 'UI_SEEDED.png' }] } },
      });
      采用版本(ctx, { 资产编号: reg.资产编号, 版本号: '1.0.0', 依据: '测试种子' });
    });
    const c5Issues = auditProjectAssetParity(projDir, tmpDir);
    assert.ok(c5Issues.some(i => i.includes('orphan_clip.mp4')), `应检出孤岛回片: ${c5Issues}`);
    assert.ok(c5Issues.some(i => i.includes('KF_ORPHAN_2K.png')), `应检出未冻结终版2K首帧: ${c5Issues}`);
    assert.ok(c5Issues.some(i => i.includes('UI_ORPHAN_CARD.png')), `应检出未冻结UI卡: ${c5Issues}`);
    assert.ok(!c5Issues.some(i => i.includes('UI_SEEDED.png')), `已冻结采用资产不得误报: ${c5Issues}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('C6–C8 门禁与安全收尾清理回归: STATE滞后阻断/验收看板滞后/四源零引用清理与SHA保护中转目录', () => {
  const tmpDir = fs.mkdtempSync(path.join(TEST_BASE, '.audit-c6c8-'));
  try {
    const init = 初始化(tmpDir, { 项目: 'AUDIT_C68', 名称: '收尾C6C8测试' });
    const projDir = init.项目目录;
    const finalDir = path.join(projDir, '交付', '定稿成片');
    const setDir = path.join(projDir, '制作资料', '剧情与设定');
    const boardDir = path.join(projDir, '文档', '验收看板');
    fs.mkdirSync(finalDir, { recursive: true });
    fs.mkdirSync(setDir, { recursive: true });
    fs.mkdirSync(boardDir, { recursive: true });

    // C6 & C7: 定稿双母版比看板新 5 分钟，且 STATE-001 仍把第 5 集标为「在制待终剪」
    const htmlPath = path.join(boardDir, 'AUDIT_C68_Toonflow验收看板.html');
    fs.writeFileSync(path.join(boardDir, '生成验收看板.mjs'), '// gen', 'utf8');
    fs.writeFileSync(htmlPath, '<html>old</html>', 'utf8');
    const oldTime = new Date(Date.now() - 300_000);
    fs.utimesSync(htmlPath, oldTime, oldTime);

    fs.writeFileSync(path.join(finalDir, 'AUDIT_正剧第5集_正式定稿_1080p_纯净母版.mp4'), 'clean');
    fs.writeFileSync(path.join(finalDir, 'AUDIT_正剧第5集_正式定稿_1080p_手机大字字幕版.mp4'), 'sub');
    const statePath = path.join(setDir, 'STATE-001_状态.md');
    fs.writeFileSync(statePath, '| 集 | 说明 |\n| --- | --- |\n| **新第 5 集** *(在制待终剪)* | 旧合并态 |\n', 'utf8');

    const bad = auditProjectAssetParity(projDir, tmpDir);
    assert.ok(bad.some(i => i.includes('收尾状态滞后C6') && i.includes('第 5 集')), `应拦截 STATE-001 滞后: ${bad}`);
    assert.ok(bad.some(i => i.includes('收尾看板滞后C7')), `应拦截过期 HTML 看板: ${bad}`);

    // 修复 STATE-001 并刷新 HTML 看板 mtime 后清零
    fs.writeFileSync(statePath, '| 集 | 说明 |\n| --- | --- |\n| **新第 5 集 5.4.7** *(1080p 正式定稿)* | 已定稿 |\n', 'utf8');
    const nowTime = new Date(Date.now() + 1000);
    fs.utimesSync(htmlPath, nowTime, nowTime);
    const fixed = auditProjectAssetParity(projDir, tmpDir);
    assert.ok(!fixed.some(i => i.includes('收尾状态滞后C6') || i.includes('收尾看板滞后C7')), `修复后不应误报: ${fixed}`);

    // C8: 零引用清理、.pipeline-cache 保留 JSON、SHA-256 校验通过删重复 / 不符强保护
    const epProj = path.join(projDir, '交付', 'OpenFilm工程', 'EP5_FINAL');
    fs.mkdirSync(path.join(epProj, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(epProj, '.pipeline-cache', 'clips'), { recursive: true });
    fs.mkdirSync(path.join(epProj, '.openfilm', 'cache'), { recursive: true });
    fs.writeFileSync(path.join(epProj, 'film.html'), '<video src="assets/used.mp4"></video>', 'utf8');
    fs.writeFileSync(path.join(epProj, 'assets', 'used.mp4'), 'USED_VIDEO');
    fs.writeFileSync(path.join(epProj, 'assets', 'unused_old.wav'), 'OLD_UNUSED');
    fs.writeFileSync(path.join(epProj, '.pipeline-cache', 'compiled_plan.json'), '{"ok":true}', 'utf8');
    fs.writeFileSync(path.join(epProj, '.pipeline-cache', 'clips', 'tmp_render.mp4'), 'BIG_TEMP');
    fs.writeFileSync(path.join(epProj, '.openfilm', 'cache', 'x.bin'), 'CACHE');

    const dupDir = path.join(projDir, '生产过程', '回片素材', 'EP5_MATCHED');
    const unvDir = path.join(projDir, '生产过程', '回片素材', 'EP5_MISMATCH');
    const arcDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片', '第5集');
    fs.mkdirSync(dupDir, { recursive: true });
    fs.mkdirSync(unvDir, { recursive: true });
    fs.mkdirSync(arcDir, { recursive: true });
    fs.writeFileSync(path.join(dupDir, 'shot_a.mp4'), 'EXACT_BYTES_A');
    fs.writeFileSync(path.join(arcDir, 'shot_a.mp4'), 'EXACT_BYTES_A');
    fs.writeFileSync(path.join(unvDir, 'shot_b.mp4'), 'NEW_BYTES_B');
    fs.writeFileSync(path.join(arcDir, 'shot_b.mp4'), 'DIFFERENT_BYTES_B');

    const dry = cleanEpisodeProjectResidue({ projDir, episodeProjDir: epProj, dryRun: true });
    assert.equal(dry.unreferencedAssets.length, 1);
    assert.equal(dry.verifiedDuplicateTransferDirs.length, 1);
    assert.equal(dry.protectedUnverifiedTransferDirs.length, 1);
    assert.ok(fs.existsSync(path.join(epProj, 'assets', 'unused_old.wav')), 'dryRun 不得删盘');

    const execRes = cleanEpisodeProjectResidue({ projDir, episodeProjDir: epProj, dryRun: false, planSha256: dry.planSha256 });
    assert.equal(execRes.unreferencedAssets.length, 1);
    assert.ok(fs.existsSync(path.join(epProj, 'assets', 'used.mp4')), '被引用的媒体必须保留');
    assert.ok(!fs.existsSync(path.join(epProj, 'assets', 'unused_old.wav')), '零引用废媒体应已清理');
    assert.ok(fs.existsSync(path.join(epProj, '.pipeline-cache', 'compiled_plan.json')), 'compiled_plan.json 必须保留');
    assert.ok(!fs.existsSync(path.join(epProj, '.pipeline-cache', 'clips', 'tmp_render.mp4')), '体积缓存 mp4 应已清理');
    assert.ok(!fs.existsSync(dupDir), 'SHA-256 100% 吻合的重复中转目录应已移除');
    assert.ok(fs.existsSync(path.join(unvDir, 'shot_b.mp4')), 'SHA-256 不符的中转原片必须强保护保留');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('subtitleStyleDefaults: 横屏编译时间线自动继承项目大字字幕默认配置且支持单集覆盖', async () => {
  const tmpDir = fs.mkdtempSync(path.join(TEST_BASE, '.audit-subdef-'));
  try {
    const bins = resolveMediaBinaries();
    const init = 初始化(tmpDir, { 项目: 'IP_SUBDEF', 名称: '大字字幕继承测试' });
    fs.mkdirSync(path.join(init.项目目录, '配置'), { recursive: true });
    fs.writeFileSync(path.join(init.项目目录, '配置', '同步规则.json'), JSON.stringify({
      subtitleStyleDefaults: {
        mainFontSize: 104,
        innerFontSize: 98,
        systemFontSize: 98,
        spacing: 1.5,
        mainOutline: 7.2,
        innerOutline: 6.8,
        systemOutline: 6.8,
        mainShadow: 3.2,
        innerShadow: 2.8,
        systemShadow: 2.8,
        marginL: 56,
        marginR: 56,
        marginV: 56,
      },
    }, null, 2), 'utf8');
    const projDir = path.join(init.项目目录, '交付', 'OpenFilm工程', 'EP_SUBDEF');
    fs.mkdirSync(path.join(projDir, 'raw'), { recursive: true });
    const clipPath = path.join(projDir, 'raw', 'clip_3s.mp4');
    execFileSync(bins.ffmpeg, [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=3.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', clipPath,
    ], { env: bins.env });
    fs.writeFileSync(path.join(projDir, 'timeline.json'), JSON.stringify({
      schemaVersion: '1.0',
      episodeId: 'EP_SUBDEF',
      fps: 24,
      width: 1920,
      height: 1080,
      subtitleStyle: { mainFontSize: 100 },
      shots: [{ id: 'S1', video: { src: 'raw/clip_3s.mp4', in: 0, out: 2.5, muted: true } }],
      subtitles: [{ start: 0.2, end: 1.8, text: '测试大字默认继承', style: 'main' }],
    }, null, 2), 'utf8');
    const comp = await 编译时间线({ id: 'IP_SUBDEF', dir: init.项目目录 }, { 工程: projDir, 跳过体检: true });
    assert.equal(comp.状态, 'passed');
    const assText = fs.readFileSync(path.join(projDir, 'exports', 'EP_SUBDEF_1080p_手机字幕.ass'), 'utf8');
    assert.match(assText, /^Style: MobileMain,[^,]+,100,.*?,1\.5,0,1,7\.2,3\.2,2,56,56,56,1$/m, `单集显式 mainFontSize=100 应覆盖默认 104: ${assText}`);
    assert.match(assText, /^Style: MobileInner,[^,]+,98,.*?,1\.5,0,1,6\.8,2\.8,2,56,56,56,1$/m, `未覆盖的 innerFontSize 应继承默认 98: ${assText}`);
    assert.match(assText, /^Style: MobileSystem,[^,]+,98,.*?,1\.5,0,1,6\.8,2\.8,2,56,56,56,1$/m, `未覆盖的 systemFontSize 应继承默认 98: ${assText}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
