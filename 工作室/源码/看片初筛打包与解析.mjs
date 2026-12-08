import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { SHA, 本地路径 } from './存储.mjs';
import { resolveMediaBinaries } from './后期/环境与锁.mjs';

const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm)$/iu;
const MAX_WEB_ATTACHMENTS_PER_BATCH = 10;
const MAX_WEB_SINGLE_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_WEB_VIDEO_SECONDS_PER_BATCH = 3600; // AI Ultra 60 分钟上限

export const MEDIA_AUDIT_OPENING =
  '附件包含本集漫剧分镜对应的镜头高清接触表与本地硬指标体检表，用于常规画面连戏、构图稳定性与剪辑入出点质检。请使用漫剧成片初筛助手按 Checklist 逐镜核查并严格输出 <<<MEDIA_AUDIT_JSON>>> 六档返修分流结果。';

const HIGH_RISK_VISUAL_RULES = Object.freeze([
  { tag: 'fire_ember', re: /明火|火炭|红炭|余烬|火种|点火|生火|取火|保火|焚烧|火焰|燃烧|火折子|篝火|火星/gu },
  { tag: 'tube_loading', re: /竹筒|管状物|空管|装炭|塞入|填装|装填|火药|筒内/gu },
  { tag: 'blade_weapon', re: /刀具|匕首|砍刀|冷兵器|刺入|劈砍|利刃|箭头|弓箭|长矛|长枪|木桩刺/gu },
  { tag: 'blood_wound', re: /血迹|鲜血|伤痕|伤口|断口|割肉|穿刺|流血|血腥/gu },
  { tag: 'smoke_blast', re: /浓烟|烟雾|爆炸|炸裂|轰炸|爆燃|炸碎/gu },
  { tag: 'alien_fluid_combat', re: /异兽体液|兽浆|爆浆|荧光冰?蓝体液|暗绿(?:体液|浆液)|紫黑(?:体液|兽血)|绞索勒入/gu },
]);

/**
 * 本地轻量正则预筛高误报视觉元素（明火/炭灰、管状物装填、刀具冷兵器、血迹伤痕、烟雾爆炸），
 * 便于提前采取“客观剧情锚点 + 多镜头混排稀释”或“直接转本地多模态模型初筛”策略。
 */
export function classifyMediaRisk(clipName, objectiveDesc = '', sceneDesc = '') {
  const combined = [clipName, objectiveDesc, sceneDesc].filter(Boolean).join(' ');
  const matchedTags = [];
  const matchedKeywords = new Set();
  for (const rule of HIGH_RISK_VISUAL_RULES) {
    const hits = combined.match(rule.re);
    if (hits && hits.length) {
      matchedTags.push(rule.tag);
      for (const h of hits) matchedKeywords.add(h);
    }
  }
  const highRisk = matchedTags.length > 0;
  return {
    highRisk,
    matchedTags,
    matchedKeywords: [...matchedKeywords],
    recommendedRoute: highRisk ? 'web_mixed_with_context' : 'normal_web',
  };
}

export const SIX_TIER_META = Object.freeze({
  '1_keep': { order: 1, label: '1. 保留沿用', severity: 'Note', zeroCost: true, route: '本地 OpenFilm 直接入片' },
  '2_trim': { order: 2, label: '2. 裁切避让', severity: 'Minor', zeroCost: true, route: 'OpenFilm / FFmpeg 裁切可用入出点' },
  '3_post_fix': { order: 3, label: '3. 后期修补', severity: 'Minor', zeroCost: true, route: 'OpenFilm 音频微移/追色/遮挡 或 Google Flow 局修' },
  '4_optional_reroll': { order: 4, label: '4. 建议重抽（可豁免）', severity: 'Major', zeroCost: false, route: '人工拍板队列（豁免/遮挡/局部重抽）' },
  '5_must_reroll': { order: 5, label: '5. 必须重抽（阻断）', severity: 'Blocker', zeroCost: false, route: '退回分镜/参考图改写后单镜补拍' },
  '6_edit_recover': { order: 6, label: '6. 剪辑补回（成片专审）', severity: 'Blocker', zeroCost: true, route: '0 生成积分：回改 timeline.json 切点/字幕/混音' },
});

const VALID_VERDICTS = new Set(['PASS', 'PROVISIONAL', 'REVISE', 'REJECT']);

function resolveInputPath(projectDir, rawPath, label) {
  if (!rawPath || !String(rawPath).trim()) {
    throw new Error(`请通过 --${label} 指定路径。`);
  }
  const clean = String(rawPath).trim();
  const abs = path.isAbsolute(clean) ? path.resolve(clean) : 本地路径(projectDir, clean);
  if (!fs.existsSync(abs)) {
    throw new Error(`找不到${label}路径: ${abs}`);
  }
  return abs;
}

function parseFrameRate(rawRate) {
  const s = String(rawRate || '').trim();
  if (!s || s === '0/0') return null;
  if (s.includes('/')) {
    const [num, den] = s.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(3));
    }
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : null;
}

function probeVideoStreamInfo(ffprobeBin, videoAbs, execEnv) {
  const stdout = execFileSync(
    ffprobeBin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', videoAbs],
    { encoding: 'utf8', env: execEnv, windowsHide: true },
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find(s => s.codec_type === 'video') || null;
  const aStream = streams.find(s => s.codec_type === 'audio') || null;
  const rawDur = Number(parsed?.format?.duration ?? vStream?.duration ?? 0);
  const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Number(rawDur.toFixed(3)) : 0;
  const sizeBytes = fs.statSync(videoAbs).size;
  return {
    durationSec,
    width: Number(vStream?.width || 0) || null,
    height: Number(vStream?.height || 0) || null,
    fps: parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate),
    hasAudio: Boolean(aStream),
    sizeBytes,
  };
}

