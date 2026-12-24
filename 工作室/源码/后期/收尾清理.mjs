import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectOpenFilmDependencies, openFilmLocalRef, parseOpenFilmDocument } from './原生工程.mjs';
import { 文件摘要 } from '../存储.mjs';
import { assertOpenFilmWritable } from './环境与锁.mjs';

const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|wav|mp3|m4a|flac|ogg)$/iu;
const SUBTITLE_EXT_RE = /\.(?:ass|vtt)$/iu;
// .bin 是原生工程沿用的二进制资产。未识别格式和人工保留件不自动回收。
const disposable = name => !/^(?:manual[_-]|手工)/iu.test(path.basename(name))
  && (MEDIA_EXT_RE.test(name) || /\.(?:png|jpe?g|webp|gif|bin)$/iu.test(name));

export const DEFAULT_CLEANUP_SHA_CACHE_PATH = path.join(
  os.tmpdir(),
  'paper-theatre-studio-cleanup-sha256-cache-v1.json',
);

function sha256File(abs) {
  return 文件摘要(abs).sha256;
}

function normalizeCacheKey(abs) {
  const resolved = path.resolve(abs);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function createPersistentShaHasher(cachePath = DEFAULT_CLEANUP_SHA_CACHE_PATH, statsOut = null) {
  const effectivePath = cachePath ? path.resolve(cachePath) : null;
  let entries = {};
  let dirty = false;
  if (effectivePath && fs.existsSync(effectivePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(effectivePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        entries = parsed.entries;
      }
    } catch {
      entries = {};
    }
  }
  const mem = new Map();
  const hashOf = (abs, knownStat = null) => {
    const key = normalizeCacheKey(abs);
    const st = knownStat || fs.lstatSync(abs, { bigint: true });
    const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    const memHit = mem.get(key);
    if (memHit && memHit.stamp === stamp) {
      if (statsOut) statsOut.hits = (statsOut.hits || 0) + 1;
      return memHit.sha256;
    }
    const diskHit = entries[key];
    if (
      diskHit
      && diskHit.stamp === stamp
      && typeof diskHit.sha256 === 'string'
      && /^[a-f0-9]{64}$/u.test(diskHit.sha256)
    ) {
      mem.set(key, { stamp, sha256: diskHit.sha256 });
      if (statsOut) statsOut.hits = (statsOut.hits || 0) + 1;
      return diskHit.sha256;
    }
    const sha256 = sha256File(abs);
    const record = { stamp, size: Number(st.size), mtimeMs: Number(st.mtimeMs), sha256 };
    entries[key] = record;
    mem.set(key, { stamp, sha256 });
    dirty = true;
    if (statsOut) statsOut.misses = (statsOut.misses || 0) + 1;
    return sha256;
  };
  const flush = () => {
    if (!dirty || !effectivePath) return;
    try {
      fs.mkdirSync(path.dirname(effectivePath), { recursive: true });
      const tmp = `${effectivePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries }), 'utf8');
      fs.renameSync(tmp, effectivePath);
      dirty = false;
    } catch {
      // 缓存落盘失败不影响清理正确性
    }
  };
  return { hashOf, flush };
}

function assetReferenceText(raw) {
  // 工程可能跨平台转存。保留百分号字面量，按连续字节解码，避免无关的裸 % 影响其他引用。
  const decoded = raw.replace(/(?:%[0-9a-f]{2})+/giu, encoded =>
    Buffer.from(encoded.replaceAll('%', ''), 'hex').toString('utf8'));
  return (raw === decoded ? raw : raw + '\n' + decoded).toLowerCase();
}

function checkedStat(root, abs) {
  const rel = path.relative(root, abs);
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) {
    throw Error('清理目标越出指定根目录：' + abs);
  }
  // 从卷根向下查，不能先通过中间联接读取外部文件。lstat 也能识别悬空链接。
  let current = path.parse(abs).root;
  let state;
  for (const part of abs.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    state = fs.lstatSync(current, { throwIfNoEntry: false, bigint: true });
    if (!state) return null;
    if (state.isSymbolicLink()) throw Error('存在链接或目录映射，拒绝清理：' + current);
  }
  const expected = path.resolve(fs.realpathSync.native(root), rel);
  if (path.relative(expected, fs.realpathSync.native(abs)) !== '') {
    throw Error('目录映射与实际路径不符，拒绝清理：' + abs);
  }
  if (!state.isFile() && !state.isDirectory()) throw Error('无法核验清理目标：' + abs);
  return state;
}

function* children(root, dir) {
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name);
    const state = checkedStat(root, abs);
    if (!state) throw Error('清理期间路径发生变动：' + abs);
    yield { name, abs, state };
  }
}

function walkFiles(root, dir, dirs = []) {
  const out = [];
  for (const { abs, state } of children(root, dir)) {
    if (state.isDirectory()) {
      dirs.push(abs);
      out.push(...walkFiles(root, abs, dirs));
    } else out.push(abs);
  }
  return out;
}

function inspectNativeAssetReferences(root, remember) {
  const sources = [];
  const allCodeTexts = [];
  // 仅常量字符串可直接追溯。可执行脚本的基准 URL、拼接结果或事件触发路径不能静态证明。
  const literalOnly = code => !code.replace(/\bconst\s+[\w$]+\s*=\s*(?:"[^"\\\r\n]*"|'[^'\\\r\n]*')\s*;/gu, '').trim();
  // 原生解析会忽略无法安全解析的链接。先检查目录链，副时间线也作为独立入口。
  const entries = new Set(['film.html']);
  const index = dir => {
    remember(dir);
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (!ent.isFile()) {
        if (checkedStat(root, abs)?.isDirectory()) index(abs);
      } else if (/\.(?:html?|css|m?js|svg)$/iu.test(ent.name)) {
        const rel = path.relative(root, abs).replaceAll(path.sep, '/');
        if (!/^(?:\.openfilm|\.pipeline-cache)\//iu.test(rel)) {
          remember(abs);
          try {
            allCodeTexts.push(fs.readFileSync(abs, 'utf8'));
          } catch { /* ignore unreadable */ }
        }
        if (/\.html?$/iu.test(rel) || /^(?:pages|scenes|timelines)\//iu.test(rel)) entries.add(rel);
      }
    }
  };
  index(root);
  const readFile = (rel, { existsOnly = false } = {}) => {
    const abs = path.resolve(root, rel);
    if (!checkedStat(root, abs)?.isFile()) return null;
    if (existsOnly) return true;
    remember(abs);
    const text = fs.readFileSync(abs, 'utf8');
    sources.push(text);
    if (text.includes('\\') || text.includes('\uFFFD')) return null;
    if (/\.m?js$/iu.test(rel) && !literalOnly(text)) return null;
    if (/\.(?:html?|svg)$/iu.test(rel)) {
      if (!text.trim()) return null;
      // 原生解析会跳过非本地和无效 URL，此时无法证明素材未使用。
      for (const { attrs, tag, startEnd, innerEnd } of parseOpenFilmDocument(text).nodes) {
        if (tag === 'base' || Object.keys(attrs).some(name => /^on[a-z]+$/iu.test(name))) return null;
        if (tag === 'script' && ((attrs.src && !/\.m?js(?:[?#]|$)/iu.test(attrs.src))
          || !literalOnly(text.slice(startEnd, innerEnd)))) return null;
        for (const ref of [attrs.src, attrs.href, attrs.poster, attrs['data-src'], attrs['data-dependency']]) {
          if (!ref || ref.startsWith('#')) continue;
          const decoded = openFilmLocalRef(ref);
          if (!decoded || /^(?:[a-z]:|[/\\])/iu.test(decoded)) return null;
          const local = path.posix.join(path.posix.dirname(rel), decoded.replaceAll('\\', '/'));
          if (local === '..' || local.startsWith('../')) return null;
        }
      }
    }
    return text;
  };
  const rawCodeText = assetReferenceText(allCodeTexts.join('\n'));
  // 让主页面也经过原生动态引用检测。只有能继续引用其他资源的文件缺失时，依赖图才不完整。
  const html = [...entries].map(rel => `<iframe src="${rel.split('/').map(encodeURIComponent).join('/')}"></iframe>`).join('\n');
  const deps = collectOpenFilmDependencies(root, html, { readFile, conservative: true });
  if (deps.opaque || [...deps.missing].some(rel => /\.(?:html?|css|m?js|svg)$/iu.test(rel))) {
    return { live: null, rawCodeText };
  }
  return {
    live: {
      files: new Set([...deps.files, ...deps.missing].map(rel => rel.toLowerCase())),
      text: assetReferenceText(sources.join('\n')),
    },
    rawCodeText,
  };
}

function collectEpisodeCleanupCandidates({
  episodeProjDir,
  dryRun,
  allowOpaqueCacheCleanup = false,
  targets,
  refs,
  assertCandidate,
  schedule,
}) {
  const epReport = {
    freedBytes: 0,
    unreferencedAssets: [],
    pipelineCacheMedia: [],
    openfilmCacheDirs: [],
    episodeCleanupSkipped: undefined,
    warnings: [],
  };
  const remember = abs => {
    if (!dryRun && !refs.has(abs)) refs.set(abs, { root: episodeProjDir, state: checkedStat(episodeProjDir, abs) });
  };
  if (!episodeProjDir || !checkedStat(episodeProjDir, episodeProjDir)) return epReport;

  remember(episodeProjDir);
  const rootReviewAbs = path.join(episodeProjDir, 'final_review.json');
  const exportsReviewAbs = path.join(episodeProjDir, 'exports', 'final_review.json');
  const hasRootFinalReview = Boolean(checkedStat(episodeProjDir, rootReviewAbs)?.isFile());
  const hasExportsFinalReview = Boolean(checkedStat(episodeProjDir, exportsReviewAbs)?.isFile());
  if (!hasRootFinalReview && hasExportsFinalReview) {
    epReport.warnings.push(
      '检测到 exports/final_review.json 但工程根目录缺少 final_review.json：工程根 final_review.json 为唯一工作真源，exports/final_review.json 仅作签发包归档副本。',
    );
  }

  // 工程根 final_review.json 为唯一工作输入真源；exports/final_review.json 与 exports/technical.json 仅作为发布包归档副本纳入防误删引用保护。
  const refSources = [
    'film.html', 'timeline.json', 'final_review.json', '.pipeline-cache/compiled_plan.json',
    'exports/render_provenance.json', 'exports/preview/render_provenance.json',
    'exports/final_review.json', 'exports/technical.json',
  ].map(rel => path.join(episodeProjDir, rel)).filter(f => {
    remember(f);
    return checkedStat(episodeProjDir, f);
  });
  for (const name of ['timelines', 'render_reviews']) {
    const dir = path.join(episodeProjDir, name);
    if (checkedStat(episodeProjDir, dir)?.isDirectory()) {
      remember(dir);
      const subdirs = [];
      refSources.push(...walkFiles(episodeProjDir, dir, subdirs).filter(f => /\.(?:json|md)$/iu.test(f)));
      subdirs.forEach(remember);
    }
  }
  let valid = true;
  const refBlob = assetReferenceText(refSources.map(f => {
    remember(f);
    const raw = fs.readFileSync(f, 'utf8');
    if (!/\.json$/iu.test(f)) return raw;
    if (raw.includes('\uFFFD')) valid = false;
    try {
      return raw + '\n' + JSON.stringify(JSON.parse(raw.replace(/^\uFEFF/u, '')));
    } catch {
      valid = false;
      return raw;
    }
  }).join('\n'));

  const assetsDir = path.join(episodeProjDir, 'assets');
  const { live, rawCodeText } = valid && refBlob.length > 0
    ? inspectNativeAssetReferences(episodeProjDir, remember)
    : { live: null, rawCodeText: '' };
  if (!live) epReport.episodeCleanupSkipped = 'unresolved_references';

  // 受管线元数据锚定的 OpenFilm 工程在动态脚本页触发 opaque=true (!live) 时：
  // 严禁触碰 assets/ 与 pages/ 任何文件，但允许安全清理未被显式引用的 .openfilm/{cache,chat,logs} 与 .pipeline-cache 临时媒体。
  const hasManagedPipelineAnchor = Boolean(allowOpaqueCacheCleanup) || [
    'timeline.json',
    '.pipeline-cache/compiled_plan.json',
    'exports/render_provenance.json',
    'exports/preview/render_provenance.json',
  ].some(rel => Boolean(checkedStat(episodeProjDir, path.join(episodeProjDir, rel))?.isFile()));
  const canCleanCaches = Boolean(live) || (valid && refBlob.length > 0 && hasManagedPipelineAnchor);

  const inUse = abs => {
    const rel = path.relative(episodeProjDir, abs).replaceAll(path.sep, '/').toLowerCase();
    const name = path.basename(rel);
    return !live || live.files.has(rel) || refBlob.includes(name) || live.text.includes(name);
  };
  const cacheInUse = abs => {
    if (live) return inUse(abs);
    const rel = path.relative(episodeProjDir, abs).replaceAll(path.sep, '/').toLowerCase();
    const name = path.basename(rel);
    return refBlob.includes(name) || refBlob.includes(rel) || rawCodeText.includes(name) || rawCodeText.includes(rel);
  };

  if (checkedStat(episodeProjDir, assetsDir) && live) {
    for (const { name, abs, state } of children(episodeProjDir, assetsDir)) {
      if (!state.isFile()) continue;
      const rel = 'assets/' + name;
      if (!inUse(abs)) {
        if (!disposable(name)) {
          assertCandidate(abs);
          continue;
        }
        epReport.unreferencedAssets.push({ file: rel, bytes: Number(state.size) });
        epReport.freedBytes += Number(state.size);
        schedule(episodeProjDir, abs);
      }
    }
  }

  const pipeCache = path.join(episodeProjDir, '.pipeline-cache');
  if (checkedStat(episodeProjDir, pipeCache) && canCleanCaches) {
    const dirs = [];
    for (const abs of walkFiles(episodeProjDir, pipeCache, dirs)) {
      if (!disposable(abs) || cacheInUse(abs)) continue;
      const bytes = fs.statSync(abs).size;
      epReport.pipelineCacheMedia.push({ file: path.relative(episodeProjDir, abs).replace(/\\/g, '/'), bytes });
      epReport.freedBytes += bytes;
      schedule(episodeProjDir, abs);
    }
    for (const dir of dirs) schedule(episodeProjDir, dir);
  }

  for (const sub of ['.openfilm/cache', '.openfilm/chat', '.openfilm/logs']) {
    const abs = path.join(episodeProjDir, sub);
    if (!checkedStat(episodeProjDir, abs) || !canCleanCaches) continue;
    const dirs = [abs];
    const files = walkFiles(episodeProjDir, abs, dirs);
    if (files.some(cacheInUse)) continue;
    let bytes = 0;
    for (const file of files) {
      bytes += fs.statSync(file).size;
      schedule(episodeProjDir, file);
    }
    for (const dir of dirs) schedule(episodeProjDir, dir);
    epReport.openfilmCacheDirs.push({ dir: sub, bytes });
    epReport.freedBytes += bytes;
  }

  return epReport;
}

function collectTransferDuplicateCandidates({ projDir, hasher, archiveProofs, schedule }) {
  const result = {
    freedBytes: 0,
    verifiedDuplicateTransferDirs: [],
    protectedUnverifiedTransferDirs: [],
  };
  if (!projDir || !checkedStat(projDir, projDir)) return result;

  const rawRoot = path.join(projDir, '生产过程', '回片素材');
  const archivedRoot = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片');
  const raw = checkedStat(projDir, rawRoot);
  const archived = checkedStat(projDir, archivedRoot);
  if (!raw || !archived) return result;

  const normKey = s => (process.platform === 'win32' ? s.toLowerCase() : s);
  const archivedByBase = new Map();
  for (const f of walkFiles(projDir, archivedRoot)) {
    if (!MEDIA_EXT_RE.test(f)) continue;
    const k = normKey(path.basename(f));
    if (!archivedByBase.has(k)) archivedByBase.set(k, []);
    archivedByBase.get(k).push(f);
  }

  for (const { abs: subDir, state } of children(projDir, rawRoot)) {
    if (!state.isDirectory()) continue;
    const all = walkFiles(projDir, subDir);
    const files = all.filter(f => MEDIA_EXT_RE.test(f));
    if (files.length === 0) continue;
    const missingOrMismatch = all.filter(f => !MEDIA_EXT_RE.test(f)).map(f => path.relative(subDir, f));
    for (const f of files) {
      const candidates = archivedByBase.get(normKey(path.basename(f))) || [];
      const fStat = checkedStat(projDir, f);
      const srcHash = hasher.hashOf(f, fStat);
      const matched = candidates.find(c => hasher.hashOf(c, checkedStat(projDir, c)) === srcHash);
      if (!matched) missingOrMismatch.push(path.basename(f));
      else archiveProofs.set(f, { file: matched, hash: srcHash });
    }
    const relDir = path.relative(projDir, subDir).replace(/\\/g, '/');
    if (missingOrMismatch.length === 0) {
      const bytes = files.reduce((s, f) => s + fs.statSync(f).size, 0);
      result.verifiedDuplicateTransferDirs.push({ dir: relDir, files: files.length, bytes });
      result.freedBytes += bytes;
      schedule(projDir, subDir);
      for (const file of files) {
        for (let dir = path.dirname(file); dir !== subDir; dir = path.dirname(dir)) schedule(projDir, dir);
        schedule(projDir, file);
      }
    } else {
      result.protectedUnverifiedTransferDirs.push({ dir: relDir, missingOrMismatch });
    }
  }
  return result;
}

function finalizeAndExecuteCleanupPlan({
  digestHeader,
  projDir,
  targets,
  archiveProofs,
  refs,
  hasher,
  dryRun,
  planSha256,
}) {
  // 整批核验完毕再执行，逐项复查；只删已核验文件和已空目录，不递归删除新出现的文件。
  const verify = ({ root, abs, state }) => {
    const cur = checkedStat(root, abs);
    if (!cur || cur.dev !== state.dev || cur.ino !== state.ino || cur.isFile() !== state.isFile()
        || (state.isFile() && (cur.size !== state.size || cur.mtimeNs !== state.mtimeNs || cur.ctimeNs !== state.ctimeNs))) {
      throw Error('清理目标已变动，拒绝清理：' + abs);
    }
  };
  const batch = [...targets.values()].sort((a, b) => b.abs.length - a.abs.length || (a.abs < b.abs ? -1 : a.abs > b.abs ? 1 : 0));
  const digest = crypto.createHash('sha256').update(JSON.stringify(digestHeader));
  const identities = new Set(batch.map(({ state }) => state.dev + ':' + state.ino));
  for (const target of batch) {
    verify(target);
    const { abs, state } = target;
    const proof = archiveProofs.get(abs);
    if (proof) {
      const archived = checkedStat(projDir, proof.file);
      if (!archived?.isFile() || identities.has(archived.dev + ':' + archived.ino)) {
        throw Error('归档凭据缺失或与待清理文件重合，保留整批：' + abs);
      }
    }
    const hash = state.isFile()
      ? (proof?.hash ?? (dryRun ? hasher.hashOf(abs, state) : sha256File(abs)))
      : null;
    digest.update(JSON.stringify([abs, String(state.dev), String(state.ino), hash, proof?.file]));
  }
  const computedPlanSha256 = digest.digest('hex');
  hasher.flush();

  if (!dryRun) {
    if (planSha256 !== computedPlanSha256) {
      throw Error('清理清单未演练或已变化。请先用同一组目录运行 --演练，复核后传 --执行 --演练摘要 <planSha256>。');
    }
    for (const target of batch) verify(target);
    for (const [abs, { root, state: before }] of refs) {
      const now = checkedStat(root, abs);
      if (!before && !now) continue;
      if (!before || !now || now.dev !== before.dev || now.ino !== before.ino
        || now.ctimeNs !== before.ctimeNs || now.mtimeNs !== before.mtimeNs || now.size !== before.size) {
        throw Error('工程引用在清理期间变动，请重新演练：' + abs);
      }
    }
    for (const target of batch) {
      verify(target);
      const proof = archiveProofs.get(target.abs);
      if (proof && (!checkedStat(projDir, proof.file)?.isFile() || sha256File(proof.file) !== proof.hash
        || sha256File(target.abs) !== proof.hash)) {
        throw Error('归档回片已变动，拒绝清理中转原片：' + target.abs);
      }
      if (target.state.isFile()) fs.unlinkSync(target.abs);
      else if (fs.readdirSync(target.abs).length === 0) fs.rmdirSync(target.abs);
    }
  }
  return computedPlanSha256;
}

/**
 * C8 安全收尾清理器（单工程 + 项目回片中转）：
 * 1) 按 film.html / timeline.json / .pipeline-cache/compiled_plan.json / render_provenance.json 并集清零引用 assets/；
 * 2) 清理 .pipeline-cache/ 内非 .json/.md 体积缓存（保留 compiled_plan.json、usable_bands.json 等元数据）；
 *    当含动态脚本页触发 opaque=true (!live) 时严禁触碰 assets/ 与 pages/，受管线锚定的工程仍可清理未引用缓存；
 * 3) 清理 .openfilm/{cache,chat,logs}；
 * 4) 仅在逐文件 SHA-256 与 Toonflow工作区/02_回片/ 100% 一致时，才清理 生产过程/回片素材/* 重复中转目录。
 */
export function cleanEpisodeProjectResidue({
  projDir,
  episodeProjDir = null,
  dryRun = true,
  planSha256,
  shaCachePath = DEFAULT_CLEANUP_SHA_CACHE_PATH,
  shaCacheStats = null,
  allowOpaqueCacheCleanup = false,
}) {
  if (typeof dryRun !== 'boolean') throw new TypeError('dryRun 必须为布尔值');
  const report = {
    dryRun,
    freedBytes: 0,
    unreferencedAssets: [],
    pipelineCacheMedia: [],
    openfilmCacheDirs: [],
    verifiedDuplicateTransferDirs: [],
    protectedUnverifiedTransferDirs: [],
  };

  const targets = new Map(), archiveProofs = new Map(), refs = new Map();
  const assertCandidate = abs => {
    if (abs.split(path.sep).includes('02_回片')) throw Error('02_回片 为归档只读区，拒绝清理：' + abs);
    assertOpenFilmWritable(abs);
  };
  const schedule = (root, abs) => {
    const state = checkedStat(root, abs);
    if (!state) throw Error('清理期间路径发生变动：' + abs);
    assertCandidate(abs);
    targets.set(abs, { root, abs, state });
  };
  projDir = projDir && path.resolve(projDir);
  episodeProjDir = episodeProjDir && path.resolve(episodeProjDir);

  if (projDir) assertCandidate(projDir);
  if (episodeProjDir) assertCandidate(episodeProjDir);

  const hasher = createPersistentShaHasher(shaCachePath, shaCacheStats);

  if (episodeProjDir) {
    const ep = collectEpisodeCleanupCandidates({
      episodeProjDir,
      dryRun,
      allowOpaqueCacheCleanup,
      targets,
      refs,
      assertCandidate,
      schedule,
    });
    report.freedBytes += ep.freedBytes;
    report.unreferencedAssets = ep.unreferencedAssets;
    report.pipelineCacheMedia = ep.pipelineCacheMedia;
    report.openfilmCacheDirs = ep.openfilmCacheDirs;
    if (ep.episodeCleanupSkipped) report.episodeCleanupSkipped = ep.episodeCleanupSkipped;
    if (ep.warnings.length > 0) report.warnings = ep.warnings;
  }

  const transfer = collectTransferDuplicateCandidates({ projDir, hasher, archiveProofs, schedule });
  report.freedBytes += transfer.freedBytes;
  report.verifiedDuplicateTransferDirs = transfer.verifiedDuplicateTransferDirs;
  report.protectedUnverifiedTransferDirs = transfer.protectedUnverifiedTransferDirs;

  report.planSha256 = finalizeAndExecuteCleanupPlan({
    digestHeader: [projDir, episodeProjDir],
    projDir,
    targets,
    archiveProofs,
    refs,
    hasher,
    dryRun,
    planSha256,
  });

  return report;
}

function discoverOpenFilmEpisodeDirs(projDir) {
  const candidates = [
    path.join(projDir, '交付', 'OpenFilm工程'),
    path.join(projDir, 'OpenFilm工程'),
  ];
  const found = [];
  const seen = new Set();
  for (const root of candidates) {
    if (!checkedStat(projDir, root)?.isDirectory()) continue;
    const entries = [...children(projDir, root)].sort((a, b) => a.name.localeCompare(b.name));
    for (const { abs, state } of entries) {
      if (!state.isDirectory()) continue;
      const key = normalizeCacheKey(abs);
      if (seen.has(key)) continue;
      const hasFilm = Boolean(checkedStat(abs, path.join(abs, 'film.html'))?.isFile());
      const hasTimeline = Boolean(checkedStat(abs, path.join(abs, 'timeline.json'))?.isFile());
      if (hasFilm || hasTimeline) {
        seen.add(key);
        found.push(abs);
      }
    }
  }
  return found;
}

/**
 * 批量收尾清理模式（--全部工程）：
 * 单次扫描项目回片中转区并遍历项目下全部可写 OpenFilm 工程，复用持久化 SHA-256 缓存，保持两阶段演练摘要复核。
 * 对只读定稿/归档工程安全跳过并列入 skippedReadOnlyProjects，不中断整批任务。
 */
export function cleanAllEpisodeProjects({
  projDir,
  dryRun = true,
  planSha256,
  shaCachePath = DEFAULT_CLEANUP_SHA_CACHE_PATH,
  shaCacheStats = null,
  allowOpaqueCacheCleanup = false,
}) {
  if (typeof dryRun !== 'boolean') throw new TypeError('dryRun 必须为布尔值');
  if (!projDir) throw new Error('--全部工程 需要同时指定 --项目目录');
  projDir = path.resolve(projDir);

  const targets = new Map(), archiveProofs = new Map(), refs = new Map();
  const assertCandidate = abs => {
    if (abs.split(path.sep).includes('02_回片')) throw Error('02_回片 为归档只读区，拒绝清理：' + abs);
    assertOpenFilmWritable(abs);
  };
  assertCandidate(projDir);

  const schedule = (root, abs) => {
    const state = checkedStat(root, abs);
    if (!state) throw Error('清理期间路径发生变动：' + abs);
    assertCandidate(abs);
    targets.set(abs, { root, abs, state });
  };

  const hasher = createPersistentShaHasher(shaCachePath, shaCacheStats);
  const episodeDirs = discoverOpenFilmEpisodeDirs(projDir);
  const writableDirs = [];
  const skippedReadOnlyProjects = [];
  const projectReports = [];
  let freedBytes = 0;

  for (const epDir of episodeDirs) {
    const relDir = path.relative(projDir, epDir).replace(/\\/g, '/');
    try {
      assertCandidate(epDir);
    } catch (error) {
      skippedReadOnlyProjects.push({ dir: relDir, reason: error.message });
      continue;
    }
    writableDirs.push(epDir);
    const ep = collectEpisodeCleanupCandidates({
      episodeProjDir: epDir,
      dryRun,
      allowOpaqueCacheCleanup,
      targets,
      refs,
      assertCandidate,
      schedule,
    });
    freedBytes += ep.freedBytes;
    projectReports.push({
      dir: relDir,
      freedBytes: ep.freedBytes,
      unreferencedAssets: ep.unreferencedAssets,
      pipelineCacheMedia: ep.pipelineCacheMedia,
      openfilmCacheDirs: ep.openfilmCacheDirs,
      ...(ep.episodeCleanupSkipped ? { episodeCleanupSkipped: ep.episodeCleanupSkipped } : {}),
      ...(ep.warnings.length ? { warnings: ep.warnings } : {}),
    });
  }

  const transfer = collectTransferDuplicateCandidates({ projDir, hasher, archiveProofs, schedule });
  freedBytes += transfer.freedBytes;

  const computedPlanSha256 = finalizeAndExecuteCleanupPlan({
    digestHeader: ['ALL_EPISODES', projDir, writableDirs],
    projDir,
    targets,
    archiveProofs,
    refs,
    hasher,
    dryRun,
    planSha256,
  });

  return {
    dryRun,
    batchMode: true,
    freedBytes,
    projectReports,
    skippedReadOnlyProjects,
    verifiedDuplicateTransferDirs: transfer.verifiedDuplicateTransferDirs,
    protectedUnverifiedTransferDirs: transfer.protectedUnverifiedTransferDirs,
    planSha256: computedPlanSha256,
  };
}

/**
 * 纯只读盘点多轮残留（--盘点多轮残留，E10）：
 * 只读扫描 exports/preview/、多版旧字幕（.ass/.vtt）、历史 render_reviews/ 批次体积及与 交付/定稿成片/ 的 SHA-256 命中关系。
 * 严禁删除或修改任何文件。
 */
export function inventoryMultiRoundResidue({
  projDir = null,
  episodeProjDir = null,
  allEpisodes = false,
  shaCachePath = DEFAULT_CLEANUP_SHA_CACHE_PATH,
  shaCacheStats = null,
}) {
  if (!projDir && !episodeProjDir) {
    throw new Error('盘点多轮残留需要指定 --项目目录 或 --工程目录');
  }
  projDir = projDir ? path.resolve(projDir) : null;
  episodeProjDir = episodeProjDir ? path.resolve(episodeProjDir) : null;
  if (allEpisodes && episodeProjDir) {
    throw new Error('--全部工程 与 --工程目录 互斥');
  }

  const hasher = createPersistentShaHasher(shaCachePath, shaCacheStats);
  const deliveredBySha = new Map();
  if (projDir && checkedStat(projDir, projDir)?.isDirectory()) {
    const finalMasterDir = path.join(projDir, '交付', '定稿成片');
    if (checkedStat(projDir, finalMasterDir)?.isDirectory()) {
      for (const abs of walkFiles(projDir, finalMasterDir)) {
        const st = checkedStat(projDir, abs);
        if (!st?.isFile()) continue;
        const sha = hasher.hashOf(abs, st);
        const rel = path.relative(projDir, abs).replace(/\\/g, '/');
        if (!deliveredBySha.has(sha)) deliveredBySha.set(sha, []);
        deliveredBySha.get(sha).push(rel);
      }
    }
  }

  const targetEpisodeDirs = episodeProjDir
    ? [episodeProjDir]
    : (projDir ? discoverOpenFilmEpisodeDirs(projDir) : []);

  let totalPreviewBytes = 0;
  let totalHistoricalSubtitleBytes = 0;
  let totalHistoricalReviewBatchBytes = 0;
  const projects = [];

  for (const epDir of targetEpisodeDirs) {
    if (!checkedStat(epDir, epDir)?.isDirectory()) continue;
    const relProj = projDir ? path.relative(projDir, epDir).replace(/\\/g, '/') : path.basename(epDir);
    const provPath = path.join(epDir, 'exports', 'render_provenance.json');
    let prov = null;
    if (checkedStat(epDir, provPath)?.isFile()) {
      try {
        prov = JSON.parse(fs.readFileSync(provPath, 'utf8').replace(/^\uFEFF/u, ''));
      } catch {
        prov = null;
      }
    }
    const activeBatchKey = typeof prov?.batchKey === 'string' ? prov.batchKey : null;
    const activeSubRels = new Set(
      Object.values(prov?.outputs?.subtitles || {})
        .map(item => (typeof item?.file === 'string' ? item.file.replace(/\\/g, '/').toLowerCase() : ''))
        .filter(Boolean),
    );
    const activeMasterShas = new Set(
      ['cleanMaster', 'subMaster']
        .map(role => prov?.outputs?.[role]?.sha256)
        .filter(s => typeof s === 'string' && /^[a-f0-9]{64}$/u.test(s)),
    );

    const previewDir = path.join(epDir, 'exports', 'preview');
    const previewFiles = [];
    let previewBytes = 0;
    if (checkedStat(epDir, previewDir)?.isDirectory()) {
      for (const abs of walkFiles(epDir, previewDir)) {
        const st = checkedStat(epDir, abs);
        if (!st?.isFile()) continue;
        const bytes = Number(st.size);
        previewBytes += bytes;
        const sha256 = hasher.hashOf(abs, st);
        const matchedFinalDeliverables = deliveredBySha.get(sha256) || [];
        const rel = path.relative(epDir, abs).replace(/\\/g, '/');
        const isVideo = /\.(?:mp4|mov|mkv|webm)$/iu.test(abs);
        previewFiles.push({
          file: rel,
          bytes,
          sha256,
          matchedFinalDeliverables,
          matchesActiveExportMaster: activeMasterShas.has(sha256),
          unarchivedMasterRisk: isVideo && matchedFinalDeliverables.length === 0 && !activeMasterShas.has(sha256),
        });
      }
    }
    totalPreviewBytes += previewBytes;

    const exportsDir = path.join(epDir, 'exports');
    const activeSubtitles = [];
    const historicalSubtitles = [];
    let historicalSubtitleBytes = 0;
    if (checkedStat(epDir, exportsDir)?.isDirectory()) {
      for (const { abs, state } of children(epDir, exportsDir)) {
        if (!state.isFile() || !SUBTITLE_EXT_RE.test(abs)) continue;
        const rel = path.relative(epDir, abs).replace(/\\/g, '/');
        const bytes = Number(state.size);
        const sha256 = hasher.hashOf(abs, state);
        const matchedFinalDeliverables = deliveredBySha.get(sha256) || [];
        const isActive = activeSubRels.has(rel.toLowerCase()) || matchedFinalDeliverables.length > 0;
        const item = { file: rel, bytes, sha256, matchedFinalDeliverables };
        if (isActive) activeSubtitles.push(item);
        else {
          historicalSubtitles.push(item);
          historicalSubtitleBytes += bytes;
        }
      }
    }
    totalHistoricalSubtitleBytes += historicalSubtitleBytes;

    const reviewsRoot = path.join(epDir, 'render_reviews');
    const renderReviewBatches = [];
    let historicalReviewBatchBytes = 0;
    if (checkedStat(epDir, reviewsRoot)?.isDirectory()) {
      for (const { name, abs, state } of children(epDir, reviewsRoot)) {
        if (!state.isDirectory()) continue;
        const files = walkFiles(epDir, abs);
        const bytes = files.reduce((sum, f) => sum + Number(checkedStat(epDir, f)?.size || 0n), 0);
        const isActiveBatch = Boolean(activeBatchKey && name === activeBatchKey);
        if (!isActiveBatch) historicalReviewBatchBytes += bytes;
        renderReviewBatches.push({
          batchKey: name,
          isActiveBatch,
          fileCount: files.length,
          bytes,
        });
      }
    }
    totalHistoricalReviewBatchBytes += historicalReviewBatchBytes;

    const hasRootFinalReview = Boolean(checkedStat(epDir, path.join(epDir, 'final_review.json'))?.isFile());
    const hasExportsFinalReview = Boolean(checkedStat(epDir, path.join(epDir, 'exports', 'final_review.json'))?.isFile());

    projects.push({
      dir: relProj,
      activeBatchKey,
      misplacedFinalReview: !hasRootFinalReview && hasExportsFinalReview,
      previewBytes,
      previewFiles,
      activeSubtitles,
      historicalSubtitleBytes,
      historicalSubtitles,
      historicalReviewBatchBytes,
      renderReviewBatches,
    });
  }

  hasher.flush();
  return {
    readOnly: true,
    deliveredFinalFileCount: [...deliveredBySha.values()].reduce((s, list) => s + list.length, 0),
    projectCount: projects.length,
    totalPreviewBytes,
    totalHistoricalSubtitleBytes,
    totalHistoricalReviewBatchBytes,
    projects,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    const options = new Map();
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (options.has(flag)) throw Error('不得重复指定 ' + flag);
      if (['--执行', '--演练', '--全部工程', '--盘点多轮残留'].includes(flag)) options.set(flag, true);
      else if (['--工程目录', '--项目目录', '--演练摘要', '--哈希缓存'].includes(flag)) {
        const value = args[++i];
        if (!value?.trim() || value.startsWith('--')) throw Error(flag + ' 需要唯一参数');
        options.set(flag, value);
      } else throw Error('清理命令含未知选项或多余参数');
    }
    const projDir = options.get('--项目目录');
    const episodeProjDir = options.get('--工程目录');
    const allEpisodes = options.has('--全部工程');
    const inventoryOnly = options.has('--盘点多轮残留');
    const shaCachePath = options.get('--哈希缓存') || DEFAULT_CLEANUP_SHA_CACHE_PATH;
    const dryRun = !options.has('--执行');
    const planSha256 = options.get('--演练摘要');

    if (allEpisodes && episodeProjDir) throw Error('--全部工程 与 --工程目录 互斥');
    if (inventoryOnly) {
      if (!dryRun || options.has('--演练') || planSha256) {
        throw Error('--盘点多轮残留 为纯只读模式，不得与 --执行、--演练 或 --演练摘要 同时使用');
      }
      const result = inventoryMultiRoundResidue({ projDir, episodeProjDir, allEpisodes, shaCachePath });
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (!dryRun && options.has('--演练')) throw Error('--执行 与 --演练 互斥');
      if (dryRun && planSha256) throw Error('--演练摘要 只能用于 --执行');
      if ((!projDir && !episodeProjDir) || (allEpisodes && !projDir) || (!dryRun && !/^[a-f0-9]{64}$/u.test(planSha256))) {
        throw Error('用法: node 工作室/源码/后期/收尾清理.mjs --项目目录 项目/IP004 [--工程目录 交付/OpenFilm工程/... | --全部工程] [--演练 | --执行 --演练摘要 <planSha256> | --盘点多轮残留]');
      }
      const result = allEpisodes
        ? cleanAllEpisodeProjects({ projDir, dryRun, planSha256, shaCachePath })
        : cleanEpisodeProjectResidue({ projDir, episodeProjDir, dryRun, planSha256, shaCachePath });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
