import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 文件摘要, 本地路径, 读取项目同步规则 } from './存储.mjs';
import { 精确版本 } from './资产.mjs';
import { resolveMediaTools } from './制作送模四视图.mjs';
import {
  buildLeakedMetaRegex,
  DEFAULT_LEAKED_META_RE,
  findFragmentSecondRanges,
  isClear4ViewPath,
  MAX_REF_AUDIO_SECONDS,
  stripDialogueQuotes,
  validateModelResolution,
  validatePromptLength,
  verifyAllSync,
  wavDurationSeconds,
} from './verify_all_sync.mjs';
import { runNewApiVideoPreflight } from './verify_newapivideo_preflight.mjs';
import {
  detectShadowSettingFiles,
  evaluateStageAssetRules,
  extractShotStageMetadata,
  inferEpisodeAndChapterContext,
  isHeadlessMannequinAsset,
  naturalCompare,
  validateStateLedgerSchema,
} from './连戏与批处理门禁.mjs';
import {
  loadAdoptedEpisodeManifests,
  verifyAdoptedShotsAgainstTargets,
} from './分集派生与核验.mjs';
import {
  scanClass1SpecialSubjects,
  scanConcreteTextDeadlines,
  scanConcreteVisualDeadlines,
} from './合规刻度2026.mjs';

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

function walkHandoffMarkdowns(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (/(?:归档|历史|旧版|退役|备份)/u.test(ent.name)) continue;
      out.push(...walkHandoffMarkdowns(abs));
    } else if (ent.isFile() && ent.name.endsWith('.md') && ent.name.includes('手点交接单')) {
      out.push(abs);
    }
  }
  return out.sort();
}

