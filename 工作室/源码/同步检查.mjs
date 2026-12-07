import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 文件摘要, 本地路径 } from './存储.mjs';
import { 精确版本 } from './资产.mjs';
import { resolveMediaTools } from './制作送模四视图.mjs';
import {
  findFragmentSecondRanges,
  isClear4ViewPath,
  MAX_REF_AUDIO_SECONDS,
  validateModelResolution,
  validatePromptLength,
  verifyAllSync,
  wavDurationSeconds,
} from './verify_all_sync.mjs';
import { runNewApiVideoPreflight } from './verify_newapivideo_preflight.mjs';

/** 探测参考音频时长（秒）：.wav 用纯 JS 解析，.mp3/.m4a 调用本机 ffprobe。 */
export function probeAudioDurationSeconds(absPath) {
  if (/\.wav$/iu.test(absPath)) return wavDurationSeconds(absPath);
  const { ffprobe } = resolveMediaTools();
  const out = execFileSync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', absPath,
  ], { encoding: 'utf8', windowsHide: true });
  const sec = Number(String(out).trim());
  if (!Number.isFinite(sec)) throw new Error(`ffprobe 未返回有效时长: ${absPath}`);
  return sec;
}

function loadProjectSyncPolicy(projectDir) {
  const policyPath = path.join(projectDir, '配置', '同步规则.json');
  if (!fs.existsSync(policyPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    throw new Error(`项目同步规则 JSON 解析失败 (${policyPath}): ${err.message}`);
  }
}

function walkHandoffMarkdowns(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name.includes('归档')) continue;
      out.push(...walkHandoffMarkdowns(abs));
    } else if (ent.isFile() && ent.name.endsWith('.md') && ent.name.includes('手点交接单')) {
      out.push(abs);
    }
  }
  return out.sort();
}

export function checkHandoffSheets(ctx, errors, warnings, passes, syncPolicy = {}, audioDurationReader = probeAudioDurationSeconds) {
  const scriptDir = path.join(ctx.dir, '制作资料', '剧本');
  const sheets = walkHandoffMarkdowns(scriptDir);
  if (!sheets.length) return;
  let refsChecked = 0;
  for (const sheetAbs of sheets) {
    const relSheet = path.relative(ctx.dir, sheetAbs).replace(/\\/g, '/');
    const text = fs.readFileSync(sheetAbs, 'utf8').replace(/```[\s\S]*?```/gu, '');
    for (const m of text.matchAll(/\[[^\]]+\]\(<([^>]+)>\)|\[[^\]]+\]\(([^)]+)\)/gu)) {
      const target = (m[1] ?? m[2]).trim().split('#')[0];
      if (!target || /^(https?:|mailto:|conversation:)/i.test(target)) continue;
      if (!/\.(txt|png|jpe?g|webp|wav|mp3|m4a)$/iu.test(target)) continue;
      let absTarget;
      if (/^file:\/\//i.test(target)) {
        try {
          absTarget = fileURLToPath(target);
        } catch {
          errors.push(`手点交接单链接无效 (${relSheet} -> ${target})`);
          continue;
        }
      } else {
        let decoded = target;
        try { decoded = decodeURIComponent(target); } catch { /* keep raw */ }
        absTarget = path.resolve(path.dirname(sheetAbs), decoded);
      }
      refsChecked++;
      if (!fs.existsSync(absTarget) || fs.statSync(absTarget).size === 0) {
        errors.push(`手点交接单引用缺失或为空 (${relSheet} -> ${target})`);
        continue;
      }
      const ext = path.extname(absTarget).toLowerCase();
      if (ext === '.webp') {
        errors.push(`手点交接单禁用 .webp 参考图 (${relSheet} -> ${target})`);
      } else if (['.png', '.jpg', '.jpeg'].includes(ext)) {
        if (isClear4ViewPath(absTarget, syncPolicy.clear4ViewPatterns)) {
          errors.push(`手点交接单严禁使用清晰四视图原版直出 (${relSheet} -> ${target})`);
        }
      } else if (ext === '.txt') {
        const txtContent = fs.readFileSync(absTarget, 'utf8');
        const firstLine = (txtContent.split(/\r?\n/u)[0] || '').trim();
        const isMagi2 = /magi[-_]?2/i.test(absTarget) || /magi[-_]?2/i.test(firstLine);
        const resMatch = firstLine.match(/\b(480p|720p|1080p|2k|4k)\b/i);
        const resErr = validateModelResolution(
          `${relSheet} -> ${path.basename(absTarget)}`,
          isMagi2 ? 'magi-2' : '',
          resMatch ? resMatch[1] : '',
        );
        if (resErr) errors.push(resErr);
        validatePromptLength(`${relSheet} -> ${path.basename(absTarget)}`, txtContent, errors, warnings);
        const fragHits = findFragmentSecondRanges(txtContent);
        if (fragHits.length) {
          warnings.push(`${relSheet} -> ${path.basename(absTarget)} 含跨度 < 1s 的碎秒表时间段（重送前按动作节拍合并）: ${fragHits.join(',')}`);
        }
      } else if (['.wav', '.mp3', '.m4a'].includes(ext)) {
        let sec;
        try {
          sec = audioDurationReader(absTarget);
        } catch (err) {
          errors.push(`手点交接单参考音频无法探测时长 (${relSheet} -> ${target}): ${err.message}`);
          continue;
        }
        if (sec > MAX_REF_AUDIO_SECONDS) {
          errors.push(`手点交接单参考音频超长 (${relSheet} -> ${target}): ${sec.toFixed(3)}s > ${MAX_REF_AUDIO_SECONDS}s`);
        }
      }
    }
  }
  if (refsChecked > 0) {
    passes.push(`独立手点交接单预检通过：核对 ${sheets.length} 份交接单 / ${refsChecked} 条净稿与参考附件。`);
  }
}

