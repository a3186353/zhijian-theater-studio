import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { 文件摘要 } from '../源码/存储.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { 派生采用分集产物, resolveEpisodeShotVideoRoute } from '../源码/分集派生与核验.mjs';
import { auditStoryboardDirecting } from '../源码/导演体检.mjs';
import { 构建原片索引 } from '../源码/画布预览.mjs';
import { 导出看片盲审包, parseMediaAuditReply, 解析看片回执 } from '../源码/盲审打包与回填.mjs';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { 提取按需知识卡 } from '../源码/编剧备稿.mjs';
import { parseScriptForDirector } from '../源码/导演备镜.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STUDIO_CLI = path.join(ROOT, '工作室', '入口', '工作室.mjs');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeSolidPng(width, height, rgb = [40, 120, 200]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x++) {
      raw[off + 1 + x * 3] = rgb[0];
      raw[off + 1 + x * 3 + 1] = rgb[1];
      raw[off + 1 + x * 3 + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeWav(seconds, sampleRate = 8000) {
  const numSamples = Math.round(seconds * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function runCli(tmpRoot, args) {
  return spawnSync(process.execPath, [STUDIO_CLI, ...args], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_ROOT: tmpRoot },
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('清单02：缺定稿剧本时，分镜质检、离线同步与在线同步均统一阻断，补绑剧本后放行', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-02-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const init = 初始化(tmpRoot, { 项目: 'CHK02', 名称: '缺剧本统一阻断剧', 画幅: '9:16' });
  const projDir = init.项目目录;
  fs.writeFileSync(path.join(projDir, '配置', '同步规则.json'), JSON.stringify({
    aspectRatio: '9:16',
    enableOiiOii: false,
  }, null, 2), 'utf8');

  const voiceAbs = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', 'v1.wav');
  fs.mkdirSync(path.dirname(voiceAbs), { recursive: true });
  fs.writeFileSync(voiceAbs, makeWav(2.0));

  let epId = '';
  let canvasRel = '';
  运行项目(tmpRoot, 'CHK02', true, ctx => {
    epId = 登记(ctx, { 类型: 'EP', 标题: '第1集', 幂等键: 'chk02-ep1' }).资产编号;
    保存(ctx, {
      资产编号: epId,
      版本号: '1.0.0',
      资产正文对象: {
        project_id: 'CHK02', asset_id: epId, version: '1.0.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01',
          shots: [{
            seg: 'EP01-S01', duration: 8, ratio: '9:16', resolution: '720p',
            refs: [{ mediaType: 'audio', rel: '04_声音/v1.wav' }],
            prompt: '8 秒，9:16，720p。0-8s：雪夜巷口，林默低声 {{ref 1}}[画内开口]：“今晚必须把门锁死。”',
          }],
        },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.0.0', 依据: '初版未绑剧本' });
    const d = 派生采用分集产物(ctx, { 资产: epId, 纯Toonflow: true });
    const rawC = d.派生画布 || d.画布文件;
    canvasRel = path.isAbsolute(rawC) ? path.relative(projDir, rawC).replace(/\\/g, '/') : rawC;
  });

  // 1) 公开 CLI 分镜质检 -> exit 1 + [缺少对账剧本P0]
  const qaCli = runCli(tmpRoot, ['质检', '分镜工程', '--项目', 'CHK02', '--资产', epId, '--json']);
  assert.equal(qaCli.status, 1);
  assert.ok(qaCli.stdout.includes('[缺少对账剧本P0]'), qaCli.stdout);

  // 2) 公开 CLI 离线同步 -> exit 1 + [缺少对账剧本P0]
  const syncOffCli = runCli(tmpRoot, ['sync', '--check', '--offline', '--项目', 'CHK02', '--json']);
  assert.equal(syncOffCli.status, 1, syncOffCli.stdout);
  const syncOffJson = JSON.parse(syncOffCli.stdout);
  assert.equal(syncOffJson.结果.送生成交接结论, 'blocked_by_director_qa');
  assert.ok(syncOffJson.结果.导演体检摘要.阻断预览.some(s => s.includes('[缺少对账剧本P0]')));

  // 3) 在线同步（纯 Toonflow 无需远端 OiiOii）-> 同样阻断，严禁签发 technical_verified
  const syncOnlineBlocked = await 运行项目(tmpRoot, 'CHK02', false, ctx => 同步检查(ctx, { offline: false }));
  assert.equal(syncOnlineBlocked.状态, 'blocked');
  assert.equal(syncOnlineBlocked.技术核验通过, false);
  assert.equal(syncOnlineBlocked.送生成交接结论, 'blocked_by_director_qa');

  // 4) 补齐剧本绑定后 -> 全部恢复通过
  const scriptRel = '制作资料/剧本/第1集/EP01_剧本.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  fs.writeFileSync(path.join(projDir, scriptRel), '# 第 1 集《封门》\n## 场 1｜雪夜巷口\n**林默〔开口〕**　今晚必须把门锁死。\n', 'utf8');
  const scriptSha = 文件摘要(path.join(projDir, scriptRel)).sha256;

  运行项目(tmpRoot, 'CHK02', true, ctx => {
    保存(ctx, {
      资产编号: epId,
      版本号: '1.1.0',
      资产正文对象: {
        project_id: 'CHK02', asset_id: epId, version: '1.1.0', type: 'EP', refs: [],
        data: {
          episode: 'EP01', script_file: scriptRel, script_sha256: scriptSha,
          shots: [{
            seg: 'EP01-S01', duration: 8, ratio: '9:16', resolution: '720p',
            refs: [{ mediaType: 'audio', rel: '04_声音/v1.wav' }],
            prompt: '8 秒，9:16，720p。0-8s：雪夜巷口，林默低声 {{ref 1}}[画内开口]：“今晚必须把门锁死。”',
          }],
        },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '补绑剧本' });
    fs.copyFileSync(path.join(ctx.dir, canvasRel), path.join(ctx.dir, '独立回读.json'));
    派生采用分集产物(ctx, { 资产: epId, 纯Toonflow: true, 内存画布: '独立回读.json' });
  });

  assert.equal(runCli(tmpRoot, ['质检', '分镜工程', '--项目', 'CHK02', '--资产', epId, '--json']).status, 0);
  assert.equal(runCli(tmpRoot, ['sync', '--check', '--offline', '--项目', 'CHK02', '--json']).status, 0);
  const syncOnlineOk = await 运行项目(tmpRoot, 'CHK02', false, ctx => 同步检查(ctx, { offline: false }));
  assert.equal(syncOnlineOk.技术核验通过, true);
  assert.equal(syncOnlineOk.送生成交接结论, 'technical_verified');
});

test('清单03：20 句定稿漏拍 1 句（95%）必须逐句硬阻断并在同步结果中指出缺句，20/20 与合法豁免放行', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-03-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const init = 初始化(tmpRoot, { 项目: 'CHK03', 名称: '全量台词兑现剧' });
  const projDir = init.项目目录;
  fs.writeFileSync(path.join(projDir, '配置', '同步规则.json'), JSON.stringify({ aspectRatio: '9:16', enableOiiOii: false }, null, 2), 'utf8');
  const voiceAbs = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '04_声音', 'v1.wav');
  fs.mkdirSync(path.dirname(voiceAbs), { recursive: true });
  fs.writeFileSync(voiceAbs, makeWav(2.0));

  const lines20 = Array.from({ length: 20 }, (_, i) => `第${i + 1}道闸门编号${i + 1}已锁死。`);
  const scriptRel = '制作资料/剧本/第1集/EP01_20句.md';
  fs.mkdirSync(path.join(projDir, '制作资料', '剧本', '第1集'), { recursive: true });
  fs.writeFileSync(
    path.join(projDir, scriptRel),
    ['# 第 1 集《二十道闸》', '## 场 1｜地下通道', ...lines20.map(s => `**林默〔开口〕**　${s}`)].join('\n') + '\n',
    'utf8',
  );
  const scriptSha = 文件摘要(path.join(projDir, scriptRel)).sha256;

  const makeShots = (count) => {
    const out = [];
    for (let i = 0; i < count; i++) {
      out.push({
        seg: `EP01-S${String(i + 1).padStart(2, '0')}`,
        duration: 6,
        ratio: '9:16',
        resolution: '720p',
        refs: [{ mediaType: 'audio', rel: '04_声音/v1.wav' }],
        prompt: `6 秒，9:16，720p。0-6s：通道内，林默扣紧把手 {{ref 1}}[画内开口]：“${lines20[i]}”`,
      });
    }
    return out;
  };

  let epId = '';
  let canvasRel = '';
  运行项目(tmpRoot, 'CHK03', true, ctx => {
    epId = 登记(ctx, { 类型: 'EP', 标题: '第1集', 幂等键: 'chk03-ep1' }).资产编号;
    保存(ctx, {
      资产编号: epId,
      版本号: '1.0.0',
      资产正文对象: {
        project_id: 'CHK03', asset_id: epId, version: '1.0.0', type: 'EP', refs: [],
        data: { episode: 'EP01', script_file: scriptRel, script_sha256: scriptSha, shots: makeShots(19) },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.0.0', 依据: '漏第20句测试' });
    const d = 派生采用分集产物(ctx, { 资产: epId, 纯Toonflow: true });
    const rawC = d.派生画布 || d.画布文件;
    canvasRel = path.isAbsolute(rawC) ? path.relative(projDir, rawC).replace(/\\/g, '/') : rawC;
  });

  // 19/20 = 95% -> 单检和同步均必须退出 1 并指出第 20 句
  const qaMiss = runCli(tmpRoot, ['质检', '分镜工程', '--项目', 'CHK03', '--资产', epId, '--json']);
  assert.equal(qaMiss.status, 1, qaMiss.stdout);
  assert.ok(qaMiss.stdout.includes('第20道闸门编号20已锁死'), qaMiss.stdout);

  const syncMiss = runCli(tmpRoot, ['sync', '--check', '--offline', '--项目', 'CHK03', '--json']);
  assert.equal(syncMiss.status, 1, syncMiss.stdout);
  const syncMissJson = JSON.parse(syncMiss.stdout);
  assert.equal(syncMissJson.结果.导演体检摘要.漏拍台词明细.length, 1);
  assert.equal(syncMissJson.结果.导演体检摘要.漏拍台词明细[0].spoken, '第20道闸门编号20已锁死。');

  // 不匹配的豁免清单仍拦
  const badExPath = path.join(projDir, 'bad_exempt.json');
  fs.writeFileSync(badExPath, JSON.stringify({
    retainedShots: ['EP01-OLD99'],
    exemptDialogues: [{ lineNo: 99, spoken: '完全无关的台词', retainedShot: 'EP01-OLD99' }],
  }), 'utf8');
  assert.equal(runCli(tmpRoot, ['sync', '--check', '--offline', '--项目', 'CHK03', '--豁免清单', 'bad_exempt.json', '--json']).status, 1);

  // 匹配第 20 句的合法豁免清单放行
  const okExPath = path.join(projDir, 'ok_exempt.json');
  fs.writeFileSync(okExPath, JSON.stringify({
    retainedShots: ['EP01-OLD20'],
    exemptDialogues: [{ spoken: '第20道闸门编号20已锁死。', retainedShot: 'EP01-OLD20' }],
  }), 'utf8');
  assert.equal(runCli(tmpRoot, ['sync', '--check', '--offline', '--项目', 'CHK03', '--豁免清单', 'ok_exempt.json', '--json']).status, 0);

  // 补全 20/20 无需豁免直接通过
  运行项目(tmpRoot, 'CHK03', true, ctx => {
    保存(ctx, {
      资产编号: epId,
      版本号: '1.1.0',
      资产正文对象: {
        project_id: 'CHK03', asset_id: epId, version: '1.1.0', type: 'EP', refs: [],
        data: { episode: 'EP01', script_file: scriptRel, script_sha256: scriptSha, shots: makeShots(20) },
      },
    });
    采用版本(ctx, { 资产编号: epId, 版本号: '1.1.0', 基于版本: '1.0.0', 依据: '补全20句' });
    fs.copyFileSync(path.join(ctx.dir, canvasRel), path.join(ctx.dir, '独立回读.json'));
    派生采用分集产物(ctx, { 资产: epId, 纯Toonflow: true, 内存画布: '独立回读.json' });
  });
  assert.equal(runCli(tmpRoot, ['sync', '--check', '--offline', '--项目', 'CHK03', '--json']).status, 0);
});

test('清单05：新剧初始化默认 9:16 与 HappyWan 2–45s 按内容分流，且不覆盖显式横屏/旧通道配置', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-05-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const initDef = 初始化(tmpRoot, { 项目: 'CHK05A', 名称: '默认竖屏新剧' });
  const ruleDef = JSON.parse(fs.readFileSync(path.join(initDef.项目目录, '配置', '同步规则.json'), 'utf8'));
  assert.equal(ruleDef.aspectRatio, '9:16');
  assert.equal(ruleDef.oiioiiPrimaryModel, 'HappyWan');
  assert.equal(ruleDef.oiioiiMaxDurationSec, 45);

  // 9s、25s、40s 均命中 HappyWan 1080p，不再走 Magi-2 / 720p / invalid_duration
  for (const dur of [9, 25, 40]) {
    const r = resolveEpisodeShotVideoRoute({ duration: dur, prompt: `${dur} 秒，9:16，1080p。常规连戏推进。` }, ruleDef);
    assert.equal(r.platform, 'oiioii', `dur=${dur}s 应路由 OiiOii`);
    assert.equal(r.model, 'happywan', `dur=${dur}s 应选 HappyWan`);
    assert.equal(r.resolution, '1080p');
  }
  const subtle = resolveEpisodeShotVideoRoute({ duration: 24, contentProfile: '克制微表演', prompt: '贴脸情绪微表情。' }, ruleDef);
  assert.equal(subtle.platform, 'toonflow');
  assert.equal(subtle.model, 'seedance2.5');

  // 显式横屏与显式镜头通道不被默认覆盖，且校验 --主力模型 与 --画幅 参数合法性
  const initWide = 初始化(tmpRoot, { 项目: 'CHK05B', 名称: '显式横屏剧', 画幅: '16:9', 主力模型: 'legacy' });
  const ruleWide = JSON.parse(fs.readFileSync(path.join(initWide.项目目录, '配置', '同步规则.json'), 'utf8'));
  assert.equal(ruleWide.aspectRatio, '16:9');
  assert.equal(ruleWide.oiioiiPrimaryModel, 'magi-2');
  assert.equal(ruleWide.legacyMagi2, true);
  const initSeedance = 初始化(tmpRoot, { 项目: 'CHK05C', 名称: '纯即梦剧', 主力模型: 'seedance2.5' });
  const ruleSeedance = JSON.parse(fs.readFileSync(path.join(initSeedance.项目目录, '配置', '同步规则.json'), 'utf8'));
  assert.equal(ruleSeedance.enableOiiOii, false);
  assert.equal(ruleSeedance.oiioiiMaxDurationSec, undefined);
  assert.equal(resolveEpisodeShotVideoRoute({ duration: 25, prompt: '纯即梦长镜' }, ruleSeedance).platform, 'toonflow');
  assert.throws(() => 初始化(tmpRoot, { 项目: 'CHK05D', 名称: '错模型', 主力模型: 'HappWan' }), /不支持的主力模型参数/);
  assert.throws(() => 初始化(tmpRoot, { 项目: 'CHK05E', 名称: '错画幅', 画幅: 'wide' }), /无效画幅参数/);
  for(const ratio of ['1:1','4:3','3:4']){
    assert.throws(()=>初始化(tmpRoot,{项目:'CHK05F',名称:'非标准画幅',画幅:ratio}),/无效画幅参数/);
    assert.equal(fs.existsSync(path.join(tmpRoot,'项目','CHK05F')),false);
  }
  const pinnedShot = resolveEpisodeShotVideoRoute({ duration: 12, targetChannel: 'toonflow', model: 'seedance2.5', resolution: '720p', prompt: '指定通道' }, ruleDef);
  assert.equal(pinnedShot.platform, 'toonflow');
  assert.equal(pinnedShot.model, 'seedance2.5');
});

test('清单07：原片索引区分空目录与探针/坏文件失败，失败时硬阻断并完整保留旧索引', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-07-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const init = 初始化(tmpRoot, { 项目: 'CHK07', 名称: '原片索引测试剧' });
  const projDir = init.项目目录;
  const bins = resolveMediaBinaries();

  // 1) 空目录正常返回 passed / 0 条
  const emptyDir = path.join(projDir, '生产过程', '制作准备', 'empty_dir');
  fs.mkdirSync(emptyDir, { recursive: true });
  const emptyRes = 构建原片索引({ id: 'CHK07', dir: projDir }, { 目录: '生产过程/制作准备/empty_dir', 演练: true });
  assert.equal(emptyRes.状态, 'passed');
  assert.equal(emptyRes.原片总数, 0);
  assert.equal(emptyRes.探测失败数, 0);

  // 2) 正常视频建有效索引
  const rawDir = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片');
  fs.mkdirSync(rawDir, { recursive: true });
  execFileSync(bins.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=#223344:s=320x180:r=24:d=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    path.join(rawDir, 'EP1-S01.mp4'),
  ], { env: bins.env, windowsHide: true });

  const okRes = 构建原片索引({ id: 'CHK07', dir: projDir }, {});
  assert.equal(okRes.状态, 'passed');
  assert.equal(okRes.原片总数, 1);
  const idxMdPath = path.join(projDir, okRes.输出文件);
  const idxJsonPath = path.join(projDir, okRes.索引JSON);
  const prevMd = fs.readFileSync(idxMdPath, 'utf8');
  const prevJson = fs.readFileSync(idxJsonPath, 'utf8');

  // 3) 探针失效 -> blocked 且保留旧索引
  const badProbe = 构建原片索引(
    { id: 'CHK07', dir: projDir },
    { _bins: { ffprobe: path.join(tmpRoot, 'missing_ffprobe.exe'), ffmpeg: bins.ffmpeg, env: process.env } },
  );
  assert.equal(badProbe.状态, 'blocked');
  assert.equal(badProbe.探针不可用, true);
  assert.equal(badProbe.保留旧索引, true);
  assert.equal(badProbe.探测失败数, 1);
  assert.equal(fs.readFileSync(idxMdPath, 'utf8'), prevMd);
  assert.equal(fs.readFileSync(idxJsonPath, 'utf8'), prevJson);

  // 4) 混入 1 条坏视频 -> blocked 并精确定位坏文件名，同时保留旧索引
  fs.writeFileSync(path.join(rawDir, 'EP1-S02_corrupt.mp4'), Buffer.from('not a valid mp4 payload'));
  const badFileRes = 构建原片索引({ id: 'CHK07', dir: projDir }, {});
  assert.equal(badFileRes.状态, 'blocked');
  assert.equal(badFileRes.探测失败数, 1);
  assert.equal(badFileRes.探测失败明细[0].file, 'EP1-S02_corrupt.mp4');
  assert.equal(fs.readFileSync(idxMdPath, 'utf8'), prevMd);
});

test('清单15：中文首行“9 秒”时长冲突硬阻断、0图0音缺音色 P0 与 4000/4500/5000 三档字数边界', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-15-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const compPath = path.join(tmpDir, 'oiioii_composition.json');
  fs.writeFileSync(compPath, JSON.stringify({
    nodes: [
      {
        client_id: 'n_zh_dur',
        title: 'EP1-S01｜中文秒冲突',
        prompt: '9 秒，9:16，1080p。固定中景，主角迈过门槛。',
        generation_config: { duration: 5, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
      {
        client_id: 'n_en_dur',
        title: 'EP1-S02｜英文秒冲突',
        prompt: '9s，9:16，1080p。固定中景，主角迈过门槛。',
        generation_config: { duration: 5, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
      {
        client_id: 'n_zero_ref_dlg',
        title: 'EP1-S03｜零图零音缺音色',
        prompt: '6 秒，9:16，1080p。近景，林默 [画内开口]：“立刻关闭泄压阀！”',
        generation_config: { duration: 6, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
      {
        client_id: 'n_zero_ref_exempt',
        title: 'EP1-S03B｜合法后配豁免',
        prompt: '6 秒，9:16，1080p。近景，林默 [画内开口]：“立刻关闭泄压阀！”',
        audio_plan: 'zero_ref_post_tts',
        post_tts_reason: '本镜需后期双语混音对齐',
        generation_config: { duration: 6, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
      {
        client_id: 'n_len_4035',
        title: 'EP1-S04｜4035字预警',
        prompt: `25 秒，9:16，1080p。${'寒风掠过冰原石壁，雪粒贴地翻卷推进。'.repeat(238)}`,
        generation_config: { duration: 25, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
      {
        client_id: 'n_len_4550',
        title: 'EP1-S04B｜4550字序列化预警',
        prompt: `25 秒，9:16，1080p。${'寒风掠过冰原石壁，雪粒贴地翻卷推进。'.repeat(268)}`,
        generation_config: { duration: 25, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
      {
        client_id: 'n_len_5020',
        title: 'EP1-S05｜5020字硬阻断',
        prompt: `25 秒，9:16，1080p。${'寒风掠过冰原石壁，雪粒贴地翻卷推进。'.repeat(296)}`,
        generation_config: { duration: 25, resolution: '1080p', model_version: 'happywan' },
        references: [],
      },
    ],
  }, null, 2), 'utf8');

  const rep = auditStoryboardDirecting({ projectDir: tmpDir, sourceAbs: compPath });
  assert.ok(rep.逐镜明细[0].errors.some(e => e.includes('[首行秒数不一致P0]')), '中文“9 秒”必须触发首行秒数不一致P0');
  assert.ok(rep.逐镜明细[1].errors.some(e => e.includes('[首行秒数不一致P0]')), '英文“9s”必须触发首行秒数不一致P0');
  assert.ok(rep.逐镜明细[2].errors.some(e => e.includes('[直出台词缺音色参考P0]')), '0图0音有台词必须触发缺音色参考P0');
  assert.equal(rep.逐镜明细[3].errors.length, 0, '合法声明 zero_ref_post_tts 应放行');
  assert.equal(rep.逐镜明细[4].errors.length, 0, '4035 字不应硬阻断');
  assert.ok(rep.逐镜明细[4].warnings.some(w => w.includes('[超创作目标上限]')), '4035 字应发创作目标上限预警');
  assert.equal(rep.逐镜明细[5].errors.length, 0, '4550 字不应硬阻断');
  assert.ok(rep.逐镜明细[5].warnings.some(w => w.includes('[超序列化目标上限]')), '4550 字应发序列化目标上限预警');
  assert.ok(rep.逐镜明细[6].errors.some(e => e.includes('[长度超硬限]')), '5020 字必须硬阻断');
});

test('清单16与17：看片回执强制卡静态能力与全量源片哈希，严格校验 2_trim / 3B / 5_must_reroll 字段', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-16-17-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const init = 初始化(tmpRoot, { 项目: 'CHK16', 名称: '看片回执门禁剧' });
  const projDir = init.项目目录;
  const bins = resolveMediaBinaries();
  const clipDir = path.join(projDir, '生产过程', '制作准备', 'clips');
  fs.mkdirSync(clipDir, { recursive: true });
  const clipA = path.join(clipDir, 'S01.mp4');
  execFileSync(bins.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=#334455:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    clipA,
  ], { env: bins.env, windowsHide: true });

  // 1) 仅导出静帧接触表（不带 --包含视频 / --代理视频）
  const packStatic = 导出看片盲审包({ id: 'CHK16', dir: projDir }, {
    视频: '生产过程/制作准备/clips',
    输出: '生产过程/制作准备/盲审包/static_pack',
  });
  const manifestPath = path.join(projDir, packStatic.附件清单);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  const draft = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('../入口/专项预检.mjs', import.meta.url)), '--起草',
  ], { input: JSON.stringify({ id:'static', 专项:'审片', manifest }), encoding:'utf8', windowsHide:true }));
  assert.equal(draft.状态, 'draft');
  assert.equal(draft.草稿.base_sha256, manifest.baseSha256);
  assert.equal(draft.草稿.material_sha256,manifest.batches[0].materialSha256);
  assert.equal(draft.草稿.first_look,'');
  assert.deepEqual(draft.草稿.items.map(v => v.clip_id), manifest.batches[0].clips);
  assert.equal(draft.草稿.items[0].tier, null);
  assert.ok(!JSON.stringify(draft).includes(projDir));
  assert.deepEqual(Object.keys(draft.草稿.items[0].checks), manifest.requiredChecks);

  const writeReceipt = (name, payload) => {
    const p = path.join(projDir, '生产过程', '制作准备', '盲审包', 'static_pack', name);
    fs.writeFileSync(p, `<<<MEDIA_AUDIT_JSON>>>\n${JSON.stringify({ base_sha256: manifest.baseSha256, material_sha256:draft.草稿.material_sha256, ...payload }, null, 2)}\n<<<END_MEDIA_AUDIT_JSON>>>\n`, 'utf8');
    return p;
  };

  const contract = fs.readFileSync(manifest.promptFile, 'utf8').split('\n').find(line => line.startsWith('{"verdict":'));
  assert.deepEqual(JSON.parse(contract).requiredChecks, manifest.requiredChecks);
  assert.match(JSON.parse(contract).optionalEvidence.review_handoff.audio_guard,/气口/u);
  assert.match(JSON.parse(contract).optionalEvidence.review_handoff.repair_area,/局修区域/u);
  assert.ok(JSON.parse(contract).optionalRepair.reroll_scope.includes('local'));
  assert.equal(JSON.parse(contract).verdict.includes('PASS'), false);
  // 静帧包硬签 PASS -> 拦截
  const passStatic = writeReceipt('r_pass.md', {
    verdict: 'PASS',
    items: [{ clip_id: 'S01.mp4', tier: '1_keep', summary: '通过', checks: { face_outfit_prop: 'pass' } }],
  });
  assert.throws(() => 解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: passStatic }), /越权签发拦截/);

  // 静帧包 PROVISIONAL 但声称唇同步 pass（含中文“通过”、变体键 mouth_sync 与对象结构）-> 均必须拦截
  const lipClaim = writeReceipt('r_lip.md', {
    verdict: 'PROVISIONAL',
    items: [{ clip_id: 'S01.mp4', tier: '1_keep', summary: '声画好', checks: { face_outfit_prop: 'pass', lip_sync_os: 'pass' } }],
  });
  assert.throws(() => 解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: lipClaim }), /能力越权拦截/);
  const lipZhClaim = writeReceipt('r_lip_zh.md', {
    verdict: 'PROVISIONAL',
    items: [{ clip_id: 'S01.mp4', tier: '1_keep', summary: '声画好', checks: { mouth_sync: '通过' } }],
  });
  assert.throws(() => 解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: lipZhClaim }), /能力越权拦截/);
  const lipObjClaim = writeReceipt('r_lip_obj.md', {
    verdict: 'PROVISIONAL',
    items: [{ clip_id: 'S01.mp4', tier: '1_keep', summary: '声画好', checks: { audio_lip_sync: { status: 'pass（对齐）' } } }],
  });
  assert.throws(() => 解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: lipObjClaim }), /能力越权拦截/);

  const incomplete = writeReceipt('r_incomplete.md', {
    verdict: 'PROVISIONAL',
    items: [{ clip_id: 'S01.mp4', tier: '1_keep', checks: { lip_sync_os: 'warn' } }],
  });
  assert.throws(() => 解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: incomplete }), /检查项缺失/);
  // 合法静帧初筛 PROVISIONAL（lip_sync_os=warn）-> 正常收单
  const okStatic = writeReceipt('r_ok.md', {
    verdict: 'PROVISIONAL',
    items: [{ clip_id: 'S01.mp4', tier: '1_keep', summary: '静帧造型清晰，待核听音频', checks: { ...Object.fromEntries(manifest.requiredChecks.map(key => [key, 'unverified'])), face_outfit_prop: 'pass', lip_sync_os: 'warn' } }],
  });
  assert.equal(解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: okStatic }).状态, 'ok');

  const mismatch=writeReceipt('r_mismatch.md',{...JSON.parse(fs.readFileSync(okStatic,'utf8').split('>>>')[1].split('<<<')[0]),material_sha256:'0'.repeat(64)});
  assert.throws(()=>解析看片回执({id:'CHK16',dir:projDir},{回执:mismatch}),/material_sha256/);
  // 替换本地源片字节后，哪怕普通 1_keep 回读（不走 Flow 备料）也必须拦截！
  execFileSync(bins.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=#992211:s=320x180:r=24:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    clipA,
  ], { env: bins.env, windowsHide: true });
  assert.throws(() => 解析看片回执({ id: 'CHK16', dir: projDir }, { 回执: okStatic }), /源片指纹漂移拦截/);

  // 2) 清单17：动作字段强校验
  const wrap = (obj) => `<<<MEDIA_AUDIT_JSON>>>\n${JSON.stringify(obj)}\n<<<END_MEDIA_AUDIT_JSON>>>`;
  assert.throws(() => parseMediaAuditReply(wrap({ verdict: 'REVISE', items: [{ clip_id: 'a.mp4', tier: '2_trim', summary: '裁切' }] })), /2_trim/);
  assert.throws(() => parseMediaAuditReply(wrap({ verdict: 'REVISE', items: [{ clip_id: 'a.mp4', tier: '2_trim', in_sec: 3.4, out_sec: 1.1 }] })), /裁切区间非法/);
  assert.throws(() => parseMediaAuditReply(wrap({ verdict: 'PROVISIONAL', items: [{ clip_id: 'a.mp4', tier: '3_post_fix', flow_pack_hint: '重绘背景' }] })), /局修区间/);
  assert.throws(() => parseMediaAuditReply(wrap({ verdict: 'PROVISIONAL', items: [{ clip_id: 'a.mp4', tier: '3_post_fix', flow_pack_hint: '修 3.4s-1.1s 穿模', action: 'Flow局修' }] })), /文本区间非法/);
  assert.throws(() => parseMediaAuditReply(wrap({ verdict: 'REVISE', items: [{ clip_id: 'a.mp4', tier: '5_must_reroll', root_cause: 'unknown_bad', action: '重拍' }] })), /root_cause/);
  assert.throws(() => parseMediaAuditReply(wrap({ verdict: 'REVISE', items: [{ clip_id: 'a.mp4', tier: '5_must_reroll', root_cause: 'axis_conflict' }] })), /action/);
  const validComplex = parseMediaAuditReply(wrap({
    verdict: 'REVISE',
    items: [
      { clip_id: 'a.mp4', tier: '2_trim', in_sec: 0.4, out_sec: 3.8, summary: '裁首尾' },
      { clip_id: 'b.mp4', tier: '3_post_fix', repair_in_sec: 1.0, repair_out_sec: 3.5, flow_pack_hint: '修右侧手臂穿模', action: 'Flow局修' },
      { clip_id: 'c.mp4', tier: '5_must_reroll', root_cause: 'axis_conflict', action: '补拍3-5s首尾帧双锁' },
    ],
  }));
  assert.equal(validComplex.items.length, 3);
});

