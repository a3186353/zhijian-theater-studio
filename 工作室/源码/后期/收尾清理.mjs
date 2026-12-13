import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectOpenFilmDependencies, openFilmLocalRef, parseOpenFilmDocument } from './原生工程.mjs';
import { 文件摘要 } from '../存储.mjs';
import { assertOpenFilmWritable } from './环境与锁.mjs';

const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|wav|mp3|m4a|flac|ogg)$/iu;
// .bin 是原生工程沿用的二进制资产。未识别格式和人工保留件不自动回收。
const disposable = name => !/^(?:manual[_-]|手工)/iu.test(path.basename(name))
  && (MEDIA_EXT_RE.test(name) || /\.(?:png|jpe?g|webp|gif|bin)$/iu.test(name));

function sha256File(abs) {
  return 文件摘要(abs).sha256;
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

function nativeAssetReferences(root, remember) {
  const sources = [];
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
  // 让主页面也经过原生动态引用检测。只有能继续引用其他资源的文件缺失时，依赖图才不完整。
  const html = [...entries].map(rel => `<iframe src="${rel.split('/').map(encodeURIComponent).join('/')}"></iframe>`).join('\n');
  const deps = collectOpenFilmDependencies(root, html, { readFile, conservative: true });
  if (deps.opaque || [...deps.missing].some(rel => /\.(?:html?|css|m?js|svg)$/iu.test(rel))) return null;
  return {
    files: new Set([...deps.files, ...deps.missing].map(rel => rel.toLowerCase())),
    text: assetReferenceText(sources.join('\n')),
  };
}

/**
 * C8 安全收尾清理器：
 * 1) 按 film.html / timeline.json / .pipeline-cache/compiled_plan.json / render_provenance.json 并集清零引用 assets/；
 * 2) 清理 .pipeline-cache/ 内非 .json/.md 体积缓存（保留 compiled_plan.json、usable_bands.json 等元数据）；
 * 3) 清理 .openfilm/{cache,chat}；
 * 4) 仅在逐文件 SHA-256 与 Toonflow工作区/02_回片/ 100% 一致时，才清理 生产过程/回片素材/* 重复中转目录。
 */
export function cleanEpisodeProjectResidue({ projDir, episodeProjDir = null, dryRun = true, planSha256 }) {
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
  const remember = abs => {
    if (!dryRun && !refs.has(abs)) refs.set(abs, checkedStat(episodeProjDir, abs));
  };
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

  if (episodeProjDir && checkedStat(episodeProjDir, episodeProjDir)) {
    remember(episodeProjDir);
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
    const live = valid && refBlob.length > 0 ? nativeAssetReferences(episodeProjDir, remember) : null;
    if (!live) report.episodeCleanupSkipped = 'unresolved_references';
    const inUse = abs => {
      const rel = path.relative(episodeProjDir, abs).replaceAll(path.sep, '/').toLowerCase();
      const name = path.basename(rel);
      return !live || live.files.has(rel) || refBlob.includes(name) || live.text.includes(name);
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
          report.unreferencedAssets.push({ file: rel, bytes: Number(state.size) });
          report.freedBytes += Number(state.size);
          schedule(episodeProjDir, abs);
        }
      }
    }

    const pipeCache = path.join(episodeProjDir, '.pipeline-cache');
    if (checkedStat(episodeProjDir, pipeCache) && live) {
      const dirs = [];
      for (const abs of walkFiles(episodeProjDir, pipeCache, dirs)) {
        if (!disposable(abs) || inUse(abs)) continue;
        const bytes = fs.statSync(abs).size;
        report.pipelineCacheMedia.push({ file: path.relative(episodeProjDir, abs).replace(/\\/g, '/'), bytes });
        report.freedBytes += bytes;
        schedule(episodeProjDir, abs);
      }
      for (const dir of dirs) schedule(episodeProjDir, dir);
    }

    for (const sub of ['.openfilm/cache', '.openfilm/chat', '.openfilm/logs']) {
      const abs = path.join(episodeProjDir, sub);
      if (!checkedStat(episodeProjDir, abs) || !live) continue;
      const dirs = [abs];
      const files = walkFiles(episodeProjDir, abs, dirs);
      if (files.some(inUse)) continue;
      let bytes = 0;
      for (const file of files) {
        bytes += fs.statSync(file).size;
        schedule(episodeProjDir, file);
      }
      for (const dir of dirs) schedule(episodeProjDir, dir);
      report.openfilmCacheDirs.push({ dir: sub, bytes });
      report.freedBytes += bytes;
    }
  }

  if (projDir && checkedStat(projDir, projDir)) {
    const rawRoot = path.join(projDir, '生产过程', '回片素材');
    const archivedRoot = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片');
    const raw = checkedStat(projDir, rawRoot);
    const archived = checkedStat(projDir, archivedRoot);
    if (raw && archived) {
      const normKey = s => (process.platform === 'win32' ? s.toLowerCase() : s);
      const archivedByBase = new Map();
      for (const f of walkFiles(projDir, archivedRoot)) {
        if (!MEDIA_EXT_RE.test(f)) continue;
        const k = normKey(path.basename(f));
        if (!archivedByBase.has(k)) archivedByBase.set(k, []);
        archivedByBase.get(k).push(f);
      }
      const shaCache = new Map();
      const getSha = f => {
        if (!shaCache.has(f)) shaCache.set(f, sha256File(f));
        return shaCache.get(f);
      };

      for (const { abs: subDir, state } of children(projDir, rawRoot)) {
        if (!state.isDirectory()) continue;
        const all = walkFiles(projDir, subDir);
        const files = all.filter(f => MEDIA_EXT_RE.test(f));
        if (files.length === 0) continue;
        const missingOrMismatch = all.filter(f => !MEDIA_EXT_RE.test(f)).map(f => path.relative(subDir, f));
        for (const f of files) {
          const candidates = archivedByBase.get(normKey(path.basename(f))) || [];
          const srcHash = getSha(f);
          const matched = candidates.find(c => getSha(c) === srcHash);
          if (!matched) missingOrMismatch.push(path.basename(f));
          else archiveProofs.set(f, { file: matched, hash: srcHash });
        }
        const relDir = path.relative(projDir, subDir).replace(/\\/g, '/');
        if (missingOrMismatch.length === 0) {
          const bytes = files.reduce((s, f) => s + fs.statSync(f).size, 0);
          report.verifiedDuplicateTransferDirs.push({ dir: relDir, files: files.length, bytes });
          report.freedBytes += bytes;
          schedule(projDir, subDir);
          for (const file of files) {
            for (let dir = path.dirname(file); dir !== subDir; dir = path.dirname(dir)) schedule(projDir, dir);
            schedule(projDir, file);
          }
        } else {
          report.protectedUnverifiedTransferDirs.push({ dir: relDir, missingOrMismatch });
        }
      }
    }
  }

  // 整批核验完毕再执行，逐项复查；只删已核验文件和已空目录，不递归删除新出现的文件。
  const verify = ({ root, abs, state }) => {
    const cur = checkedStat(root, abs);
    if (!cur || cur.dev !== state.dev || cur.ino !== state.ino || cur.isFile() !== state.isFile()
        || (state.isFile() && (cur.size !== state.size || cur.mtimeNs !== state.mtimeNs || cur.ctimeNs !== state.ctimeNs))) {
      throw Error('清理目标已变动，拒绝清理：' + abs);
    }
  };
  const batch = [...targets.values()].sort((a, b) => b.abs.length - a.abs.length || (a.abs < b.abs ? -1 : a.abs > b.abs ? 1 : 0));
  const digest = crypto.createHash('sha256').update(JSON.stringify([projDir, episodeProjDir]));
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
    const hash = state.isFile() ? proof?.hash ?? sha256File(abs) : null;
    digest.update(JSON.stringify([abs, String(state.dev), String(state.ino), hash, proof?.file]));
  }
  report.planSha256 = digest.digest('hex');
  if (!dryRun) {
    if (planSha256 !== report.planSha256) {
      throw Error('清理清单未演练或已变化。请先用同一组目录运行 --演练，复核后传 --执行 --演练摘要 <planSha256>。');
    }
    for (const target of batch) verify(target);
    for (const [abs, before] of refs) {
      const now = checkedStat(episodeProjDir, abs);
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

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    const options = new Map();
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (options.has(flag)) throw Error('不得重复指定 ' + flag);
      if (flag === '--执行' || flag === '--演练') options.set(flag, true);
      else if (['--工程目录','--项目目录','--演练摘要'].includes(flag)) {
        const value = args[++i];
        if (!value?.trim() || value.startsWith('--')) throw Error(flag + ' 需要唯一参数');
        options.set(flag, value);
      } else throw Error('清理命令含未知选项或多余参数');
    }
    const projDir = options.get('--项目目录'), episodeProjDir = options.get('--工程目录');
    const dryRun = !options.has('--执行'), planSha256 = options.get('--演练摘要');
    if (!dryRun && options.has('--演练')) throw Error('--执行 与 --演练 互斥');
    if (dryRun && planSha256) throw Error('--演练摘要 只能用于 --执行');
    if ((!projDir && !episodeProjDir) || (!dryRun && !/^[a-f0-9]{64}$/u.test(planSha256))) {
      throw Error('用法: node 工作室/源码/后期/收尾清理.mjs --项目目录 项目/IP004 [--工程目录 交付/OpenFilm工程/...] [--演练 | --执行 --演练摘要 <planSha256>]');
    }
    const result = cleanEpisodeProjectResidue({ projDir, episodeProjDir, dryRun, planSha256 });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