export function checkHandoffSheets(ctx, errors, warnings, passes, syncPolicy = {}, audioDurationReader = probeAudioDurationSeconds) {
  const scriptDir = path.join(ctx.dir, '制作资料', '剧本');
  const prepDir = path.join(ctx.dir, '生产过程', '制作准备');
  const sheets = [...new Set([...walkHandoffMarkdowns(scriptDir), ...walkHandoffMarkdowns(prepDir)])].sort();
  if (!sheets.length) return;
  const effectiveMetaRe = buildLeakedMetaRegex(DEFAULT_LEAKED_META_RE, syncPolicy.extraLeakedMetaPatterns || []);
  let refsChecked = 0;
  for (const sheetAbs of sheets) {
    const relSheet = path.relative(ctx.dir, sheetAbs).replace(/\\/g, '/');
    const text = fs.readFileSync(sheetAbs, 'utf8').replace(/```[\s\S]*?```/gu, '');
    for (const m of text.matchAll(/\[[^\]]+\]\(<([^>]+)>\)|\[[^\]]+\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/gu)) {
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
        if (isHeadlessMannequinAsset(absTarget)) {
          errors.push(`手点交接单严禁使用无头空气人台/衣架服装图送模 (${relSheet} -> ${target})`);
        }
        if (Array.isArray(syncPolicy.stageAssetRules) && syncPolicy.stageAssetRules.length > 0) {
          const sheetHead = text.split(/\r?\n/u).slice(0, 12).join('\n');
          const sheetCtx = inferEpisodeAndChapterContext({ scriptText: sheetHead, epHint: relSheet });
          const nearIdx = m.index || 0;
          const prevChunk = text.slice(Math.max(0, nearIdx - 420), nearIdx);
          const secMatches = [...prevChunk.matchAll(/###\s+([^\n]+)/gu)];
          const secTitle = secMatches.length ? secMatches[secMatches.length - 1][1] : '';
          const shotMeta = extractShotStageMetadata({ title: secTitle, canvasFile: relSheet });
          const effCtx = {
            epNum: shotMeta.epNum ?? sheetCtx.epNum,
            minCh: shotMeta.minCh ?? sheetCtx.minCh,
            maxCh: shotMeta.maxCh ?? sheetCtx.maxCh,
            adoptedVersion: shotMeta.adoptedVersion,
            adoptedAssets: shotMeta.adoptedAssets,
            isFlashbackShot: shotMeta.isFlashbackShot,
          };
          const vios = evaluateStageAssetRules(absTarget, effCtx, syncPolicy.stageAssetRules, {
            isFlashbackShot: shotMeta.isFlashbackShot,
            flashbackShots: syncPolicy.flashbackShots,
          });
          for (const v of vios) {
            errors.push(`手点交接单阶段资产穿帮拦截 (${relSheet} [${v.currentContext}] -> ${path.basename(absTarget)}): ${v.reason}`);
          }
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
        const promptNoDlg = stripDialogueQuotes(txtContent);
        if (effectiveMetaRe && effectiveMetaRe.test(promptNoDlg)) {
          const hits = promptNoDlg.match(new RegExp(effectiveMetaRe.source, 'gu')) || [];
          errors.push(`${relSheet} -> ${path.basename(absTarget)} 含泄露元词/否定词: ${[...new Set(hits)].join(',')}`);
        }
        const fragHits = findFragmentSecondRanges(txtContent);
        if (fragHits.length) {
          errors.push(`${relSheet} -> ${path.basename(absTarget)} 含跨度 < 1s 的碎秒表时间段（重送前按动作节拍合并）: ${fragHits.join(',')}`);
        }
        const class1Hits = scanClass1SpecialSubjects(txtContent, syncPolicy.class1ExemptTerms || []);
        if (class1Hits.length) {
          errors.push(`${relSheet} -> ${path.basename(absTarget)} 触犯一类特殊题材现实标识（防提级阻断）: ${class1Hits.join(',')}`);
        }
        const deadlineHits = [...scanConcreteVisualDeadlines(promptNoDlg), ...scanConcreteTextDeadlines(txtContent)];
        if (deadlineHits.length) {
          errors.push(`${relSheet} -> ${path.basename(absTarget)} 触犯具体画面/文本死线: ${[...new Set(deadlineHits)].join(',')}`);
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

/**
 * 独立校验专属制作补充中显式声明的「当前引用」Markdown 链接是否存在（不依赖是否存在手点交接单）。
 */
export function checkSupplementCurrentRefs(ctx, errors) {
  const suppAbs = path.join(ctx.dir, '制作资料', `${ctx.id}专属制作补充.md`);
  if (!fs.existsSync(suppAbs)) return;
  const suppText = fs.readFileSync(suppAbs, 'utf8')
    .replace(/```[\s\S]*?```/gu, '')
    .replace(/`[^`\n]+`/gu, '');
  const headingBlocks = [...suppText.matchAll(/(?:^|\n)(#{1,4})\s*[^\n]*当前引用[^\n]*(?:\n|$)([\s\S]*?)(?=\n#{1,4}\s+|$)/gu)]
    .map(m => m[0]);
  const bulletBlocks = headingBlocks.length === 0
    ? [...suppText.matchAll(/(?:^|\n)[-*]\s*(?:\*\*[^*\n]*当前引用[^*\n]*\*\*|当前引用)[^\n]*(?:\n(?:[ \t]+[-*]|\s{2,})[^\n]*)*/gu)].map(m => m[0])
    : [];
  const pickedBlocks = headingBlocks.length > 0 ? headingBlocks : bulletBlocks;
  const scanSupp = pickedBlocks.length > 0 ? pickedBlocks.join('\n') : suppText;
  for (const m of scanSupp.matchAll(/\[[^\]]+\]\(<([^>]+)>\)|\[[^\]]+\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/gu)) {
    const target = (m[1] ?? m[2]).trim().split('#')[0];
    if (!target || /^(https?:|mailto:|conversation:)/i.test(target)) continue;
    let absTarget;
    if (/^file:\/\//i.test(target)) {
      try { absTarget = fileURLToPath(target); } catch { errors.push(`专属制作补充链接无效 (${target})`); continue; }
    } else {
      let decoded = target;
      try { decoded = decodeURIComponent(target); } catch { /* keep raw */ }
      absTarget = path.resolve(path.dirname(suppAbs), decoded);
    }
    if (!fs.existsSync(absTarget)) {
      errors.push(`专属制作补充当前引用缺失 (制作资料/${ctx.id}专属制作补充.md -> ${target})`);
    }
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
  const adoptedMap = new Map(adopted.map(r => [r.资产编号, r.版本号]));
  const adoptedSourceFiles = new Map();
  let sourceDriftChecked = 0;
  for (const row of adopted) {
    try {
      const snap = 精确版本(ctx, row.资产编号, row.版本号);
      const isSyncableSetting = snap.body?.data?.format === 'markdown'
        && Boolean(snap.body?.data?.source_file)
        && (!snap.body?.source_kind || snap.body.source_kind === '制作设定');
      if (isSyncableSetting) {
        for (const ref of snap.body?.refs || []) {
          if (!ref?.asset_id || !ref?.version) continue;
          const curUpstreamVer = adoptedMap.get(ref.asset_id);
          if (curUpstreamVer && curUpstreamVer !== ref.version) {
            errors.push(`已采用资产引用过期上游版本 (${row.资产编号}@${row.版本号} 仍锁 ${ref.asset_id}@${ref.version}，当前采用为 ${curUpstreamVer})，请运行 接入 同步设定 级联对齐`);
          }
        }
      }
      const srcRel = snap.body?.data?.source_file;
      const srcSha = snap.body?.data?.sha256;
      if (srcRel) adoptedSourceFiles.set(row.资产编号, srcRel);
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
          if (/-STATE-\d+$/iu.test(row.资产编号) || /^STATE-/iu.test(path.posix.basename(String(srcRel).replace(/\\/g, '/')))) {
            const stateCheck = validateStateLedgerSchema(fs.readFileSync(diskAbs, 'utf8'));
            for (const se of stateCheck.errors) errors.push(`${srcRel}: ${se}`);
          }
        }
      }
    } catch (err) {
      errors.push(`主源冻结快照损坏或缺失 (${row.资产编号}@${row.版本号}): ${err.message}`);
    }
  }
  const shadowErrors = detectShadowSettingFiles(ctx.dir, adoptedSourceFiles, { strictAllGroups: true });
  errors.push(...shadowErrors);

  // Even if STATE-*.md has not yet been adopted into SQLite, validate disk STATE schema so batch runs cannot silently corrupt it
  const settingDirAbs = path.join(ctx.dir, '制作资料', '剧情与设定');
  if (fs.existsSync(settingDirAbs) && ![...adoptedSourceFiles.values()].some(sf => /^STATE-/iu.test(path.posix.basename(String(sf).replace(/\\/g, '/'))))) {
    for (const fname of fs.readdirSync(settingDirAbs).filter(f => /^STATE-.*\.md$/iu.test(f)).sort(naturalCompare)) {
      const stateCheck = validateStateLedgerSchema(fs.readFileSync(path.join(settingDirAbs, fname), 'utf8'));
      for (const se of stateCheck.errors) errors.push(`制作资料/剧情与设定/${fname}: ${se}`);
    }
  }
  if (errors.length === 0) {
    ssotPasses.push(`SSOT 主源核验通过：${adopted.length} 条采用版本与冻结快照一致（含 ${sourceDriftChecked} 份设定磁盘哈希一致）。`);
  }

  const syncPolicy = 读取项目同步规则(ctx.dir, { strict: true });

  // 1b. Independent handoff checklists, standalone Magi-2 clean prompts & project supplement current refs
  checkHandoffSheets(ctx, errors, warnings, ssotPasses, syncPolicy, options.audioDurationReader);
  checkSupplementCurrentRefs(ctx, errors);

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

  const effectiveEnableOiioii = options.OiiOii目录 ? true : syncPolicy.enableOiiOii !== false;
  const effectiveDurationReader = options.durationReader || options.audioDurationReader || probeAudioDurationSeconds;
  const syncReport = verifyAllSync({
    toonsDir,
    oiioiiDir: options.OiiOii目录 ? oiioiiDir : null,
    enableOiioii: options.OiiOii目录 ? true : syncPolicy.enableOiiOii,
    ...(episodeCanvasRegex ? { episodeCanvasRegex } : {}),
    offline: Boolean(options.offline),
    cliJs: options.cliJs,
    oiioii: options.oiioii,
    durationReader: effectiveDurationReader,
    clear4ViewPatterns: syncPolicy.clear4ViewPatterns || [],
    bannedHudBasenames: syncPolicy.bannedHudBasenames || [],
    bannedHudUriPatterns: syncPolicy.bannedHudUriPatterns || [],
    singleCardBasenames: syncPolicy.singleCardBasenames || [],
    uiMasterBasename: syncPolicy.uiMasterBasename || '',
    extraLeakedMetaPatterns: syncPolicy.extraLeakedMetaPatterns || [],
    class1ExemptTerms: syncPolicy.class1ExemptTerms || [],
    stageAssetRules: syncPolicy.stageAssetRules || [],
    flashbackShots: syncPolicy.flashbackShots || null,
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
      durationReader: effectiveDurationReader,
      extraLeakedMetaPatterns: syncPolicy.extraLeakedMetaPatterns || [],
      enableOiioii: effectiveEnableOiioii,
      ...(episodeCanvasRegex ? { episodeCanvasRegex } : {}),
    });
  } catch (err) {
    errors.push(`Toonflow 预检失败: ${err.message}`);
  }

  // 4. Adopted Episode / Shot Manifest -> Target Destination & Content Verification
  const adoptedManifests = loadAdoptedEpisodeManifests(ctx, { episodeFilter: options.集 || null });
  const adoptedShotCheck = verifyAdoptedShotsAgainstTargets({
    ctx,
    totalAdoptedCount: adopted.length,
    manifests: adoptedManifests,
    toonsDir,
    oiioiiDir,
    syncReport,
    syncPolicy: { ...syncPolicy, enableOiiOii: effectiveEnableOiioii },
  });

  const allErrors = [...errors, ...syncReport.错误, ...adoptedShotCheck.errors];
  const allWarnings = [...warnings, ...(syncReport.warnings || syncReport.警告 || [])];
  const allPasses = [
    ...ssotPasses,
    ...syncReport.通过项,
    ...(preflight ? [`Toonflow 预检通过：${preflight.results.length}/${preflight.totalNodes} 节点 ($0 / 0 网络)。`] : []),
    ...(adoptedShotCheck.ok
      ? [`采用镜头清单对账通过：核验版本 [${adoptedShotCheck.verifiedVersions.join(', ')}]，共 ${adoptedShotCheck.verifiedShots.length} 个镜头去向与内容哈希一致。`]
      : []),
  ];
  const ok = allErrors.length === 0;

  const result = {
    状态: ok ? 'checked' : 'blocked',
    允许手点: ok,
    项目编号: ctx.id,
    模式: syncReport.模式,
    主源规则: '项目数据库.sqlite + 冻结快照 为唯一主源；Toonflow 画布、OiiOii 远端、净稿清单均为单向编译产物，禁止反向写回',
    工作区目录: toonsDir,
    远端空间ID: syncReport.远端空间ID,
    当前积分: syncReport.当前积分,
    核验采用版本: adoptedShotCheck.verifiedVersions,
    已核镜头数: adoptedShotCheck.verifiedShots.length,
    已核镜头: adoptedShotCheck.verifiedShots,
    摘要: {
      采用资产数: adopted.length,
      采用分集数: adoptedManifests.adoptedEpCount,
      采用镜头数: adoptedShotCheck.verifiedShots.length,
      Toonflow活跃视频段数: syncReport.摘要.Toonflow活跃视频段数,
      OiiOii分段数: syncReport.摘要.OiiOii分段数,
      警告数: allWarnings.length,
      错误数: allErrors.length,
    },
    通过项: allPasses,
    警告: allWarnings,
    提示: syncReport.提示 || [],
    错误: allErrors,
    Toonflow明细: syncReport.Toonflow明细,
    OiiOii明细: syncReport.OiiOii明细,
  };
  Object.defineProperty(result, 'warnings', { value: allWarnings, enumerable: false });
  return result;
}
