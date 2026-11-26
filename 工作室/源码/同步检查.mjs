import fs from 'node:fs';
import path from 'node:path';
import { 本地路径 } from './存储.mjs';
import { 精确版本 } from './资产.mjs';
import { verifyAllSync } from './verify_all_sync.mjs';
import { runNewApiVideoPreflight } from './verify_newapivideo_preflight.mjs';

function discoverToonflowWorkspace(projectDir, explicitWorkspace) {
  if (explicitWorkspace) {
    return path.isAbsolute(explicitWorkspace) ? explicitWorkspace : 本地路径(projectDir, explicitWorkspace);
  }
  const prepRoot = path.join(projectDir, '生产过程', '制作准备');
  if (!fs.existsSync(prepRoot)) return null;
  const dirs = fs.readdirSync(prepRoot, { withFileTypes: true }).filter(d => d.isDirectory());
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
  const ssotPasses = [];

  // 1. SSOT integrity: every adopted asset version must verify cleanly against 冻结快照/.
  const adopted = ctx.db.prepare('SELECT 资产编号, 版本号, 依据 FROM 采用 ORDER BY 资产编号').all();
  for (const row of adopted) {
    try {
      精确版本(ctx, row.资产编号, row.版本号);
    } catch (err) {
      errors.push(`主源冻结快照损坏或缺失 (${row.资产编号}@${row.版本号}): ${err.message}`);
    }
  }
  if (errors.length === 0) {
    ssotPasses.push(`SSOT 主源核验通过：${adopted.length} 条采用版本与冻结快照 SHA-256 清单一致。`);
  }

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

  const syncReport = verifyAllSync({
    toonsDir,
    oiioiiDir,
    offline: Boolean(options.offline),
    cliJs: options.cliJs,
    oiioii: options.oiioii,
    durationReader: options.durationReader,
  });

  // 3. Run offline newApiVideo preflight on active Toonflow episode canvases (zero network, zero cost)
  let preflight = null;
  try {
    const defaultLocalProvider = 'D:/stable/data/providers/newApiVideo.ts';
    const providerPath = options.providerPath ?? (fs.existsSync(defaultLocalProvider) ? defaultLocalProvider : null);
    preflight = await runNewApiVideoPreflight({
      workspaceDir: toonsDir,
      provider: options.provider || null,
      providerPath,
    });
  } catch (err) {
    errors.push(`Toonflow 预检失败: ${err.message}`);
  }

  const allErrors = [...errors, ...syncReport.错误];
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
      错误数: allErrors.length,
    },
    通过项: allPasses,
    错误: allErrors,
    Toonflow明细: syncReport.Toonflow明细,
    OiiOii明细: syncReport.OiiOii明细,
  };
}
