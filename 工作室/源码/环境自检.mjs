import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveMediaBinaries } from './后期/环境与锁.mjs';

const DEFAULT_OIIOII_CLI_JS = 'F:\\oiioii-cli\\npm\\node_modules\\@oiioii\\cli\\dist\\cli.js';
const DEFAULT_TOONFLOW_ROOT = 'D:\\stable';
const STUDIO_ROOT_FROM_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function probeExecutable(cmd, args = ['-version'], env = process.env) {
  if (!cmd) return { ok: false, detail: '未配置路径' };
  if (path.isAbsolute(cmd) && !fs.existsSync(cmd)) {
    return { ok: false, detail: `路径不存在: ${cmd}` };
  }
  try {
    const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 8000, windowsHide: true });
    if (r.error) return { ok: false, detail: r.error.message };
    if (r.status !== 0) return { ok: false, detail: `退出码 ${r.status}` };
    const firstLine = String(r.stdout || r.stderr || '').split(/\r?\n/u).map(s => s.trim()).find(Boolean) || '就绪';
    return { ok: true, detail: firstLine.slice(0, 120) };
  } catch (err) {
    return { ok: false, detail: err?.message || String(err) };
  }
}

export function inspectWispbyteGuard(mcpConfigPath) {
  const cfgPath = mcpConfigPath
    || process.env.STUDIO_MCP_CONFIG_PATH
    || path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
  if (!fs.existsSync(cfgPath)) {
    return {
      ok: true,
      status: 'not_configured',
      configExists: false,
      wispbytePresent: false,
      wispbyteDisabled: true,
      detail: '未检测到全局 mcp_config.json（无 wispbyte 启用风险）',
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/u, ''));
  } catch (err) {
    return {
      ok: false,
      status: 'invalid_json',
      configExists: true,
      wispbytePresent: false,
      wispbyteDisabled: false,
      detail: `全局 mcp_config.json JSON 解析失败: ${err.message}`,
    };
  }
  const servers = parsed && typeof parsed === 'object' && parsed.mcpServers && typeof parsed.mcpServers === 'object'
    ? parsed.mcpServers
    : {};
  if (!Object.hasOwn(servers, 'wispbyte')) {
    return {
      ok: true,
      status: 'absent',
      configExists: true,
      wispbytePresent: false,
      wispbyteDisabled: true,
      detail: 'mcpServers 中未挂载 wispbyte',
    };
  }
  const entry = servers.wispbyte;
  const disabled = Boolean(entry && typeof entry === 'object' && entry.disabled === true);
  return {
    ok: disabled,
    status: disabled ? 'disabled' : 'enabled_violation',
    configExists: true,
    wispbytePresent: true,
    wispbyteDisabled: disabled,
    detail: disabled
      ? 'mcpServers.wispbyte 已显式设置 "disabled": true'
      : '安全红线违规：mcpServers.wispbyte 缺少 "disabled": true，请立即禁用',
  };
}