function probeAudioMetrics(ffmpegBin, videoAbs, execEnv) {
  const res = spawnSync(
    ffmpegBin,
    ['-hide_banner', '-nostats', '-i', videoAbs, '-af', 'ebur128=peak=true,silencedetect=n=-60dB:d=0.45', '-f', 'null', '-'],
    { encoding: 'utf8', env: execEnv, windowsHide: true },
  );
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  const parsed = parseAudioFilterLog(combined);
  if (res.status !== 0 && parsed.integratedLufs === null && parsed.silenceGaps.length === 0) {
    return {
      integratedLufs: null,
      truePeakDbtp: null,
      silenceGaps: [],
      audioProbeError: res.error?.message || `音轨检测失败 (exit=${res.status})`,
    };
  }
  return parsed;
}

function parseAudioFilterLog(logText) {
  const text = String(logText || '');
  let integratedLufs = null;
  let truePeakDbtp = null;
  const lufsMatches = [...text.matchAll(/\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS\b/giu)];
  if (lufsMatches.length) {
    integratedLufs = Number(lufsMatches[lufsMatches.length - 1][1]);
  }
  const peakMatches = [...text.matchAll(/\bTrue peak:\s*[\r\n\s]*Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS\b/giu)];
  if (peakMatches.length) {
    truePeakDbtp = Number(peakMatches[peakMatches.length - 1][1]);
  }
  const silenceGaps = [];
  for (const m of text.matchAll(/silence_end:\s*(\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*(\d+(?:\.\d+)?)/giu)) {
    const end = Number(m[1]);
    const dur = Number(m[2]);
    if (Number.isFinite(end) && Number.isFinite(dur)) {
      silenceGaps.push({
        startSec: Number(Math.max(0, end - dur).toFixed(3)),
        endSec: Number(end.toFixed(3)),
        durationSec: Number(dur.toFixed(3)),
      });
    }
  }
  return { integratedLufs, truePeakDbtp, silenceGaps, audioProbeError: null };
}

function computeTileGrid(framesPerSheet) {
  const count = Math.max(4, Math.min(36, Math.round(Number(framesPerSheet) || 24)));
  const cols = count <= 9 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(count / cols));
  return { cols, rows, framesPerSheet: cols * rows };
}

function pickHeaderFontPath() {
  const candidates = [
    'C:\\Windows\\Fonts\\msyh.ttc',
    'C:\\Windows\\Fonts\\simhei.ttf',
    'C:\\Windows\\Fonts\\msyhbd.ttc',
    'C:\\Windows\\Fonts\\arial.ttf',
  ];
  const hit = candidates.find(p => fs.existsSync(p));
  return hit ? hit.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:') : null;
}

