import fs from 'node:fs';
import path from 'node:path';
import { 文件摘要 } from '../存储.mjs';
import { getDefaultGpuLockPath, runExec, withGpuSerialLock } from './环境与锁.mjs';
import { requireOpenFilmLookVersion, runOpenfilmFilmCli } from './原生CLI.mjs';

const LOUDNESS = /♪\s+mix\s+(-?[\d.]+)\s+LUFS integrated\s+·\s+true peak\s+(-?[\d.]+|-inf)\s+dBTP/iu;
const WHITE_LIST = {
  impact: ['white flash', 'jumping frame'],
  black_card: ['black', 'still picture', 'gap', 'flat'],
  fade_to_black: ['black', 'flat'],
  intentional_hold: ['still picture', 'flat'],
  bright_cut: ['white flash'],
};

function frameWindow(start, end, fps, { exclusiveEnd = false, pointSample = false } = {}) {
  const startFrame = pointSample
    ? Math.max(0, Math.floor(Number(start) * fps + 1e-6))
    : Math.round(Number(start) * fps);
  const endFrame = end === undefined ? startFrame + 1 : Math.round(Number(end) * fps) + (exclusiveEnd ? 0 : 1);
  return { startFrame, endFrame: Math.max(startFrame + 1, endFrame) };
}

function approved(windows, finding) {
  return windows.find(window => (WHITE_LIST[window.type]?.includes(finding.kind)
      || window.type === 'impact' && finding.kind === 'flat' && window.flatClipId && window.flatClipId === finding.clipId)
    && Number.isInteger(window.startFrame) && Number.isInteger(window.endFrame)
    && window.startFrame >= 0 && window.endFrame > window.startFrame
    && window.startFrame <= finding.startFrame && window.endFrame >= finding.endFrame);
}

export function checkMasterLoudness(measured) {
  const lufs = measured?.integratedLufs;
  const peak = measured?.truePeakDb;
  if (!Number.isFinite(lufs) || !Number.isFinite(peak)) return '缺少有效的 EBU R128 综合响度或真峰测值。';
  if (lufs < -15.5 || lufs > -12.5 || peak > -1) return '响度 ' + lufs + ' LUFS，真峰 ' + peak + ' dBTP，超出母版范围。';
  return null;
}

export function collectOpenFilmQualityWindows(plan, timeline = {}, projDir) {
  const windows = [];
  for (const shot of plan?.solvedShots || []) {
    const impact = shot.impactFramePlan;
    if (!impact || shot.nativeHidden || shot.videoDisabled) continue;
    const flash = shot.startFrame + impact.hitAtFrame;
    const shake = shot.startFrame + impact.resumeFrame;
    if (shot.impact?.flashFrames > 0 && impact.flashAssetRel) {
      const flashMode = shot.impact.flashMode;
      windows.push({
        type: 'impact', startFrame: flash, endFrame: flash + shot.impact.flashFrames,
        ...(flashMode === 'white' ? { flatClipId: 'fx_impact_' + shot.id } : {}),
      });
    }
    if (impact.shakeFrames > 0) windows.push({ type: 'impact', startFrame: shake, endFrame: shake + impact.shakeFrames });
  }
  for (const entry of timeline.pictureQualityWindows || []) {
    if (!['black_card', 'fade_to_black', 'intentional_hold', 'bright_cut'].includes(entry?.type) || !entry.approvedBy?.trim?.() || !entry.reason?.trim?.()) continue;
    if (!Number.isInteger(entry.startFrame) || !Number.isInteger(entry.endFrame) || entry.endFrame > Number(plan?.totalFrames || 0)) continue;
    if (!entry.evidenceRel || !projDir || path.isAbsolute(entry.evidenceRel)) continue;
    const evidence = path.resolve(projDir, entry.evidenceRel);
    const relative = path.relative(projDir, evidence);
    if (!relative || relative.startsWith('..') || !fs.existsSync(evidence) || !fs.statSync(evidence).isFile()) continue;
    if (!plan?.nativeState?.hash || entry.nativeStateSha256 !== plan.nativeState.hash
        || 文件摘要(evidence).sha256 !== entry.evidenceSha256) continue;
    if (entry.type === 'black_card' && timeline.pictureBlackOk !== true) continue;
    windows.push(entry);
  }
  return windows;
}