export function 环境自检(options = {}) {
  const nodeVersionStr = String(options.nodeVersion || process.env.STUDIO_SIMULATE_NODE_VERSION || process.versions.node);
  const major = Number(nodeVersionStr.split('.')[0]) || 0;
  const errors = [];
  const warnings = [];

  const nodeOk = major >= 24;
  if (!nodeOk) {
    errors.push(`Node.js 版本过低（当前 v${nodeVersionStr}，要求 >= 24；请安装或切换至 Node.js 24+，详见 README.md）`);
  }

  const wispbyte = inspectWispbyteGuard(options.mcpConfigPath);
  if (!wispbyte.ok) {
    errors.push(wispbyte.detail);
  }

  const bins = resolveMediaBinaries(options.mediaOverrides || {});
  const skipSpawn = Boolean(options.skipSpawn);
  const ffmpegProbe = skipSpawn
    ? { ok: path.isAbsolute(bins.ffmpeg) ? fs.existsSync(bins.ffmpeg) : true, detail: String(bins.ffmpeg) }
    : probeExecutable(bins.ffmpeg, ['-version'], bins.env);
  if (!ffmpegProbe.ok) {
    warnings.push(`未检测到可用 ffmpeg（可设置环境变量 OPENFILM_FFMPEG_DIR 指向含 ffmpeg 的目录）：${ffmpegProbe.detail}`);
  }

  const ffprobeProbe = skipSpawn
    ? { ok: path.isAbsolute(bins.ffprobe) ? fs.existsSync(bins.ffprobe) : true, detail: String(bins.ffprobe) }
    : probeExecutable(bins.ffprobe, ['-version'], bins.env);
  if (!ffprobeProbe.ok) {
    warnings.push(`未检测到可用 ffprobe（可设置环境变量 OPENFILM_FFMPEG_DIR）：${ffprobeProbe.detail}`);
  }

  const npxScript = Array.isArray(bins.openfilmArgsPrefix) && bins.openfilmArgsPrefix[0]?.endsWith('npx-cli.js')
    ? bins.openfilmArgsPrefix[0]
    : null;
  const openfilmLauncherReady = npxScript ? fs.existsSync(npxScript) : Boolean(bins.openfilmCmd);
  if (!openfilmLauncherReady) {
    warnings.push('未检测到 OpenFilm CLI 调起入口（npx-cli.js），请检查 Node 安装目录或 OPENFILM_PKG_SPEC');
  }

  const topazReady = Boolean(bins.topazFfmpeg && fs.existsSync(bins.topazFfmpeg));
  if (!topazReady) {
    warnings.push('可选工具 Topaz Video AI 未就绪（720p 超分时需设置环境变量 TOPAZ_FFMPEG 与 TOPAZ_MODELS_DIR）');
  }

  const oiioiiCliJs = options.oiioiiCliJs || process.env.OIIOII_CLI_JS || DEFAULT_OIIOII_CLI_JS;
  const oiioiiReady = fs.existsSync(oiioiiCliJs);
  if (!oiioiiReady) {
    warnings.push('可选工具 @oiioii/cli 未就绪（推送 OiiOii 空草稿时需设置环境变量 OIIOII_CLI_JS）');
  }

  const studioRoot = options.studioRoot || process.env.STUDIO_ROOT || STUDIO_ROOT_FROM_SCRIPT;
  const workbenchRoot = options.workbenchRoot || path.join(studioRoot, 'studio-workbench');
  const workbenchExe = path.join(workbenchRoot, '纸间剧场工作台.exe');
  const workbenchRuntimeFile = path.join(workbenchRoot, 'data', 'mcpRuntime.json');
  const workbenchReady = fs.existsSync(workbenchExe) || fs.existsSync(path.join(workbenchRoot, 'server', 'index.mjs'));
  const workbenchMcpActive = fs.existsSync(workbenchRuntimeFile);

  const toonflowRoot = options.toonflowRoot || process.env.TOONFLOW_INSTALL_ROOT || DEFAULT_TOONFLOW_ROOT;
  const toonflowDataDir = path.join(toonflowRoot, 'data');
  let runtimeFiles = [];
  if (fs.existsSync(toonflowDataDir)) {
    try {
      runtimeFiles = fs.readdirSync(toonflowDataDir).filter(f => /^mcpRuntime\d+\.json$/iu.test(f)).sort();
    } catch {
      runtimeFiles = [];
    }
  }
  const toonflowReady = fs.existsSync(toonflowRoot);

  return {
    状态: errors.length > 0 ? 'blocked' : 'passed',
    Node版本: nodeVersionStr,
    Node达标: nodeOk,
    安全边界: {
      wispbyte状态: wispbyte.status,
      wispbyte已禁用: wispbyte.wispbyteDisabled,
      说明: wispbyte.detail,
    },
    工具就绪: {
      ffmpeg: { 就绪: ffmpegProbe.ok, 路径或命令: bins.ffmpeg, 环境变量: 'OPENFILM_FFMPEG_DIR', 说明: ffmpegProbe.detail },
      ffprobe: { 就绪: ffprobeProbe.ok, 路径或命令: bins.ffprobe, 环境变量: 'OPENFILM_FFMPEG_DIR', 说明: ffprobeProbe.detail },
      openfilm: { 就绪: openfilmLauncherReady, 包规格: bins.openfilmPkgSpec, 调起器: npxScript || bins.openfilmCmd, 环境变量: 'OPENFILM_PKG_SPEC' },
      workbench: {
        就绪: workbenchReady,
        主力画布: true,
        启动器: fs.existsSync(workbenchExe) ? workbenchExe : path.join(workbenchRoot, 'server', 'index.mjs'),
        MCP运行中: workbenchMcpActive,
        运行时文件: workbenchMcpActive ? workbenchRuntimeFile : null,
      },
      topaz: { 就绪: topazReady, 可选: true, 路径: bins.topazFfmpeg, 模型目录: bins.topazModelsDir, 环境变量: 'TOPAZ_FFMPEG / TOPAZ_MODELS_DIR' },
      oiioii: { 就绪: oiioiiReady, 可选: true, 路径: oiioiiCliJs, 环境变量: 'OIIOII_CLI_JS' },
      toonflow: { 就绪: toonflowReady, 可选: true, 已退役: true, 根目录: toonflowRoot, 运行时文件: runtimeFiles, 环境变量: 'TOONFLOW_INSTALL_ROOT' },
    },
    错误数: errors.length,
    警告数: warnings.length,
    错误: errors,
    警告: warnings,
  };
}