function escapeDrawtext(raw) {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/:/g, '\\:')
    .replace(/([,;])/g, '\\$1')
    .replace(/'/g, '')
    .replace(/%/g, '%%')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function generateContactSheets(ffmpegBin, videoAbs, outDir, stem, { intervalSec, cols, rows, headerTitle = '', durationSec = 0 }, execEnv) {
  const outPattern = path.join(outDir, `${stem}_sheet_%02d.jpg`);
  const escapedTsFont = fs.existsSync('C:\\Windows\\Fonts\\arial.ttf')
    ? 'C\\:/Windows/Fonts/arial.ttf'
    : null;
  const escapedBannerFont = pickHeaderFontPath();
  const baseFilter = `fps=1/${intervalSec},scale=480:-2:flags=lanczos`;
  const cleanBanner = escapeDrawtext(String(headerTitle || '').slice(0, 56).replace(/[：:，,、|\s]+$/u, ''));
  const bannerSuffix = (cleanBanner && escapedBannerFont)
    ? `,pad=iw:ih+38:0:38:color=black,drawtext=fontfile='${escapedBannerFont}':text='${cleanBanner}':x=14:y=8:fontsize=20:fontcolor=white`
    : '';
  const tsTileFilter = escapedTsFont
    ? `${baseFilter},drawtext=fontfile='${escapedTsFont}':text='%{pts\\:hms}':x=10:y=10:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4,tile=${cols}x${rows}`
    : `${baseFilter},tile=${cols}x${rows}`;
  const fullFilter = `${tsTileFilter}${bannerSuffix}`;
  const plainFilter = `${baseFilter},tile=${cols}x${rows}`;
  const cellsPerSheet = Math.max(1, (Number(cols) || 4) * (Number(rows) || 3));
  const estSheets = Number(durationSec) > 0
    ? Math.ceil((Number(durationSec) / Math.max(0.1, Number(intervalSec) || 0.5)) / cellsPerSheet) + 2
    : 20;
  const maxSheets = String(Math.max(20, Math.min(120, estSheets)));

  const runFfmpegSheet = vf => {
    execFileSync(
      ffmpegBin,
      ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoAbs, '-vf', vf, '-frames:v', maxSheets, '-q:v', '3', outPattern],
      { encoding: 'utf8', env: execEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  };

  try {
    runFfmpegSheet(fullFilter);
  } catch {
    try {
      runFfmpegSheet(tsTileFilter);
    } catch {
      runFfmpegSheet(plainFilter);
    }
  }

  const prefix = `${stem}_sheet_`;
  return fs.readdirSync(outDir)
    .filter(name => name.startsWith(prefix) && name.endsWith('.jpg'))
    .sort()
    .map(name => path.join(outDir, name));
}

function summarizePromptLine(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^\uFEFF/u, '')
    .replace(/^(?:\d+\s*秒|16:9|9:16|1080p|720p|24fps|30fps)[，,\s。；;]*/giu, '')
    .replace(/\{\{ref\s+\d+\}\}|@(?:图片|音频|视频)\d+/giu, '')
    .replace(/[#>*`]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const firstSentence = cleaned.split(/[。\n]/u).find(s => s.trim().length >= 6) || cleaned;
  return firstSentence.trim().slice(0, 80);
}

function extractClipObjectiveDescriptions(storyboardAbs, clipIds) {
  const map = new Map();
  if (!storyboardAbs || !fs.existsSync(storyboardAbs)) return map;

  const entries = [];
  if (fs.statSync(storyboardAbs).isFile()) {
    const raw = fs.readFileSync(storyboardAbs, 'utf8').replace(/^\uFEFF/u, '');
    const blocks = raw.split(/(?=^#{1,4}\s+)/gmu).filter(b => b.trim());
    for (const blk of blocks) {
      const firstLine = blk.split(/\r?\n/u)[0] || '';
      const body = blk.slice(firstLine.length).trim();
      entries.push({ key: firstLine.replace(/^#+\s*/u, '').trim(), text: summarizePromptLine(body || firstLine) });
    }
  } else {
    const files = fs.readdirSync(storyboardAbs, { withFileTypes: true })
      .filter(e => e.isFile() && /\.(md|txt)$/iu.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of files) {
      const raw = fs.readFileSync(path.join(storyboardAbs, name), 'utf8').replace(/^\uFEFF/u, '');
      entries.push({ key: name, text: summarizePromptLine(raw) });
    }
  }

  for (const clipId of clipIds) {
    const stem = path.basename(clipId, path.extname(clipId));
    const segMatch = stem.match(/(?:EP\d+[-_])?(?:SEG|EM|NEW|SUP|S)\d+[A-Z]{0,2}(?=$|[-_])/iu);
    const segToken = segMatch ? segMatch[0].toLowerCase().replace(/_/g, '-') : stem.toLowerCase();
    const escSeg = segToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const segTokenRe = new RegExp(`(?:^|[-_\\s｜|])${escSeg}(?=$|[-_.\\s｜|])`, 'iu');
    const hit = entries.find(e => {
      const k = e.key.toLowerCase().replace(/_/g, '-');
      return segTokenRe.test(k) || stem.toLowerCase().includes(k.replace(/\.(md|txt)$/i, ''));
    });
    if (hit && hit.text) {
      map.set(clipId, hit.text);
    }
  }
  return map;
}

function interleaveHighRiskWithNormal(itemAttachments) {
  const high = itemAttachments.filter(it => it.risk?.highRisk);
  const normal = itemAttachments.filter(it => !it.risk?.highRisk);
  if (!high.length || !normal.length) return itemAttachments;
  // 按“每 2-3 个常规镜头穿插 1 个高敏特写”顺序混排，稀释单一高敏视觉信号
  const mixed = [];
  let nIdx = 0;
  let hIdx = 0;
  while (nIdx < normal.length || hIdx < high.length) {
    if (nIdx < normal.length) mixed.push(normal[nIdx++]);
    if (hIdx < high.length) mixed.push(high[hIdx++]);
    if (nIdx < normal.length) mixed.push(normal[nIdx++]);
    if (nIdx < normal.length && hIdx < high.length) mixed.push(normal[nIdx++]);
  }
  return mixed;
}

function buildStoryboardSummaryMarkdown(storyboardAbs) {
  const sections = [];
  if (fs.statSync(storyboardAbs).isFile()) {
    const raw = fs.readFileSync(storyboardAbs, 'utf8').replace(/^\uFEFF/u, '').trim();
    sections.push(`### ${path.basename(storyboardAbs)}\n\n${raw.slice(0, 6000)}`);
  } else {
    const files = fs.readdirSync(storyboardAbs, { withFileTypes: true })
      .filter(e => e.isFile() && /\.(md|txt)$/iu.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of files.slice(0, 40)) {
      const raw = fs.readFileSync(path.join(storyboardAbs, name), 'utf8').replace(/^\uFEFF/u, '').trim();
      sections.push(`### ${name}\n\n${raw.slice(0, 1200)}`);
    }
  }
  return ['# 分镜对照摘要（供网页端看片初筛核对）', '', ...sections].join('\n\n') + '\n';
}

function packWebAttachmentBatches(commonFiles, itemAttachments) {
  const baseBytes = commonFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  if (commonFiles.length >= MAX_WEB_ATTACHMENTS_PER_BATCH) {
    throw new Error(`公共附件已达 ${commonFiles.length} 个，无法为媒体留出槽位（单次上限 ${MAX_WEB_ATTACHMENTS_PER_BATCH} 个）。`);
  }
  const ordered = interleaveHighRiskWithNormal(itemAttachments);
  const batches = [];
  let curFiles = [...commonFiles];
  let curBytes = baseBytes;
  let curVideoSec = 0;
  let curClips = [];
  let curHighRisk = [];
  let curNormal = [];

  const flushBatch = () => {
    if (!curClips.length) return;
    const mixDiluted = curHighRisk.length > 0 && curNormal.length >= 2;
    const dilutionWarning = curHighRisk.length > 0 && curNormal.length < 2
      ? `本批含高敏视觉片段（${curHighRisk.join('、')}）且常规镜头不足 2 条，存在多模态安全误判风险；建议混入同场 2–3 条常规镜头或改走本地多模态模型初筛。`
      : '';
    batches.push({
      files: curFiles,
      totalBytes: curBytes,
      totalVideoSec: Number(curVideoSec.toFixed(3)),
      clips: curClips,
      highRiskClips: curHighRisk,
      normalClips: curNormal,
      mixDiluted,
      ...(dilutionWarning ? { dilutionWarning } : {}),
    });
    curFiles = [...commonFiles];
    curBytes = baseBytes;
    curVideoSec = 0;
    curClips = [];
    curHighRisk = [];
    curNormal = [];
  };

  for (const item of ordered) {
    for (const f of item.files) {
      const fSize = fs.statSync(f.abs).size;
      if (fSize > MAX_WEB_SINGLE_FILE_BYTES) {
        throw new Error(`附件 ${f.abs} 体积 ${(fSize / (1024 ** 3)).toFixed(2)} GiB 超过网页端单文件 2 GiB 上限。`);
      }
    }
    const itemFileCount = item.files.length;
    const itemBytes = item.files.reduce((s, f) => s + fs.statSync(f.abs).size, 0);
    const itemVideoSec = item.includedVideoSec || 0;
    const isHigh = Boolean(item.risk?.highRisk);
    const exceedsCount = curFiles.length + itemFileCount > MAX_WEB_ATTACHMENTS_PER_BATCH;
    const exceedsVideoDur = curClips.length > 0 && (curVideoSec + itemVideoSec > MAX_WEB_VIDEO_SECONDS_PER_BATCH);
    const exceedsHighRiskPerBatch = isHigh && curHighRisk.length >= 1 && curNormal.length >= 2;

    if (curClips.length > 0 && (exceedsCount || exceedsVideoDur || exceedsHighRiskPerBatch)) {
      flushBatch();
    }

    if (curFiles.length + itemFileCount > MAX_WEB_ATTACHMENTS_PER_BATCH) {
      for (const f of item.files) {
        if (curFiles.length >= MAX_WEB_ATTACHMENTS_PER_BATCH) {
          flushBatch();
        }
        curFiles.push(f.abs);
        curBytes += fs.statSync(f.abs).size;
        curVideoSec += f.videoSec || 0;
        if (!curClips.includes(item.clipId)) {
          curClips.push(item.clipId);
          if (isHigh) curHighRisk.push(item.clipId);
          else curNormal.push(item.clipId);
        }
      }
    } else {
      for (const f of item.files) curFiles.push(f.abs);
      curBytes += itemBytes;
      curVideoSec += itemVideoSec;
      curClips.push(item.clipId);
      if (isHigh) curHighRisk.push(item.clipId);
      else curNormal.push(item.clipId);
    }
  }
  flushBatch();
  return batches;
}

/**
 * 导出看片初筛打包（高清接触表 + 本地硬指标体检表 + 分批上传清单）。
 */
export function 导出看片盲审包(ctx, r = {}) {
  const videoInputAbs = resolveInputPath(ctx.dir, r.视频, '视频');
  const videoStat = fs.statSync(videoInputAbs);
  const videoFiles = videoStat.isDirectory()
    ? fs.readdirSync(videoInputAbs, { withFileTypes: true })
      .filter(e => e.isFile() && !e.name.startsWith('.') && VIDEO_EXT_RE.test(e.name))
      .map(e => path.join(videoInputAbs, e.name))
      .sort()
    : [videoInputAbs];

  if (!videoFiles.length) {
    throw new Error(`在目录中未找到支持的视频文件 (.mp4/.mov/.mkv/.webm): ${videoInputAbs}`);
  }

  const outRel = r.输出 ? String(r.输出).trim() : '生产过程/制作准备/盲审包/看片初筛包';
  const outAbs = path.isAbsolute(outRel) ? path.resolve(outRel) : 本地路径(ctx.dir, outRel);
  const sheetDir = path.join(outAbs, 'sheets');
  fs.mkdirSync(sheetDir, { recursive: true });

  const includeVideo = Boolean(r.包含视频);
  const routeHighRiskLocal = Boolean(r.高敏转本地);
  const sceneDesc = r.场次说明 ? String(r.场次说明).trim() : '';
  const explicitInterval = r.间隔 !== undefined && String(r.间隔).trim() !== '' ? Number(r.间隔) : null;
  if (explicitInterval !== null && (!Number.isFinite(explicitInterval) || explicitInterval <= 0)) {
    throw new Error(`无效的抽帧间隔 --间隔: ${r.间隔}`);
  }
  const grid = computeTileGrid(r.单页帧数);
  const bins = resolveMediaBinaries();

  // 清理上次遗留的接触表、分镜对照摘要与高敏转本地清单，避免旧文件被误装入新发送清单
  for (const name of fs.readdirSync(sheetDir)) {
    if (name.endsWith('.jpg')) {
      fs.rmSync(path.join(sheetDir, name), { force: true });
    }
  }
  const staleStoryboardAbs = path.join(outAbs, '01_分镜对照摘要.md');
  if (!r.分镜 && fs.existsSync(staleStoryboardAbs)) {
    fs.rmSync(staleStoryboardAbs, { force: true });
  }
  const localDivertAbs = path.join(outAbs, '04_建议转本地初筛清单.md');
  if (fs.existsSync(localDivertAbs)) {
    fs.rmSync(localDivertAbs, { force: true });
  }

  const sbAbs = r.分镜 ? resolveInputPath(ctx.dir, r.分镜, '分镜') : null;
  const clipIdsAll = videoFiles.map(vf => path.basename(vf));
  const clipObjectiveMap = extractClipObjectiveDescriptions(sbAbs, clipIdsAll);

  const stemCounts = new Map();
  for (const vf of videoFiles) {
    const s = path.basename(vf, path.extname(vf));
    stemCounts.set(s, (stemCounts.get(s) || 0) + 1);
  }

  const metrics = [];
  const allItemAttachments = [];
  let totalSheets = 0;

  for (const vf of videoFiles) {
    const clipId = path.basename(vf);
    const ext = path.extname(vf);
    const rawStem = path.basename(vf, ext);
    const stem = (stemCounts.get(rawStem) || 0) > 1
      ? `${rawStem}_${ext.slice(1).toLowerCase()}`
      : rawStem;
    const objectiveDesc = clipObjectiveMap.get(clipId) || '';
    // 多镜头批次中 --场次说明 是整场标题，只对单镜批次参与风险判定，避免把同场常规镜头一并误标为高敏
    const risk = classifyMediaRisk(clipId, objectiveDesc, videoFiles.length === 1 ? sceneDesc : '');
    const headerTitle = sceneDesc
      ? `${rawStem} | ${sceneDesc}`
      : (objectiveDesc ? `${rawStem} | ${objectiveDesc}` : '');

    const vInfo = probeVideoStreamInfo(bins.ffprobe, vf, bins.env);
    if (includeVideo && vInfo.durationSec > MAX_WEB_VIDEO_SECONDS_PER_BATCH) {
      throw new Error(`单个视频 ${clipId} 时长 ${vInfo.durationSec}s 超过网页端 60 分钟上限，请去掉 --包含视频 仅传高清接触表或分段后再审。`);
    }
    const aInfo = vInfo.hasAudio
      ? probeAudioMetrics(bins.ffmpeg, vf, bins.env)
      : { integratedLufs: null, truePeakDbtp: null, silenceGaps: [], audioProbeError: null };
    const intervalSec = explicitInterval ?? (vInfo.durationSec > 25 ? 1.0 : 0.5);
    const sheets = generateContactSheets(
      bins.ffmpeg,
      vf,
      sheetDir,
      stem,
      { intervalSec, ...grid, headerTitle, durationSec: vInfo.durationSec },
      bins.env,
    );
    totalSheets += sheets.length;

    metrics.push({
      clipId,
      path: vf,
      intervalSec,
      sheetCount: sheets.length,
      sheets,
      objectiveDesc,
      risk,
      ...vInfo,
      ...aInfo,
    });

    const filesForItem = sheets.map(s => ({ abs: s, videoSec: 0 }));
    if (includeVideo) filesForItem.push({ abs: vf, videoSec: vInfo.durationSec });
    allItemAttachments.push({
      clipId,
      files: filesForItem,
      includedVideoSec: includeVideo ? vInfo.durationSec : 0,
      objectiveDesc,
      risk,
    });
  }

  // 若开启 --高敏转本地 且本批无法满足“每条高敏至少配 2 条常规镜头稀释”，将高敏片段分流至本地队列
  const normalCountTotal = allItemAttachments.filter(it => !it.risk.highRisk).length;
  const highCountTotal = allItemAttachments.filter(it => it.risk.highRisk).length;
  const localDivertedItems = [];
  const webItemAttachments = [];
  for (const it of allItemAttachments) {
    if (routeHighRiskLocal && it.risk.highRisk && normalCountTotal < highCountTotal * 2) {
      localDivertedItems.push(it);
    } else {
      webItemAttachments.push(it);
    }
  }

  let localDivertRel = null;
  if (localDivertedItems.length) {
    const divertLines = [
      `# ${ctx.id} 高误报风险片段｜建议转本地多模态模型初筛清单`,
      '',
      '> 以下片段命中高误报视觉元素且当前批次缺少足够的常规镜头做混排稀释，已按 `--高敏转本地` 提前从网页队列分流，建议直接交本地多模态独立子代理（`Model: inherit / pro`）看片初筛，避免拖垮整批网页请求。',
      '',
      ...localDivertedItems.map(it =>
        `- **\`${it.clipId}\`**｜命中标签：\`${it.risk.matchedTags.join(', ')}\`（关键词：${it.risk.matchedKeywords.join('、')}）｜接触表：${it.files.map(f => `\`${path.basename(f.abs)}\``).join('、')}`
      ),
      '',
    ];
    fs.writeFileSync(localDivertAbs, divertLines.join('\n'), 'utf8');
    localDivertRel = path.relative(ctx.dir, localDivertAbs).replace(/\\/g, '/');
  }

  // 生成客观中性的看片指令（含场次锚点与逐镜动作说明，零防御性免责话术）
  const anchorLines = [];
  const baseVersion = r.底稿版本 ? String(r.底稿版本).trim() : null;
  const baseSha256 = SHA(
    Buffer.from(
      JSON.stringify({
        projectId: ctx.id,
        baseVersion,
        clips: metrics.map(m => ({ clipId: m.clipId, durationSec: m.durationSec, sizeBytes: m.sizeBytes })),
      }),
      'utf8',
    ),
  );
  anchorLines.push(`送审核验锚点（必须在 MEDIA_AUDIT_JSON 顶层原样回传）：base_sha256=${baseSha256}${baseVersion ? ` ｜ base_version=${baseVersion}` : ''}`);
  if (sceneDesc) anchorLines.push(`本批场次客观说明：${sceneDesc}`);
  for (const m of metrics) {
    if (m.objectiveDesc) {
      anchorLines.push(`- ${m.clipId} 动作说明：${m.objectiveDesc}`);
    }
  }
  const promptBody = anchorLines.length
    ? `${anchorLines.join('\n')}\n\n${MEDIA_AUDIT_OPENING}`
    : MEDIA_AUDIT_OPENING;
  const promptFileAbs = path.join(outAbs, '00_看片指令.txt');
  fs.writeFileSync(promptFileAbs, promptBody + '\n', 'utf8');

  const commonFiles = [];
  let storyboardFileAbs = null;
  if (sbAbs) {
    storyboardFileAbs = path.join(outAbs, '01_分镜对照摘要.md');
    fs.writeFileSync(storyboardFileAbs, buildStoryboardSummaryMarkdown(sbAbs), 'utf8');
    commonFiles.push(storyboardFileAbs);
  }

  const metricRows = metrics.map(m => {
    const res = m.width && m.height ? `${m.width}x${m.height}` : '-';
    const fps = m.fps ? `${m.fps}fps` : '-';
    const mb = `${(m.sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
    const lufs = m.integratedLufs !== null ? `${m.integratedLufs.toFixed(1)} LUFS` : (m.hasAudio ? '待核' : '无音轨');
    const peak = m.truePeakDbtp !== null ? `${m.truePeakDbtp.toFixed(1)} dBTP` : '-';
    const gapText = m.silenceGaps.length
      ? m.silenceGaps.map(g => `${g.startSec}–${g.endSec}s(${g.durationSec}s)`).join('; ')
      : '无(>=0.45s)';
    const riskNote = m.risk.highRisk ? `高敏(${m.risk.matchedTags.join('/')})` : '常规';
    const descCell = (m.objectiveDesc || sceneDesc || '常规镜头').replace(/\|/g, '/');
    return `| \`${m.clipId}\` | ${m.durationSec}s | ${res} @ ${fps} | ${mb} | ${lufs} / ${peak} | ${gapText} | ${m.intervalSec}s/帧 (${m.sheetCount}张) | ${riskNote} · ${descCell} |`;
  });

  const metricDoc = [
    `# ${ctx.id} 本地硬指标体检表（ffmpeg/ffprobe 确定性实测）`,
    '',
    `- **生成时间**：${new Date().toISOString()}`,
    ...(sceneDesc ? [`- **场次客观说明**：${sceneDesc}`] : []),
    `- **视频条数**：${metrics.length}｜**接触表总数**：${totalSheets}｜**携带原视频**：${includeVideo ? '是' : '否（仅传高清接触表）'}｜**高敏转本地数**：${localDivertedItems.length}`,
    '',
    '| 片段标识 | 时长 | 分辨率/帧率 | 体积 | 响度 / 真峰 | 静音黑洞预警 (<-60dB) | 接触表抽帧 | 预筛与客观动作说明 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    ...metricRows,
    '',
  ].join('\n');
  const metricFileAbs = path.join(outAbs, '02_本地硬指标体检表.md');
  fs.writeFileSync(metricFileAbs, metricDoc, 'utf8');
  commonFiles.push(metricFileAbs);

  const psDq = v => `"${String(v ?? '').replace(/`/g, '``').replace(/\$/g, '`$').replace(/"/g, '`"')}"`;
  const batches = webItemAttachments.length ? packWebAttachmentBatches(commonFiles, webItemAttachments) : [];
  const dilutionWarnings = batches.map(b => b.dilutionWarning).filter(Boolean);
  const neutralArg = sceneDesc ? ` --中性说明 ${psDq(sceneDesc.replace(/"/g, ''))}` : '';
  const batchCommands = batches.map((b, idx) => {
    const batchNum = idx + 1;
    const receiptPath = path.join(outAbs, `网页看片回执_batch${batchNum}.md`);
    const attachArg = b.files.join(';');
    const clipLabel = b.clips.join(',');
    return {
      batch: batchNum,
      clips: b.clips,
      highRiskClips: b.highRiskClips,
      mixDiluted: b.mixDiluted,
      ...(b.dilutionWarning ? { dilutionWarning: b.dilutionWarning } : {}),
      fileCount: b.files.length,
      totalBytes: b.totalBytes,
      totalVideoSec: b.totalVideoSec,
      files: b.files,
      recommendedCommand: `node 工作室/源码/红队网页桥/控制与调用.mjs review --提示文件 ${psDq(promptFileAbs)} --附件 ${psDq(attachArg)} --期望标记 ${psDq('<<<MEDIA_AUDIT_JSON>>>')} --片段标识 ${psDq(clipLabel)} --遇阻跳过${neutralArg} --输出 ${psDq(receiptPath)}`,
    };
  });

  const manifestAbs = path.join(outAbs, '03_附件发送清单.json');
  fs.writeFileSync(
    manifestAbs,
    JSON.stringify({
      projectId: ctx.id,
      generatedAt: new Date().toISOString(),
      baseVersion,
      baseSha256,
      sceneDesc: sceneDesc || null,
      limits: {
        maxAttachmentsPerBatch: MAX_WEB_ATTACHMENTS_PER_BATCH,
        maxSingleFileBytes: MAX_WEB_SINGLE_FILE_BYTES,
        maxVideoSecondsPerBatch: MAX_WEB_VIDEO_SECONDS_PER_BATCH,
      },
      promptFile: promptFileAbs,
      metricsFile: metricFileAbs,
      storyboardFile: storyboardFileAbs,
      localDivertFile: localDivertedItems.length ? localDivertAbs : null,
      localDivertedClips: localDivertedItems.map(it => it.clipId),
      dilutionWarnings,
      batches: batchCommands,
    }, null, 2) + '\n',
    'utf8',
  );

  return {
    状态: 'ok',
    项目编号: ctx.id,
    底稿版本: baseVersion,
    底稿哈希: baseSha256,
    输出目录: path.relative(ctx.dir, outAbs).replace(/\\/g, '/'),
    视频条数: metrics.length,
    接触表总数: totalSheets,
    发送批次数: batchCommands.length,
    高敏转本地数: localDivertedItems.length,
    高敏转本地清单: localDivertRel,
    混排稀释预警: dilutionWarnings,
    附件清单: path.relative(ctx.dir, manifestAbs).replace(/\\/g, '/'),
    推荐命令: batchCommands.map(b => b.recommendedCommand),
    硬指标明细: metrics,
  };
}

function matchesSha256Prefix(declared, expected) {
  const d = String(declared || '').trim().toLowerCase();
  const e = String(expected || '').trim().toLowerCase();
  if (!d || !e) return true;
  if (!/^[a-f0-9]{12,64}$/u.test(d)) return false;
  return e === d || e.startsWith(d);
}

function buildSafetySkipResult(skipObj) {
  const clipIds = String(skipObj.clip_id || 'unknown')
    .split(/[,，;；]+/u)
    .map(s => s.trim())
    .filter(Boolean);
  return {
    verdict: 'MANUAL_CHECK_SAFETY_BLOCKED',
    skipped: true,
    summary: `网页端经断链换新窗重试仍被拦截（${skipObj.reason || skipObj.code || 'safety_blocked'}），已自动标记 manual_check_safety_blocked 跳过，请转本地多模态模型初筛。`,
    blockedInfo: {
      status: 'manual_check_safety_blocked',
      clipIds: clipIds.length ? clipIds : ['unknown'],
      code: String(skipObj.code || ''),
      reason: String(skipObj.reason || ''),
      blockedLogPath: String(skipObj.blockedLogPath || ''),
      lastReply: String(skipObj.lastReply || ''),
    },
    items: [],
  };
}

/**
 * 解析网页端返回的唯一机器格式 <<<MEDIA_AUDIT_JSON>>> 六档初筛看片 JSON（按送审条目 ID 与底稿版本核验，拦截空条目与截断块）。
 */
export function parseMediaAuditReply(
  replyText,
  { expectedClipIds = null, expectedBaseVersion = null, expectedBaseSha256 = null } = {},
) {
  const raw = String(replyText ?? '').replace(/^\uFEFF/u, '').trim();
  if (!raw) throw new Error('看片回执内容为空。');

  let jsonCandidate = '';
  const openCount = (raw.match(/<<<MEDIA_AUDIT_JSON>>>/gu) || []).length;
  const closeCount = (raw.match(/<<<END_MEDIA_AUDIT_JSON>>>/gu) || []).length;
  if (openCount !== closeCount) {
    throw new Error(`看片回执 <<<MEDIA_AUDIT_JSON>>> 标记截断或未成对闭合（open=${openCount}, close=${closeCount}）。`);
  }
  const markerMatches = [...raw.matchAll(/<<<MEDIA_AUDIT_JSON>>>\s*([\s\S]*?)\s*<<<END_MEDIA_AUDIT_JSON>>>/gu)];
  if (markerMatches.length > 1) {
    throw new Error('看片回执包含多个 <<<MEDIA_AUDIT_JSON>>> 块，单份回执只允许唯一机器结论块。');
  }
  if (markerMatches.length === 1) {
    const residual = raw.replace(/<<<MEDIA_AUDIT_JSON>>>\s*[\s\S]*?\s*<<<END_MEDIA_AUDIT_JSON>>>/gu, '');
    if (/<<<\s*(?:END_)?MEDIA_AUDIT_JSON|<<<[A-Z_]{2,}/u.test(residual)) {
      throw new Error('看片回执 <<<MEDIA_AUDIT_JSON>>> 外部残留截断或未闭合的机器标记。');
    }
    jsonCandidate = markerMatches[0][1].trim();
  } else {
    if (/<<<\s*(?:END_)?MEDIA_AUDIT_JSON|<<<[A-Z_]{2,}/u.test(raw)) {
      throw new Error('看片回执 <<<MEDIA_AUDIT_JSON>>> 标记截断或缺少 <<<END_MEDIA_AUDIT_JSON>>> 闭合标记。');
    }
    const fencedBlocks = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)].map(m => m[1].trim());
    const foundSkip = fencedBlocks.find(b => b.includes('"manual_check_safety_blocked"'))
      || (raw.startsWith('{') && raw.includes('"manual_check_safety_blocked"') ? raw : '');
    if (foundSkip) {
      let skipObj;
      try {
        skipObj = JSON.parse(foundSkip);
      } catch (err) {
        throw new Error(`遇阻跳过回执 JSON 语法解析失败: ${err.message}`);
      }
      if (skipObj?.status === 'manual_check_safety_blocked') {
        return buildSafetySkipResult(skipObj);
      }
    }
    throw new Error('回执中未找到唯一合法机器格式 <<<MEDIA_AUDIT_JSON>>> ... <<<END_MEDIA_AUDIT_JSON>>> 结构化块（已禁用裸 JSON 代码块回退）。');
  }

  jsonCandidate = jsonCandidate.replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch (err) {
    throw new Error(`看片回执 JSON 语法解析失败: ${err.message}`);
  }

  if (parsed?.status === 'manual_check_safety_blocked') {
    return buildSafetySkipResult(parsed);
  }

  const verdict = String(parsed?.verdict || '').trim().toUpperCase();
  if (!VALID_VERDICTS.has(verdict)) {
    throw new Error(`无效的全局看片结论 verdict="${parsed?.verdict}"，须为 PASS / PROVISIONAL / REVISE / REJECT。`);
  }
  if (!Array.isArray(parsed?.items)) {
    throw new Error('看片回执 JSON 缺少 items 数组。');
  }
  if (parsed.items.length === 0) {
    throw new Error('看片回执 items 不能为空数组（严禁 PASS 加空条目或空清单放行）。');
  }

  const declaredBaseVer = parsed?.base_version ? String(parsed.base_version).trim() : '';
  const declaredBaseSha = parsed?.base_sha256 ? String(parsed.base_sha256).trim() : '';
  if (expectedBaseVersion) {
    if (!declaredBaseVer) {
      throw new Error(`看片回执缺少 base_version 字段（期望 "${expectedBaseVersion}"）。`);
    }
    if (declaredBaseVer !== String(expectedBaseVersion).trim()) {
      throw new Error(`看片回执底稿版本不匹配：回执 base_version="${declaredBaseVer}"，期望 "${expectedBaseVersion}"。`);
    }
  }
  if (expectedBaseSha256) {
    if (!declaredBaseSha) {
      throw new Error(`看片回执缺少 base_sha256 字段（期望 "${expectedBaseSha256}"）。`);
    }
    if (!matchesSha256Prefix(declaredBaseSha, expectedBaseSha256)) {
      throw new Error(`看片回执底稿指纹不匹配：回执 base_sha256="${declaredBaseSha}"，期望 "${expectedBaseSha256}"。`);
    }
  }

  const toFiniteOrNull = v => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  const seenClipIds = new Set();
  const items = parsed.items.map((it, idx) => {
    const clipId = String(it?.clip_id || '').trim();
    const tier = String(it?.tier || '').trim();
    if (!clipId) throw new Error(`items[${idx}] 缺少 clip_id。`);
    if (seenClipIds.has(clipId)) {
      throw new Error(`看片回执包含重复的送审条目 clip_id="${clipId}"。`);
    }
    seenClipIds.add(clipId);
    if (!Object.hasOwn(SIX_TIER_META, tier)) {
      throw new Error(`items[${idx}] (${clipId}) 包含未知分流档位 tier="${tier}"。`);
    }
    const meta = SIX_TIER_META[tier];
    return {
      clip_id: clipId,
      tier,
      severity: String(it?.severity || meta.severity).trim(),
      summary: String(it?.summary || '').trim(),
      in_sec: toFiniteOrNull(it?.in_sec),
      out_sec: toFiniteOrNull(it?.out_sec),
      root_cause: String(it?.root_cause || '').trim(),
      action: String(it?.action || meta.route).trim(),
      flow_pack_hint: String(it?.flow_pack_hint || '').trim(),
      checks: it?.checks && typeof it.checks === 'object' ? it.checks : {},
    };
  });

  if (verdict === 'PASS') {
    const nonKeep = items.filter(it => !SIX_TIER_META[it.tier].zeroCost);
    if (nonKeep.length > 0) {
      throw new Error(
        `看片回执 verdict="PASS" 与返修/重抽条目冲突：${nonKeep.map(it => `${it.clip_id}(${it.tier})`).join('、')}。`,
      );
    }
  }

  if (Array.isArray(expectedClipIds) && expectedClipIds.length > 0) {
    const expectedSet = new Set(expectedClipIds.map(s => String(s ?? '').trim()).filter(Boolean));
    const missingClips = [...expectedSet].filter(cid => !seenClipIds.has(cid));
    const unexpectedClips = [...seenClipIds].filter(cid => !expectedSet.has(cid));
    if (missingClips.length > 0 || unexpectedClips.length > 0) {
      const parts = [];
      if (missingClips.length) parts.push(`漏审条目：${missingClips.join('、')}`);
      if (unexpectedClips.length) parts.push(`未知条目：${unexpectedClips.join('、')}`);
      throw new Error(`看片回执与送审清单条目不一致（${parts.join('；')}）。`);
    }
  }

  return {
    verdict,
    baseVersion: declaredBaseVer || null,
    baseSha256: declaredBaseSha || null,
    summary: String(parsed?.summary || '').trim(),
    items,
  };
}

/**
 * 读取网页端看片回执，按送审清单核验条目与底稿版本后生成结构化《六档返修交接单.md》。
 */
export function 解析看片回执(ctx, r = {}) {
  const receiptAbs = resolveInputPath(ctx.dir, r.回执, '回执');
  const raw = fs.readFileSync(receiptAbs, 'utf8');

  let manifest = null;
  if (r.清单) {
    const manifestAbs = resolveInputPath(ctx.dir, r.清单, '清单');
    manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8').replace(/^\uFEFF/u, ''));
  } else {
    const autoManifestAbs = path.join(path.dirname(receiptAbs), '03_附件发送清单.json');
    if (fs.existsSync(autoManifestAbs)) {
      manifest = JSON.parse(fs.readFileSync(autoManifestAbs, 'utf8').replace(/^\uFEFF/u, ''));
    }
  }

  let expectedClipIds = null;
  if (r.期望片段) {
    expectedClipIds = String(r.期望片段).split(/[,，;；]+/u).map(s => s.trim()).filter(Boolean);
  } else if (manifest && Array.isArray(manifest.batches) && manifest.batches.length > 0) {
    const batchMatch = path.basename(receiptAbs).match(/batch\s*(\d+)/iu);
    if (batchMatch) {
      const hitBatch = manifest.batches.find(b => Number(b.batch) === Number(batchMatch[1]));
      if (hitBatch && Array.isArray(hitBatch.clips)) expectedClipIds = hitBatch.clips;
    } else if (manifest.batches.length === 1 && Array.isArray(manifest.batches[0].clips)) {
      expectedClipIds = manifest.batches[0].clips;
    }
  }

  const expectedBaseVersion = r.底稿版本 ?? manifest?.baseVersion ?? null;
  const expectedBaseSha256 = r.底稿哈希 ?? manifest?.baseSha256 ?? null;
  const parsed = parseMediaAuditReply(raw, {
    expectedClipIds,
    expectedBaseVersion,
    expectedBaseSha256,
  });

  const tierCounts = Object.fromEntries(Object.keys(SIX_TIER_META).map(k => [k, 0]));
  let zeroCostCount = 0;
  let rerollOrReviewCount = 0;
  for (const item of parsed.items) {
    tierCounts[item.tier] += 1;
    if (SIX_TIER_META[item.tier].zeroCost) zeroCostCount += 1;
    else rerollOrReviewCount += 1;
  }

  const skippedClips = parsed.skipped ? (parsed.blockedInfo?.clipIds || []) : [];
  const lines = [
    `# ${ctx.id} 网页端看片初筛·六档返修交接单`,
    '',
    `- **来源回执**：\`${path.relative(ctx.dir, receiptAbs).replace(/\\/g, '/')}\``,
    `- **全局门禁结论**：\`${parsed.verdict}\``,
    `- **摘要诊断**：${parsed.summary || '（无）'}`,
    `- **条目统计**：共 ${parsed.items.length} 条｜**0 积分消化 ${zeroCostCount} 条**｜**需拍板或重抽 ${rerollOrReviewCount} 条**${skippedClips.length ? `｜**安全拦截跳过转本地 ${skippedClips.length} 条**` : ''}`,
    '',
    '> 提醒：本单为网页端多模态初筛结果；涉及听感细节与定稿签收仍须由本地多模态独立子代理（`Model: inherit / pro`）复核。',
    '',
  ];

  if (parsed.skipped) {
    const b = parsed.blockedInfo || {};
    lines.push(`## 五、网页端安全拦截跳过，转本地多模态初筛（${skippedClips.length}）`, '');
    for (const cid of skippedClips) {
      lines.push(`- **[\`${cid}\`]** \`manual_check_safety_blocked\` (${b.code || 'SAFETY_BLOCKED'}) — ${b.reason || '经断链重试仍被网页端安全分类器拦截'} → **处置**：改走本地多模态模型初筛或混入同场 2–3 条常规镜头重排。`);
    }
    if (b.blockedLogPath) {
      lines.push('', `- **本地拦截日志**：\`${b.blockedLogPath}\``);
    }
    lines.push('');
  } else {
    const groups = [
      { title: '一、0 积分直接放行与 OpenFilm 裁切/剪辑追回', tiers: ['1_keep', '2_trim', '6_edit_recover'] },
      { title: '二、后期修补与 Google Flow 局修建议（flow_pack）', tiers: ['3_post_fix'] },
      { title: '三、人工拍板队列（建议重抽，可豁免或切镜遮挡）', tiers: ['4_optional_reroll'] },
      { title: '四、阻断级必须重抽（退回分镜/参考图改写）', tiers: ['5_must_reroll'] },
    ];

    for (const g of groups) {
      const matched = parsed.items.filter(it => g.tiers.includes(it.tier));
      lines.push(`## ${g.title}（${matched.length}）`, '');
      if (!matched.length) {
        lines.push('无。', '');
        continue;
      }
      for (const it of matched) {
        const meta = SIX_TIER_META[it.tier];
        const win = (it.in_sec !== null || it.out_sec !== null)
          ? ` | 可用窗口: ${it.in_sec ?? 0}s–${it.out_sec ?? '尾'}s`
          : '';
        const cause = it.root_cause ? ` | 根因: \`${it.root_cause}\`` : '';
        const flow = it.flow_pack_hint ? ` | Flow局修: ${it.flow_pack_hint}` : '';
        lines.push(`- **[\`${it.clip_id}\`]** \`${meta.label}\` (${it.severity})${win}${cause} — ${it.summary} → **处置**：${it.action}${flow}`);
      }
      lines.push('');
    }
  }

  const markdown = lines.join('\n');
  let outRel = null;
  if (r.输出) {
    const outAbs = path.isAbsolute(r.输出) ? path.resolve(r.输出) : 本地路径(ctx.dir, r.输出);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, markdown, 'utf8');
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
  }

  return {
    状态: 'ok',
    项目编号: ctx.id,
    全局结论: parsed.verdict,
    总条数: parsed.items.length,
    零积分消化数: zeroCostCount,
    需拍板或重抽数: rerollOrReviewCount,
    遇阻跳过数: skippedClips.length,
    分档统计: tierCounts,
    输出文件: outRel,
    交接单预览: markdown,
  };
}