test('清单19：OpenFilm 同步轨误差按生效时间线实际帧率（24/25/30fps）算 1 帧容差，并支持结构化镜号与 J/L-Cut 声桥豁免', (t) => {
  const bins = resolveMediaBinaries();

  const checkCase = ({ fps, offsetSec, useStructured = false, bridgeOk = false }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `chk-19-${fps}-`));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    execFileSync(bins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=#112233:s=320x180:r=${fps}:d=3`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      path.join(dir, 'assets', 's1.mp4'),
    ], { env: bins.env, windowsHide: true });
    execFileSync(bins.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-t', '3', '-i', 'sine=frequency=440:sample_rate=48000',
      path.join(dir, 'assets', 'a1.wav'),
    ], { env: bins.env, windowsHide: true });

    const audioId = useStructured ? 'sync_voice_01' : 'nat_S1';
    const syncAttr = useStructured ? ' data-sync-shot="S1"' : '';
    const bridgeAttr = bridgeOk ? ' data-bridge-ok="true"' : '';
    fs.writeFileSync(path.join(dir, 'film.html'), [
      `<film fps="${fps}">`,
      '<section id="track_main_picture">',
      '  <video id="S1" src="assets/s1.mp4#t=0,3.000" at="0.000" muted></video>',
      '</section>',
      '<section id="track_vo_main">',
      `  <audio id="${audioId}" src="assets/a1.wav#t=0,2.500" at="${offsetSec.toFixed(3)}" volume="1.0"${syncAttr}${bridgeAttr}></audio>`,
      '</section>',
      '</film>',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({
      fps,
      shots: [{ id: 'S1', video: { src: 'assets/s1.mp4', in: 0, out: 3, muted: true } }],
    }, null, 2), 'utf8');
    return auditOpenFilmProjectDir(dir, { checkVoiceTrim: false, checkDigitalSilence: false });
  };

  // 30fps: 1 frame = 33.3ms -> 33ms 通过，40ms 必须阻断
  assert.equal(checkCase({ fps: 30, offsetSec: 0.033 }).状态, 'passed');
  const blk30 = checkCase({ fps: 30, offsetSec: 0.040 });
  assert.equal(blk30.状态, 'blocked');
  assert.ok(blk30.错误.some(e => e.includes('30fps 1 帧容差')));

  // 25fps: 1 frame = 40.0ms -> 40ms 通过，43ms 必须阻断
  assert.equal(checkCase({ fps: 25, offsetSec: 0.040 }).状态, 'passed');
  assert.equal(checkCase({ fps: 25, offsetSec: 0.043 }).状态, 'blocked');

  // 24fps: 1 frame = 41.7ms -> 41ms 通过，44ms 必须阻断
  assert.equal(checkCase({ fps: 24, offsetSec: 0.041 }).状态, 'passed');
  assert.equal(checkCase({ fps: 24, offsetSec: 0.044 }).状态, 'blocked');

  // 结构化 data-sync-shot 无需 nat_ 前缀即可拦截；显式声桥 data-bridge-ok="true" 放行
  assert.equal(checkCase({ fps: 30, offsetSec: 0.040, useStructured: true }).状态, 'blocked');
  assert.equal(checkCase({ fps: 30, offsetSec: 0.250, useStructured: true, bridgeOk: true }).状态, 'passed');

  // 独立 <!doctype html><html>（无 timeline.json、无 fps 属性、muted 带 #t 裁点）下仍须探出 30fps 并阻断 40ms 漂移
  const standaloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-19-standalone-'));
  t.after(() => fs.rmSync(standaloneDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(standaloneDir, 'assets'), { recursive: true });
  execFileSync(bins.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=#112233:s=320x180:r=30:d=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    path.join(standaloneDir, 'assets', 's1.mp4'),
  ], { env: bins.env, windowsHide: true });
  execFileSync(bins.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-t', '3', '-i', 'sine=frequency=440:sample_rate=48000',
    path.join(standaloneDir, 'assets', 'a1.wav'),
  ], { env: bins.env, windowsHide: true });
  fs.writeFileSync(path.join(standaloneDir, 'film.html'), [
    '<!doctype html><html><body>',
    '<section id="track_main_picture"><video id="S1" src="assets/s1.mp4#t=0,3.000" at="0.000" muted></video></section>',
    '<section id="track_vo_main"><audio id="nat_S1" src="assets/a1.wav#t=0,2.500" at="0.040" volume="1.0"></audio></section>',
    '</body></html>',
  ].join('\n'), 'utf8');
  const standaloneRep = auditOpenFilmProjectDir(standaloneDir, { checkVoiceTrim: false, checkDigitalSilence: false });
  assert.equal(standaloneRep.状态, 'blocked', '无 timeline.json 的独立 30fps film.html 必须自动探测 30fps 并阻断 40ms 漂移');
  assert.ok(standaloneRep.错误.some(e => e.includes('30fps 1 帧容差')), JSON.stringify(standaloneRep.错误));
});