export function parseOpenFilmLook({ stdout = '', stderr = '', mode, fps = 24, windows = [], exitError = null }) {
  const output = (stdout + '\n' + stderr).replace(/\x1b\[[\d;]*[A-Za-z]/gu, '');
  const errors = [];
  const warnings = [];
  const findings = [];
  if (exitError) errors.push('OpenFilm Look 未验证：' + exitError);
  const lines = output.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (lines.some(line => /^!\s*(?:…|\.{3})\s+and\s+\d+\s+more/iu.test(line))) errors.push('OpenFilm Look 告警输出截断，需补全复核。');
  function addFinding(kind, range, detail, clipId) {
    const finding = { kind, ...range, ...(clipId ? { clipId } : {}), detail };
    const window = approved(windows, finding);
    findings.push(window ? { ...finding, exempt: window.type } : finding);
    if (!window) errors.push(detail + ' [帧 ' + finding.startFrame + ', ' + finding.endFrame + ')');
  }
  for (const line of lines) {
    if (line.startsWith('✗')) errors.push(line);
    if (!line.startsWith('!')) continue;
    if (mode === 'full') {
      const match = /^!\s+(white flash|jumping frame|still picture|black)\s+at\s+([\d.]+)s?(?:\s*[–—-]\s*([\d.]+)s?)?:/iu.exec(line);
      if (match) addFinding(match[1].toLowerCase(), frameWindow(match[2], match[3], fps, { exclusiveEnd: true }), line);
      else if (!/^!\s*(?:…|\.{3})\s+and/iu.test(line)) errors.push('无法识别的成片 Look 告警：' + line);
      continue;
    }
    if (/clips overlap on a track/iu.test(line)) {
      errors.push(line);
    } else if (/nothing is drawn/iu.test(line)) {
      const times = [...line.matchAll(/([\d.]+)s\b/gu)].map(match => match[1]);
      if (times.length === 2) addFinding('gap', frameWindow(times[0], times[1], fps, { exclusiveEnd: true }), line);
      else errors.push(line);
    } else if (/one flat color halfway through/iu.test(line)) {
      const flatClips = [...line.matchAll(/([\d.]+)s\s+\(([^)]+)\)/gu)];
      if (!flatClips.length) errors.push(line);
      for (const [, time, clipId] of flatClips) addFinding('flat', frameWindow(time, undefined, fps, { pointSample: true }), line, clipId);
    } else if (/window\.film\.audio is not played|sound \d+ plays nothing|every frame looks the same/iu.test(line)) {
      errors.push(line);
    } else {
      warnings.push(line);
    }
  }
  let loudness = null;
  if (mode === 'full') {
    const clean = lines.some(line => /^✓ every frame watched at \d/u.test(line));
    const sawScan = lines.some(line => /^watching every frame\s+\(/u.test(line));
    if (!clean && !(sawScan && findings.length)) errors.push('OpenFilm Look 缺少完整逐帧结果。');
  } else {
    if (!lines.some(line => /^✓ \d+ frames drawn twice, in two shuffled orders: same t, same picture/u.test(line))) {
      errors.push('OpenFilm Look 缺少乱序双遍的完成结果。');
    }
    const match = output.match(LOUDNESS);
    if (match) {
      loudness = { integratedLufs: Number(match[1]), truePeakDb: Number(match[2]) };
      const message = checkMasterLoudness(loudness);
      if (message) warnings.push(message);
    } else {
      errors.push('OpenFilm Look 缺少工程混音测值。');
    }
  }
  return { status: errors.length ? 'blocked' : 'passed', errors, warnings, findings, loudness, output };
}

async function saveFindingFrames({ bins, media, evidenceDir, findings, totalFrames }) {
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) return [];
  const frames = new Set();
  for (const { startFrame, endFrame, exempt } of findings) {
    if (exempt) continue;
    for (const frame of [startFrame - 1, startFrame, endFrame - 1, endFrame]) {
      if (frame >= 0 && frame < totalFrames) frames.add(frame);
    }
  }
  if (!frames.size) return [];
  const ordered = [...frames].sort((a, b) => a - b);
  const stage = fs.mkdtempSync(path.join(evidenceDir, '.frames-'));
  try {
    const select = ordered.map(frame => 'eq(n,' + frame + ')').join('+');
    await runExec(bins.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', media,
      '-an', '-vf', "select='" + select + "',scale=640:-2", '-fps_mode', 'passthrough', '-start_number', '0',
      path.join(stage, '%03d.png'),
    ], { env: bins.env, timeout: 10 * 60_000 });
    return ordered.map((frame, index) => {
      const source = path.join(stage, String(index).padStart(3, '0') + '.png');
      const target = path.join(evidenceDir, 'frame-' + String(frame).padStart(6, '0') + '.png');
      fs.copyFileSync(source, target);
      return target;
    });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export async function runOpenFilmLookGate({ projDir, bins, fps, windows, media, totalFrames, evidenceDir, version, nativeStateSha256, gpuLockPath = getDefaultGpuLockPath() }) {
  const mode = media ? 'full' : 'preflight';
  let result;
  try {
    version ||= await requireOpenFilmLookVersion(bins, projDir);
    result = await withGpuSerialLock(
      gpuLockPath, 'openfilm_look_' + mode,
      () => runOpenfilmFilmCli(bins, media ? ['look', media, '--full'] : ['look', '--loudness=-14'], {
        cwd: projDir, timeout: 15 * 60_000,
      }),
    );
  } catch (error) {
    result = { stdout: error.stdout, stderr: error.stderr, exitError: error.message };
  }
  const report = { version: version || null, mode, nativeStateSha256, ...parseOpenFilmLook({ ...result, mode, fps, windows }) };
  const files = [];
  if (evidenceDir) {
    fs.mkdirSync(evidenceDir, { recursive: true });
    for (const line of report.output.split(/\r?\n/u)) {
      const shown = line.match(/^→\s+(.+\.(?:png|jpe?g))$/iu)?.[1];
      const comparisons = line.match(/^\s*compare (.+\.(?:png|jpe?g)) with (.+\.(?:png|jpe?g))$/iu)?.slice(1) || [];
      for (const value of [shown, ...comparisons].filter(Boolean)) {
        const source = path.resolve(projDir, value);
        const rel = path.relative(projDir, source);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(source)) continue;
        const dest = path.join(evidenceDir, path.basename(source));
        fs.copyFileSync(source, dest);
        files.push(dest);
      }
    }
    if (media) {
      try {
        files.push(...await saveFindingFrames({ bins, media, evidenceDir, findings: report.findings, totalFrames }));
      } catch (error) {
        report.warnings.push('异常帧证据提取失败：' + error.message);
      }
    }
    fs.writeFileSync(path.join(evidenceDir, 'look.txt'), report.output, 'utf8');
    fs.writeFileSync(path.join(evidenceDir, 'report.json'), JSON.stringify({ ...report, output: undefined, files }, null, 2) + '\n', 'utf8');
  }
  return { ...report, output: undefined, files };
}