export function discoverToonflowWorkspace(projectDir, explicitWorkspace) {
  if (explicitWorkspace) {
    return path.isAbsolute(explicitWorkspace) ? explicitWorkspace : 本地路径(projectDir, explicitWorkspace);
  }
  const prepRoot = path.join(projectDir, '生产过程', '制作准备');
  if (!fs.existsSync(prepRoot)) return null;
  const dirs = fs.readdirSync(prepRoot, { withFileTypes: true }).filter(d => d.isDirectory());
  for (const d of dirs) {
    const candidate = path.join(prepRoot, d.name);
    if (/toonflow/iu.test(d.name)) return candidate;
    const files = fs.readdirSync(candidate).filter(f => f.endsWith('.json'));
    const hasToonflowCanvas = files.some(f => {
      try {
        return JSON.parse(fs.readFileSync(path.join(candidate, f), 'utf8'))?.toonflowCanvas === true;
      } catch {
        return false;
      }
    });
    if (hasToonflowCanvas) return candidate;
  }
  for (const d of dirs) {
    const candidate = path.join(prepRoot, d.name);
    if (fs.existsSync(path.join(candidate, 'OiiOii短段手点入口'))) return candidate;
  }
  const withJson = dirs.find(d => fs.readdirSync(path.join(prepRoot, d.name)).some(f => f.endsWith('.json')));
  return withJson ? path.join(prepRoot, withJson.name) : null;
}

/**
 * Verify SSOT integrity (`项目数据库.sqlite` + `冻结快照/`), then validate one-way compiled artifacts
 * (Toonflow local canvases + OiiOii manifests/remote) for duration, prompt SHA-256 hash, and ref IDs.
 */
