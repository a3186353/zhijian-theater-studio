import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|wav|mp3|m4a|flac|ogg)$/iu;
const PRESERVE_CACHE_EXT_RE = /\.(json|md)$/iu;

function sha256File(abs) {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

/**
 * C8 安全收尾清理器：
 * 1) 按 film.html / timeline.json / .pipeline-cache/compiled_plan.json / render_provenance.json 并集清零引用 assets/；
 * 2) 清理 .pipeline-cache/ 内非 .json/.md 体积缓存（保留 compiled_plan.json、usable_bands.json 等元数据）；
 * 3) 清理 .openfilm/{cache,chat}；
 * 4) 仅在逐文件 SHA-256 与 Toonflow工作区/02_回片/ 100% 一致时，才清理 生产过程/回片素材/* 重复中转目录。
 */
export function cleanEpisodeProjectResidue({ projDir, episodeProjDir = null, dryRun = true }) {
  const report = {
    dryRun: Boolean(dryRun),
    freedBytes: 0,
    unreferencedAssets: [],
    pipelineCacheMedia: [],
    openfilmCacheDirs: [],
    verifiedDuplicateTransferDirs: [],
    protectedUnverifiedTransferDirs: [],
  };

  if (episodeProjDir && fs.existsSync(episodeProjDir)) {
    const refSources = [
      path.join(episodeProjDir, 'film.html'),
      path.join(episodeProjDir, 'timeline.json'),
      path.join(episodeProjDir, '.pipeline-cache', 'compiled_plan.json'),
      path.join(episodeProjDir, 'exports', 'render_provenance.json'),
      path.join(episodeProjDir, 'exports', 'preview', 'render_provenance.json'),
    ].filter(f => fs.existsSync(f));
    const refBlob = refSources.map(f => fs.readFileSync(f, 'utf8')).join('\n');

    const assetsDir = path.join(episodeProjDir, 'assets');
    if (fs.existsSync(assetsDir) && refBlob.length > 0) {
      for (const ent of fs.readdirSync(assetsDir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        const rel = `assets/${ent.name}`;
        if (!refBlob.includes(rel) && !refBlob.includes(ent.name)) {
          const abs = path.join(assetsDir, ent.name);
          const bytes = fs.statSync(abs).size;
          report.unreferencedAssets.push({ file: rel, bytes });
          report.freedBytes += bytes;
          if (!dryRun) fs.unlinkSync(abs);
        }
      }
    }

    const pipeCache = path.join(episodeProjDir, '.pipeline-cache');
    if (fs.existsSync(pipeCache)) {
      const cleanPipe = dir => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const abs = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            cleanPipe(abs);
            if (!dryRun && fs.existsSync(abs) && fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
          } else if (!PRESERVE_CACHE_EXT_RE.test(ent.name)) {
            const bytes = fs.statSync(abs).size;
            report.pipelineCacheMedia.push({ file: path.relative(episodeProjDir, abs).replace(/\\/g, '/'), bytes });
            report.freedBytes += bytes;
            if (!dryRun) fs.unlinkSync(abs);
          }
        }
      };
      cleanPipe(pipeCache);
    }

    for (const sub of ['.openfilm/cache', '.openfilm/chat', '.openfilm/logs']) {
      const abs = path.join(episodeProjDir, sub);
      if (!fs.existsSync(abs)) continue;
      const bytes = walkFiles(abs).reduce((s, f) => s + fs.statSync(f).size, 0);
      report.openfilmCacheDirs.push({ dir: sub, bytes });
      report.freedBytes += bytes;
      if (!dryRun) fs.rmSync(abs, { recursive: true, force: true });
    }
  }

  if (projDir && fs.existsSync(projDir)) {
    const rawRoot = path.join(projDir, '生产过程', '回片素材');
    const archivedRoot = path.join(projDir, '生产过程', '制作准备', 'Toonflow工作区', '02_回片');
    if (fs.existsSync(rawRoot) && fs.existsSync(archivedRoot)) {
      const normKey = s => (process.platform === 'win32' ? s.toLowerCase() : s);
      const archivedByBase = new Map();
      for (const f of walkFiles(archivedRoot)) {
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

      for (const ent of fs.readdirSync(rawRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const subDir = path.join(rawRoot, ent.name);
        const files = walkFiles(subDir).filter(f => MEDIA_EXT_RE.test(f));
        if (files.length === 0) continue;
        const missingOrMismatch = [];
        for (const f of files) {
          const candidates = archivedByBase.get(normKey(path.basename(f))) || [];
          const srcHash = getSha(f);
          const matched = candidates.some(c => getSha(c) === srcHash);
          if (!matched) missingOrMismatch.push(path.basename(f));
        }
        const relDir = path.relative(projDir, subDir).replace(/\\/g, '/');
        if (missingOrMismatch.length === 0) {
          const bytes = walkFiles(subDir).reduce((s, f) => s + fs.statSync(f).size, 0);
          report.verifiedDuplicateTransferDirs.push({ dir: relDir, files: files.length, bytes });
          report.freedBytes += bytes;
          if (!dryRun) fs.rmSync(subDir, { recursive: true, force: true });
        } else {
          report.protectedUnverifiedTransferDirs.push({ dir: relDir, missingOrMismatch });
        }
      }
    }
  }

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const readArg = flag => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : null;
  };
  const projDir = readArg('--项目目录');
  const episodeProjDir = readArg('--工程目录');
  const dryRun = !args.includes('--执行');
  if (!projDir && !episodeProjDir) {
    console.error('用法: node 工作室/源码/后期/收尾清理.mjs --项目目录 项目/IP004 [--工程目录 交付/OpenFilm工程/...] [--演练 | --执行]');
    process.exit(1);
  }
  const result = cleanEpisodeProjectResidue({
    projDir: projDir ? path.resolve(projDir) : null,
    episodeProjDir: episodeProjDir ? path.resolve(episodeProjDir) : null,
    dryRun,
  });
  console.log(JSON.stringify(result, null, 2));
}