function formatTextReport(rep) {
  const lines = [
    `[环境自检] 状态: ${rep.状态 === 'passed' ? '通过 (passed)' : '阻断 (blocked)'}`,
    `- Node.js: v${rep.Node版本} (${rep.Node达标 ? '>=24 达标' : '版本过低'})`,
    `- 安全边界 (wispbyte): ${rep.安全边界.说明}`,
    `- ffmpeg: ${rep.工具就绪.ffmpeg.就绪 ? '就绪' : '未就绪'} (${rep.工具就绪.ffmpeg.路径或命令})`,
    `- ffprobe: ${rep.工具就绪.ffprobe.就绪 ? '就绪' : '未就绪'} (${rep.工具就绪.ffprobe.路径或命令})`,
    `- openfilm: ${rep.工具就绪.openfilm.就绪 ? '就绪' : '未就绪'} (${rep.工具就绪.openfilm.包规格})`,
    `- 纸间剧场工作台 (主力画布): ${rep.工具就绪.workbench.就绪 ? '就绪' : '未就绪'} (${rep.工具就绪.workbench.启动器}; MCP: ${rep.工具就绪.workbench.MCP运行中 ? '运行中' : '工作台未开'})`,
    `- topaz (可选): ${rep.工具就绪.topaz.就绪 ? '就绪' : '未配置'} [TOPAZ_FFMPEG]`,
    `- oiioii (可选): ${rep.工具就绪.oiioii.就绪 ? '就绪' : '未配置'} [OIIOII_CLI_JS]`,
    `- toonflow (已退役/仅应急回退): ${rep.工具就绪.toonflow.就绪 ? '保留冷备' : '已移除'} (runtime: ${rep.工具就绪.toonflow.运行时文件.join(', ') || '已关闭'})`,
  ];
  for (const err of rep.错误) lines.push(`  [错误] ${err}`);
  for (const warn of rep.警告) lines.push(`  [提示] ${warn}`);
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      帮助: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.帮助 || values.help) {
    const usage = '用法: node 工作室/源码/环境自检.mjs [--json] [--帮助|-h]';
    if (values.json) process.stdout.write(JSON.stringify({ 用法: usage }) + '\n');
    else console.log(usage);
    process.exit(0);
  }
  const rep = 环境自检();
  if (values.json) {
    process.stdout.write(JSON.stringify(rep) + '\n');
  } else {
    console.log(formatTextReport(rep));
  }
  if (rep.状态 !== 'passed') process.exitCode = 1;
}