test('清单24：相邻镜同首帧按字节 SHA-256 判定（同名异图放行、异名同图硬拦、纯文本提示词标待核）', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-24-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const wsDir = path.join(tmpDir, 'ws');
  const dirA = path.join(wsDir, '03_资产', 'A');
  const dirB = path.join(wsDir, '03_资产', 'B');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  const imgBytes1 = makeSolidPng(400, 400, [20, 60, 120]);
  const imgBytes2 = makeSolidPng(400, 400, [180, 90, 30]);
  fs.writeFileSync(path.join(dirA, 'KF01.png'), imgBytes1);
  fs.writeFileSync(path.join(dirB, 'KF01.png'), imgBytes2); // 同名异图
  fs.writeFileSync(path.join(dirA, 'KF02.png'), imgBytes1); // 异名同图

  const buildCanvas = (rel1, rel2) => {
    const p = path.join(wsDir, `canvas_${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(p, JSON.stringify({
      toonflowCanvas: true,
      nodes: [
        { id: 'img1', type: 'remote-imageNode', data: { label: 'k1', outputs: { image: { value: { url: rel1 } } } } },
        { id: 'img2', type: 'remote-imageNode', data: { label: 'k2', outputs: { image: { value: { url: rel2 } } } } },
        { id: 'v1', type: 'remote-videoGenerationNode', data: { label: 'EP1-S01', duration: 6, resolution: '720p', prompt: '6 秒，9:16。参考 {{ref 1}} 缓推。', referenceOrder: { in: [encodeURIComponent(JSON.stringify(['img1', 'image']))] } } },
        { id: 'v2', type: 'remote-videoGenerationNode', data: { label: 'EP1-S02', duration: 6, resolution: '720p', prompt: '6 秒，9:16。参考 {{ref 1}} 固定中景。', referenceOrder: { in: [encodeURIComponent(JSON.stringify(['img2', 'image']))] } } },
      ],
      edges: [
        { id: 'e1', source: 'img1', target: 'v1', sourceHandle: 'image', targetHandle: 'in' },
        { id: 'e2', source: 'img2', target: 'v2', sourceHandle: 'image', targetHandle: 'in' },
      ],
    }, null, 2), 'utf8');
    return p;
  };

  // 1) 同路径同图 -> 阻断 P0
  const samePathRep = auditStoryboardDirecting({ projectDir: tmpDir, sourceAbs: buildCanvas('03_资产/A/KF01.png', '03_资产/A/KF01.png') });
  assert.ok(samePathRep.错误.some(e => e.includes('[相邻镜复用相同首帧阻断P0]')));

  // 2) 不同目录不同图同名 KF01.png -> 放行（0 条同首帧 P0）
  const sameNameDiffImgRep = auditStoryboardDirecting({ projectDir: tmpDir, sourceAbs: buildCanvas('03_资产/A/KF01.png', '03_资产/B/KF01.png') });
  assert.ok(!sameNameDiffImgRep.错误.some(e => e.includes('相邻镜复用相同首帧')), JSON.stringify(sameNameDiffImgRep.错误));

  // 3) 同一张图分别取名 KF01.png 与 KF02.png -> 必须硬拦 P0
  const diffNameSameImgRep = auditStoryboardDirecting({ projectDir: tmpDir, sourceAbs: buildCanvas('03_资产/A/KF01.png', '03_资产/A/KF02.png') });
  assert.ok(diffNameSameImgRep.错误.some(e => e.includes('[相邻镜复用相同首帧阻断P0]')), JSON.stringify(diffNameSameImgRep.错误));

  // 4) 纯文本提示词未绑定实体文件 -> 标待核预警（不误判 P0）
  const promptOnlyRep = auditStoryboardDirecting({
    projectDir: tmpDir,
    preloadedItems: [
      { sourceKind: 'txt_dir', seg: 'EP1-S01', duration: 6, resolution: '1080p', refs: [], prompt: '6 秒，9:16。参考 @图片1(KF01_林地.png) 缓推。' },
      { sourceKind: 'txt_dir', seg: 'EP1-S02', duration: 6, resolution: '1080p', refs: [], prompt: '6 秒，9:16。参考 @图片1(KF01_林地.png) 固定中景。' },
    ],
  });
  assert.ok(!promptOnlyRep.错误.some(e => e.includes('相邻镜复用相同首帧')));
  assert.ok(promptOnlyRep.警告.some(w => w.includes('[相邻镜同名首帧待核预警]')));

  // 5) 16 位 SHA 前缀 vs 64 位磁盘哈希 & 同 assetId@version 仅一侧在盘 -> 均必须硬拦 P0
  const fullSha1 = 文件摘要(path.join(dirA, 'KF01.png')).sha256;
  const prefixVsFullRep = auditStoryboardDirecting({
    projectDir: tmpDir,
    preloadedItems: [
      { sourceKind: 'adopted_ep', seg: 'EP1-S01', duration: 6, resolution: '1080p', refs: [{ mediaType: 'image', rel: '03_资产/A/KF01.png', sha256: fullSha1.slice(0, 16), isKeyFrame: true }], prompt: '6 秒，9:16。推进。' },
      { sourceKind: 'adopted_ep', seg: 'EP1-S02', duration: 6, resolution: '1080p', refs: [{ mediaType: 'image', rel: '03_资产/A/KF02.png', absPath: path.join(dirA, 'KF02.png'), isKeyFrame: true }], prompt: '6 秒，9:16。定镜。' },
    ],
  });
  assert.ok(prefixVsFullRep.错误.some(e => e.includes('[相邻镜复用相同首帧阻断P0]')), '16位前缀与64位磁盘哈希必须命中同首帧P0');

  const mixedAssetRep = auditStoryboardDirecting({
    projectDir: tmpDir,
    preloadedItems: [
      { sourceKind: 'adopted_ep', seg: 'EP1-S01', duration: 6, resolution: '1080p', refs: [{ mediaType: 'image', rel: '03_资产/A/KF01.png', absPath: path.join(dirA, 'KF01.png'), assetId: 'PJ-MEDIA-009', version: '1.0.0', isKeyFrame: true }], prompt: '6 秒，9:16。推进。' },
      { sourceKind: 'adopted_ep', seg: 'EP1-S02', duration: 6, resolution: '1080p', refs: [{ mediaType: 'image', rel: '03_资产/missing/KF99.png', assetId: 'PJ-MEDIA-009', version: '1.0.0', isKeyFrame: true }], prompt: '6 秒，9:16。定镜。' },
    ],
  });
  assert.ok(mixedAssetRep.错误.some(e => e.includes('[相邻镜复用相同首帧阻断P0]')), '同 assetId@version 仅一侧文件在盘也必须命中同首帧P0');
});

test('清单31与33：知识库按索引状态加载、忽略归档旧副本不炸无关取卡，且拉片单卡保留片例指南链接', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-31-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const kbCopy = path.join(tmpRoot, '工作室', '资料来源', '知识库');
  fs.cpSync(path.join(ROOT, '工作室', '资料来源', '知识库'), kbCopy, { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, '工作室', '资料来源', '拉片入库指南.md'),
    path.join(tmpRoot, '工作室', '资料来源', '拉片入库指南.md'),
  );
  // 放入一份与 06_拉片技法.md 重号的归档副本
  fs.copyFileSync(path.join(kbCopy, '06_拉片技法.md'), path.join(kbCopy, '归档_旧拉片技法.md'));

  const fakeProjDir = path.join(tmpRoot, '项目', 'CHK31');
  const outDir = path.join(fakeProjDir, '生产过程', '制作准备', '备稿包');
  fs.mkdirSync(outDir, { recursive: true });

  // 1) 无关卡 02 与拉片卡 61 均不受归档副本影响，正常取出
  const picked = 提取按需知识卡(fakeProjDir, '02,61,21', outDir);
  assert.equal(picked.missing.length, 0);
  assert.deepEqual(picked.picked, ['卡 02', '卡 61', '卡 21']);
  // 2) 清单33：单卡 61 截取后仍保留指向拉片入库指南的相对链接
  assert.ok(picked.sections[1].includes('拉片入库指南.md#首批卡片证据'), picked.sections[1]);
  // 3) 冻结赛道卡 21 可显式取出并带冻结标注
  assert.ok(picked.sections[2].includes('冻结赛道卡·显式挑取'), picked.sections[2]);
});

test('清单32：导演备镜剥离书名号与台词防误报 B 轨，真实上集接续提示卡 61，真实巨兽战仍走 B 轨', () => {
  const quietBookScript = [
    '# 第 1 集《平静屋内》',
    '## 场 1｜客厅 · 日',
    '桌上摆着一本叫《巨熊、搏杀和倒计时》的故事书。本场不拍搏杀，这里不是对决，小满给爷爷倒了一杯温水。',
    '**小满〔开口〕**　这本书写巨熊、搏杀和倒计时，真吓人。',
    '**小满〔无线电〕**　听说山头有巨熊搏杀，还设了倒计时。',
  ].join('\n');
  const quietRes = parseScriptForDirector(quietBookScript);
  assert.equal(quietRes.scenes[0].suggestedTrack, 'A 轨（快爽稳态）');
  assert.deepEqual(quietRes.scenes[0].recommendedCards, ['卡51']);

  const contScript = [
    '# 第 2 集《裂杯》',
    '## 场 1｜窗台 · 晨',
    '承接上一场杯子下坠，小唐伸手接住时看见杯底新裂纹。',
  ].join('\n');
  const contRes = parseScriptForDirector(contScript);
  assert.ok(contRes.scenes[0].recommendedCards.includes('卡61'), JSON.stringify(contRes.scenes[0].recommendedCards));

  const realFightScript = [
    '# 第 3 集《雪林搏杀》',
    '## 场 1｜雪坡 · 夜',
    '一头体长五米的黑甲巨熊扑出，林默举矛正面搏杀。',
    '## 场 2｜禁区暗室 · 夜',
    '无声的对峙中两人拔刀对决，林默无数次挥砍反杀巨兽。',
  ].join('\n');
  const fightRes = parseScriptForDirector(realFightScript);
  assert.equal(fightRes.scenes[0].suggestedTrack, 'B 轨（高光反差）');
  assert.ok(fightRes.scenes[0].recommendedCards.includes('卡41') && fightRes.scenes[0].recommendedCards.includes('卡40'));
  assert.equal(fightRes.scenes[1].suggestedTrack, 'B 轨（高光反差）', '含“无声/无数/禁区”的真实搏杀戏严禁被否定句正则误杀');
  assert.ok(
    fightRes.scenes[1].recommendedCards.includes('卡13')
    && fightRes.scenes[1].recommendedCards.includes('卡40')
    && fightRes.scenes[1].recommendedCards.includes('卡41'),
    JSON.stringify(fightRes.scenes[1].recommendedCards),
  );
});
