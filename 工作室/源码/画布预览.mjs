import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { 签发选段 } from './签发线索.mjs';
import { SHA, 文件摘要, 本地路径, 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import { discoverToonflowWorkspace } from './同步检查.mjs';
import { commitFileBatchAtomically, verifyCanvasSnapshot } from './分集派生与核验.mjs';
import { extractCanonicalShotKey, naturalCompare, parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { probeMedia, resolveMediaBinaries } from './后期/环境与锁.mjs';
import { detectFake1080p } from './后期/标准化.mjs';

const ARCHIVE_OR_BACKUP_DIR_RE = /归档|历史|备份|淘汰|废弃|(?:^|[\s._-])(?:bak|backup|old|archive)(?:$|[\s._-])/iu;

const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm)$/iu;
const AUDIO_EXT_RE = /\.(wav|mp3|m4a|flac|ogg)$/iu;

const MIME_MAP = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
};

/**
 * 判断 Toonflow 相对子目录是否应跳过 00 预览画布检查与自动生成。
 * 整集剪辑定稿成片（01_成片/）只保留在 OpenFilm 剪辑工作台与交付目录预览，不再挂载进 Toonflow 画布；
 * AI 生成的单镜回片（02_回片/）与声音资产（04_声音/）继续正常挂载。
 * @param {string} relDirInTf 相对 Toonflow 根目录的正斜杠路径
 */
export function isIgnoredPreviewSubdir(relDirInTf) {
  const rel = String(relDirInTf || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!rel || rel === '.') return true;
  if (rel === 'assets' || rel.startsWith('assets/')) return true;
  if (rel === '已完结画布' || rel.startsWith('已完结画布/')) return true;
  if (rel === '01_成片' || rel.startsWith('01_成片/')) return true;
  return rel.split('/').some(seg => /备份|废片|淘汰/u.test(seg));
}

function walkDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [dir];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isSymbolicLink() && entry.isDirectory()) out.push(...walkDirs(path.join(dir, entry.name)));
  }
  return out;
}

function createMediaNode(relUrl, fileName, idx) {
  const ext = path.extname(fileName).toLowerCase();
  const isVideo = VIDEO_EXT_RE.test(fileName);
  const label = path.basename(fileName, ext);
  const col = idx % 4;
  const row = Math.floor(idx / 4);
  return {
    id: randomUUID(),
    type: isVideo ? 'remote-videoNode' : 'remote-audioNode',
    initialized: false,
    position: { x: col * 420, y: row * 340 },
    data: {
      label,
      handles: [
        {
          id: isVideo ? 'video' : 'audio',
          type: 'source',
          dataType: isVideo ? 'VIDEO' : 'AUDIO',
          label: isVideo ? '视频输出' : '音频输出',
        },
      ],
      outputs: {
        [isVideo ? 'video' : 'audio']: {
          dataType: isVideo ? 'VIDEO' : 'AUDIO',
          value: {
            url: relUrl,
            mimeType: MIME_MAP[ext] || (isVideo ? 'video/mp4' : 'audio/wav'),
          },
        },
      },
    },
  };
}

/**
 * 幂等扫描 Toonflow 含音视频子目录，补全/刷新 `00 预览.json`（支持 --目录 与 --演练）。
 */