export async function 同步检查(ctx, options = {}) {
  const errors = [];
  const warnings = [];
  const ssotPasses = [];

  // 1. SSOT integrity: every adopted asset version must verify cleanly against 冻结快照/ and disk source_file hash.
  const adopted = ctx.db.prepare('SELECT 资产编号, 版本号, 依据 FROM 采用 ORDER BY 资产编号').all();
  let sourceDriftChecked = 0;
  for (const row of adopted) {
    try {
      const snap = 精确版本(ctx, row.资产编号, row.版本号);
      const srcRel = snap.body?.data?.source_file;
      const srcSha = snap.body?.data?.sha256;
      if (srcRel && srcSha) {
        sourceDriftChecked++;
        const diskAbs = 本地路径(ctx.dir, srcRel);
        if (!fs.existsSync(diskAbs)) {
          errors.push(`已采用设定磁盘文件缺失 (${row.资产编号}@${row.版本号}): ${srcRel}`);
        } else {
          const curSha = 文件摘要(diskAbs).sha256;
          if (curSha !== srcSha) {
            errors.push(`已采用设定磁盘与 SQLite 主源漂移 (${row.资产编号}@${row.版本号}): ${srcRel} (${curSha.slice(0, 12)} != ${srcSha.slice(0, 12)})，请先运行 接入 同步设定`);
          }
        }
      }
    } catch (err) {
      errors.push(`主源冻结快照损坏或缺失 (${row.资产编号}@${row.版本号}): ${err.message}`);
    }
  }
  if (errors.length === 0) {
    ssotPasses.push(`SSOT 主源核验通过：${adopted.length} 条采用版本与冻结快照一致（含 ${sourceDriftChecked} 份设定磁盘哈希一致）。`);
  }

  const syncPolicy = loadProjectSyncPolicy(ctx.dir);

  // 1b. Independent handoff checklists & standalone Magi-2 clean prompts
  checkHandoffSheets(ctx, errors, warnings, ssotPasses, syncPolicy, options.audioDurationReader);

  // 2. Discover Toonflow + OiiOii compilation workspace
  const toonsDir = discoverToonflowWorkspace(ctx.dir, options.工作区);
  if (!toonsDir) {
    errors.push(`未找到项目 ${ctx.id} 下的 Toonflow/OiiOii 生产工作区（可通过 --工作区 指定）。`);
    return {
      状态: 'blocked',
      允许手点: false,
      项目编号: ctx.id,
      主源规则: '项目数据库.sqlite + 冻结快照 为唯一主源；Toonflow 画布、OiiOii 远端、净稿清单均为单向编译产物',
      通过项: ssotPasses,
      错误: errors,
    };
  }

  const oiioiiDir = options.OiiOii目录
    ? (path.isAbsolute(options.OiiOii目录) ? options.OiiOii目录 : 本地路径(ctx.dir, options.OiiOii目录))
    : path.join(toonsDir, 'OiiOii短段手点入口');
  const episodeCanvasRegex = syncPolicy.episodeCanvasPattern
    ? new RegExp(syncPolicy.episodeCanvasPattern, 'iu')
    : undefined;

  const syncReport = verifyAllSync({
    toonsDir,
    oiioiiDir: options.OiiOii目录 ? oiioiiDir : null,
    enableOiioii: options.OiiOii目录 ? true : syncPolicy.enableOiiOii,
    ...(episodeCanvasRegex ? { episodeCanvasRegex } : {}),
    offline: Boolean(options.offline),
    cliJs: options.cliJs,
    oiioii: options.oiioii,
    durationReader: options.durationReader,
    clear4ViewPatterns: syncPolicy.clear4ViewPatterns || [],
    bannedHudBasenames: syncPolicy.bannedHudBasenames || [],
    bannedHudUriPatterns: syncPolicy.bannedHudUriPatterns || [],
    singleCardBasenames: syncPolicy.singleCardBasenames || [],
    uiMasterBasename: syncPolicy.uiMasterBasename || '',
    extraLeakedMetaPatterns: syncPolicy.extraLeakedMetaPatterns || [],
    ignoreMissingMediaFiles: new Set(syncPolicy.ignoreMissingMediaFiles || []),
  });

  // 3. Run offline newApiVideo preflight on active Toonflow episode canvases (zero network, zero cost)
  let preflight = null;
  try {
    const defaultLocalProvider = process.env.TOONFLOW_NEWAPI_PROVIDER || 'D:/stable/data/providers/newApiVideo.ts';
    const providerPath = options.providerPath ?? (fs.existsSync(defaultLocalProvider) ? defaultLocalProvider : null);
    preflight = await runNewApiVideoPreflight({
      workspaceDir: toonsDir,
      provider: options.provider || null,
      providerPath,
      extraLeakedMetaPatterns: syncPolicy.extraLeakedMetaPatterns || [],
      ...(episodeCanvasRegex ? { episodeCanvasRegex } : {}),
    });
  } catch (err) {
    errors.push(`Toonflow 预检失败: ${err.message}`);
  }

  const allErrors = [...errors, ...syncReport.错误];
  const allWarnings = [...warnings, ...(syncReport.warnings || syncReport.警告 || [])];
  const allPasses = [
    ...ssotPasses,
    ...syncReport.通过项,
    ...(preflight ? [`Toonflow 预检通过：${preflight.results.length}/${preflight.totalNodes} 节点 ($0 / 0 网络)。`] : []),
  ];
  const ok = allErrors.length === 0;

  return {
    状态: ok ? 'checked' : 'blocked',
    允许手点: ok,
    项目编号: ctx.id,
    模式: syncReport.模式,
    主源规则: '项目数据库.sqlite + 冻结快照 为唯一主源；Toonflow 画布、OiiOii 远端、净稿清单均为单向编译产物，禁止反向写回',
    工作区目录: toonsDir,
    远端空间ID: syncReport.远端空间ID,
    当前积分: syncReport.当前积分,
    摘要: {
      采用资产数: adopted.length,
      Toonflow活跃视频段数: syncReport.摘要.Toonflow活跃视频段数,
      OiiOii分段数: syncReport.摘要.OiiOii分段数,
      警告数: allWarnings.length,
      错误数: allErrors.length,
    },
    通过项: allPasses,
    警告: allWarnings,
    warnings: allWarnings,
    提示: syncReport.提示 || [],
    错误: allErrors,
    Toonflow明细: syncReport.Toonflow明细,
    OiiOii明细: syncReport.OiiOii明细,
  };
}