export function 刷新画布预览(ctx, req = {}) {
  const tfDir = discoverToonflowWorkspace(ctx.dir, req.工作区);
  if (!tfDir || !fs.existsSync(tfDir)) {
    throw new Error(`未找到项目 ${ctx.id} 下的 Toonflow 工作区（可通过 --工作区 指定）。`);
  }
  const dryRun = Boolean(req.演练);
  const targetDirs = req.目录
    ? (() => {
        const cleanSub = String(req.目录).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const absTf = path.resolve(tfDir);
        const absSub = path.resolve(absTf, cleanSub);
        const relSub = path.relative(absTf, absSub);
        if (relSub.startsWith('..') || path.isAbsolute(relSub)) {
          throw new Error(`--目录 必须位于 Toonflow 工作区内: ${req.目录}`);
        }
        return fs.existsSync(absSub) ? walkDirs(absSub) : [];
      })()
    : walkDirs(tfDir);

  const details = [];
  const writes = [];
  let updatedCount = 0;
  let createdCount = 0;
  let addedNodesCount = 0;

  for (const mediaDir of targetDirs) {
    const relDir = path.relative(tfDir, mediaDir).replace(/\\/g, '/');
    if (isIgnoredPreviewSubdir(relDir)) continue;
    const entries = fs.readdirSync(mediaDir, { withFileTypes: true });
    const normMountKey = p => (process.platform === 'win32' ? String(p || '').toLowerCase() : String(p || ''));
    const mediaFiles = entries
      .filter(e => e.isFile() && !e.isSymbolicLink() && (VIDEO_EXT_RE.test(e.name) || AUDIO_EXT_RE.test(e.name)))
      .map(e => e.name)
      .sort();
    if (!mediaFiles.length) continue;

    const previewJsons = entries
      .filter(e => e.isFile() && !e.isSymbolicLink() && /^00.*\.json$/u.test(e.name))
      .map(e => path.join(mediaDir, e.name))
      .sort();

    const mounted = new Set();
    let primaryPath = previewJsons[0] || path.join(mediaDir, '00 预览.json');
    let primaryCanvas = null;
    let expectedSha256 = null;

    for (const pj of previewJsons) {
      const bytes = fs.readFileSync(pj);
      const parsed = JSON.parse(bytes.toString('utf8'));
      if (pj === primaryPath) {
        primaryCanvas = parsed;
        expectedSha256 = SHA(bytes);
      }
      for (const node of parsed?.nodes || []) {
        for (const outItem of Object.values(node?.data?.outputs || {})) {
          const vals = Array.isArray(outItem?.value) ? outItem.value : [outItem?.value];
          for (const v of vals) {
            const u = typeof v === 'string' ? v : v?.url;
            if (typeof u === 'string' && u) {
              mounted.add(normMountKey(path.relative(tfDir, path.resolve(tfDir, u)).replace(/\\/g, '/')));
            }
          }
        }
      }
    }

    const missing = mediaFiles.filter(name => !mounted.has(normMountKey(`${relDir}/${name}`)));
    if (!missing.length) {
      details.push({ 目录: relDir, 动作: 'skipped', 已有媒体数: mediaFiles.length, 新增挂载数: 0, 画布: path.relative(tfDir, primaryPath).replace(/\\/g, '/') });
      continue;
    }

    const isNewFile = previewJsons.length === 0;
    if (!isNewFile && (!Array.isArray(primaryCanvas?.nodes) || !Array.isArray(primaryCanvas?.edges))) {
      throw Error('不能把已有的非画布文件改为预览画布：' + primaryPath);
    }
    const canvas = primaryCanvas || { toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
    canvas.toonflowCanvas = true;
    if (!canvas.viewport || ![canvas.viewport.x, canvas.viewport.y, canvas.viewport.zoom].every(Number.isFinite) || canvas.viewport.zoom <= 0) {
      canvas.viewport = { x: 0, y: 0, zoom: 1 };
    }

    const startIdx = canvas.nodes.length;
    for (let i = 0; i < missing.length; i++) {
      const relUrl = `${relDir}/${missing[i]}`;
      canvas.nodes.push(createMediaNode(relUrl, missing[i], startIdx + i));
    }

    if (!dryRun) {
      if (!isNewFile) {
        const relative = path.relative(tfDir, primaryPath).replace(/\\/g, '/');
        verifyCanvasSnapshot(primaryPath, relative, expectedSha256,
          typeof req.内存画布 === 'string' ? 本地路径(ctx.dir, req.内存画布) : req.内存画布);
      }
      writes.push({targetPath: 安全输出路径(ctx.dir, primaryPath), expectedSha256, content: JSON.stringify(canvas, null, 2) + '\n'});
    }
    if (isNewFile) createdCount++;
    else updatedCount++;
    addedNodesCount += missing.length;
    details.push({
      目录: relDir,
      动作: isNewFile ? (dryRun ? 'would_create' : 'created') : (dryRun ? 'would_update' : 'updated'),
      已有媒体数: mediaFiles.length,
      新增挂载数: missing.length,
      新增文件: missing,
      画布: path.relative(tfDir, primaryPath).replace(/\\/g, '/'),
    });
  }

  if (writes.length) commitFileBatchAtomically(writes);
  return {
    状态: 'passed',
    项目编号: ctx.id,
    工作区目录: tfDir,
    演练: dryRun,
    新建画布数: createdCount,
    更新画布数: updatedCount,
    新增挂载节点数: addedNodesCount,
    明细: details,
  };
}

function walkFilesBounded(dir, maxDepth = 5, { skipArchiveDirs = false } = {}) {
  if (maxDepth < 0 || !fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (skipArchiveDirs && ARCHIVE_OR_BACKUP_DIR_RE.test(ent.name)) continue;
      out.push(...walkFilesBounded(abs, maxDepth - 1, { skipArchiveDirs }));
    } else if (ent.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

/**
 * `制片 原片索引`：
 * 扫描 `02_回片/`（或 `--目录`），经 ffprobe 探针建档并识别多版本回片与假 1080p，
 * 输出《可复用视频原片索引.md》与机器 JSON 索引（支持 `--演练` 零写盘）。
 */
export function 构建原片索引(ctx, r = {}) {
  const bins = resolveMediaBinaries(r._bins);
  const wsDir = discoverToonflowWorkspace(ctx.dir, r.工作区 || null);
  const scanDir = r.目录
    ? 解析项目输入路径(ctx.dir, r.目录, '请指定有效的原片扫描目录。')
    : (wsDir ? path.join(wsDir, '02_回片') : path.join(ctx.dir, '生产过程', '制作准备'));
  if (!fs.existsSync(scanDir)) {
    throw new Error(`找不到原片扫描目录: ${scanDir}`);
  }
  const files = walkFilesBounded(scanDir, 5, { skipArchiveDirs: true })
    .filter(f => VIDEO_EXT_RE.test(f))
    .sort((a, b) => naturalCompare(path.basename(a), path.basename(b)));

  const items = [];
  const failedFiles = [];
  let probeFatalErrors = 0;
  const keyGroups = new Map();
  for (const abs of files) {
    const rel = path.relative(ctx.dir, abs).replace(/\\/g, '/');
    const relFromScan = path.relative(scanDir, path.dirname(abs)).replace(/\\/g, '/');
    const base = path.basename(abs);
    let key = extractCanonicalShotKey(base) || path.basename(abs, path.extname(abs));
    if (parseEpisodeNumber(base) === null && parseEpisodeNumber(key) === null) {
      const dirEp = parseEpisodeNumber(relFromScan);
      if (dirEp !== null) key = `EP${String(dirEp).padStart(2, '0')}-${key}`;
      else if (/(?:^|\/)预告/u.test(relFromScan)) key = `TRAILER-${key}`;
    }
    let probe = null;
    try {
      probe = probeMedia(bins.ffprobe, abs, bins.env);
    } catch (err) {
      const reason = String(err?.message || err || 'ffprobe 探测失败').trim();
      if (err?.code === 'ENOENT' || /ENOENT|EACCES|spawn|找不到|无法启动|不是内部或外部命令/iu.test(reason)) {
        probeFatalErrors += 1;
      }
      failedFiles.push({ file: base, rel, reason });
      continue;
    }
    if (!probe?.hasVideo || !(probe.duration > 0)) {
      failedFiles.push({
        file: base,
        rel,
        reason: !probe?.hasVideo ? '无有效视频流' : `无效视频时长(${probe?.duration ?? 0}s)`,
      });
      continue;
    }
    const fakeInfo = detectFake1080p(probe, abs);
    const rec = {
      key,
      file: base,
      rel,
      sha256: 文件摘要(abs).sha256,
      durationSec: Number(probe.duration.toFixed(2)),
      resolution: `${probe.width}x${probe.height}`,
      fps: Number((probe.fps || 0).toFixed(2)),
      hasAudio: probe.hasAudio,
      colorSpace: probe.colorSpace,
      colorTransfer: probe.colorTransfer,
      bitRateKbps: Math.round((probe.bitRate || 0) / 1000),
      likelyFake1080p: fakeInfo.isLikelyFake1080p,
    };
    items.push(rec);
    if (!keyGroups.has(key)) keyGroups.set(key, []);
    keyGroups.get(key).push(rec);
  }

  const outAbs = 安全输出路径(ctx.dir, r.输出 ||
    path.join(wsDir || path.join(ctx.dir, '生产过程', '制作准备'), '可复用视频原片索引.md'));
  const jsonAbs = /\.md$/iu.test(outAbs) ? outAbs.replace(/\.md$/iu, '.json') : `${outAbs}.json`;
  const multiVersionKeys = [...keyGroups.entries()].filter(([, arr]) => arr.length > 1).map(([k, arr]) => ({ key: k, count: arr.length }));

  // 存在探针不可用或坏文件时：硬阻断并保住上一份有效索引，禁止写出残缺/空索引伪装成功
  if (failedFiles.length > 0) {
    const hadPreviousIndex = fs.existsSync(outAbs) || fs.existsSync(jsonAbs);
    const probeUnavailable = probeFatalErrors > 0 && items.length === 0;
    const errors = failedFiles.map(f => `[原片探测失败] ${f.file} (${f.rel}): ${f.reason}`);
    if (probeUnavailable) {
      errors.unshift(`[ffprobe 探针不可用] 无法探测目录中的 ${files.length} 个视频文件，已中止更新并保留原有索引`);
    }
    return {
      状态: 'blocked',
      项目编号: ctx.id,
      演练: Boolean(r.演练),
      扫描目录: path.relative(ctx.dir, scanDir).replace(/\\/g, '/'),
      扫描文件数: files.length,
      原片总数: items.length,
      探测失败数: failedFiles.length,
      探针不可用: probeUnavailable,
      保留旧索引: hadPreviousIndex,
      错误: errors,
      探测失败明细: failedFiles,
      多版本组数: multiVersionKeys.length,
      疑似假1080p数: items.filter(x => x.likelyFake1080p).length,
      输出文件: null,
      索引JSON: null,
      明细: items,
    };
  }

  const notes = [], byHash = new Map();
  if (ctx.db?.prepare) {
    const episodes = new Set(items.map(it => parseEpisodeNumber(it.key)).filter(Boolean));
    // 跨集沿用的片段可能只有早一集的文件名。
    for (const r of ctx.db.prepare("SELECT 标题 FROM 资产 WHERE 类型='REPORT' AND 标题 LIKE '定稿封存 EP%'").all()) {
      const n = parseEpisodeNumber(r.标题);
      if (n) episodes.add(n);
    }
    for (const ep of episodes) for (const cut of 签发选段(ctx,ep,notes)) {
      if (!byHash.has(cut.sha256)) byHash.set(cut.sha256,[]);
      byHash.get(cut.sha256).push(cut);
    }
  }
  for (const it of items) it.selectedCuts = byHash.get(it.sha256) ?? [];
  const describe = it => it.selectedCuts.map(c => 'EP' + c.episode + '/' + c.id + ' [' + c.sourceFrames.join(',') + ') @' + c.fps +
    (c.excludedSec.length ? ' 禁用秒 ' + JSON.stringify(c.excludedSec) : '') + (c.disputed ? ' 有冲突待复核' : '')).join('、') || '仅库存';
  const lines = [
    `# ${ctx.id} 可复用视频原片索引（ffprobe 自动扫描）`,
    '',
    `- **扫描目录**：\`${path.relative(ctx.dir, scanDir).replace(/\\/g, '/')}\``,
    `- **有效视频总数**：\`${items.length}\` 条｜**含多版本镜号**：\`${multiVersionKeys.length}\` 组｜**疑似低码假1080p**：\`${items.filter(x => x.likelyFake1080p).length}\` 条`,
    '',
    '签发画面为原片帧 [入,出)，声音与跨集可用性另核。手工只记例外。',
    ...notes.map(x => '- 待核 ' + x), '',
    '| 规范镜号 | 文件名 | 时长 | 分辨率/帧率 | 音轨 | 色彩 | 码率 | 画面选段与例外 |',
    '| :--- | :--- | ---: | :--- | :--- | :--- | ---: | :--- |',
    ...(items.length
      ? items.map(it => `| \`${it.key}\` | \`${it.file}\` | ${it.durationSec}s | ${it.resolution}@${it.fps}fps | ${it.hasAudio ? '有声' : '无声'} | ${it.colorSpace}/${it.colorTransfer} | ${it.bitRateKbps}k | ${it.likelyFake1080p ? '⚠疑似假1080p ' : ''}${describe(it)} |`)
      : ['| *(未扫描到视频文件)* | — | — | — | — | — | — | — |']),
    '',
  ];
  const md = lines.join('\n');
  let outRel = null;
  let jsonRel = null;
  if (!r.演练) {
    commitFileBatchAtomically([
      { targetPath: outAbs, content: md },
      { targetPath: jsonAbs, content: JSON.stringify({ projectId: ctx.id, generatedAt: new Date().toISOString(), items, notes }, null, 2) + '\n' },
    ]);
    outRel = path.relative(ctx.dir, outAbs).replace(/\\/g, '/');
    jsonRel = path.relative(ctx.dir, jsonAbs).replace(/\\/g, '/');
  }

  return {
    状态: 'passed',
    项目编号: ctx.id,
    演练: Boolean(r.演练),
    扫描目录: path.relative(ctx.dir, scanDir).replace(/\\/g, '/'),
    扫描文件数: files.length,
    原片总数: items.length,
    选段待核: notes,
    探测失败数: 0,
    探针不可用: false,
    探测失败明细: [],
    多版本组数: multiVersionKeys.length,
    疑似假1080p数: items.filter(x => x.likelyFake1080p).length,
    输出文件: outRel,
    索引JSON: jsonRel,
    明细: items,
  };
}
