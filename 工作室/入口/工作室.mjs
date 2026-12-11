#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { JSON字节, 本地路径, SHA, 文件摘要, 读JSON, 文字 } from '../源码/存储.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 采用版本, 项目状态, 登记, 保存, 精确版本 } from '../源码/资产.mjs';
import { 导入, 核验原文, 选章, 校验章节, 导出分章 } from '../源码/原文.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { 生成备稿包, 同步设定入库, 导出设定快照 } from '../源码/编剧备稿.mjs';
import { 刷新画布预览, 构建原片索引 } from '../源码/画布预览.mjs';
import { 检查OpenFilm工程, 核验平台发布包 } from '../源码/OpenFilm体检.mjs';
import { 生成导演备镜包 } from '../源码/导演备镜.mjs';
import { 派生采用分集产物 } from '../源码/分集派生与核验.mjs';
import { 检查分镜工程 } from '../源码/导演体检.mjs';
import { 检查剧本工程 } from '../源码/剧本体检.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 渲染时间线, 一键出片 } from '../源码/后期/渲染.mjs';
import { 排查可用带 } from '../源码/后期/可用带.mjs';
import { collectOpenFilmQualityWindows, runOpenFilmLookGate } from '../源码/后期/Look质检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { applyOpenFilmRuntimeEdits, withOpenFilmWriteLock } from '../源码/后期/原生工程.mjs';
import { 导出剧本盲审包, 回填剧本Patch, 导出分镜盲审包, 回填分镜Patch, 导出看片盲审包, 解析看片回执 } from '../源码/盲审打包与回填.mjs';

const root = process.env.STUDIO_ROOT ? path.resolve(process.env.STUDIO_ROOT) : fileURLToPath(new URL('../../', import.meta.url));
const actions = {
  '编剧 备稿包': [false, '章 上集 角色 挑卡 输出', 生成备稿包],
  '编剧 导出设定快照': [false, '最大章 输出', 导出设定快照],
  '导演 备镜包': [false, '剧本 上集 工作区 挑卡 输出', 生成导演备镜包],
  '导演 派生分集': [false, '资产 资产编号 版本 版本号 工作区 画布文件 OiiOii目录 输出交接单 内存画布 纯Toonflow 允许改已出片 允许覆盖已出片', 派生采用分集产物],
  '画布 刷新预览': [false, '工作区 目录 演练', 刷新画布预览],
  '接入 原文预演': [false, '来源相对路径 原文SHA256 编码 模式 章节起始行', (c,r) => 导入(c,r,true)],
  '接入 导入原文': [true, '来源相对路径 原文SHA256 编码 模式 章节起始行', (c,r) => 导入(c,r,false)],
  '接入 核验原文': [false, '导入编号', 核验原文],
  '接入 建立章节': [true, '导入编号 片段序号 章节范围 自动采用 采用依据', 选章],
  '接入 导出分章': [false, '导入编号 输出目录', 导出分章],
  '接入 同步设定': [true, '条目', 同步设定入库],
  '接入 登记资产': [true, '类型 标题 原因', 登记],
  '接入 保存版本': [true, '资产编号 版本号 原因 资产正文对象 来源资产JSON路径 文件', 保存],
  '质检 采用': [true, '资产编号 版本号 基于版本 原版本 expectedVersion 允许回退 依据', 采用版本],
  '质检 OpenFilm工程': [false, '工程 档位 开启Look闸门', async (ctx, request) => {
    const report = 检查OpenFilm工程(ctx, request);
    if (!request.开启Look闸门 || report.状态 !== 'passed') return report;
    if (request.档位 !== 'master') throw Error('开启 Look 闸门需要 --档位 master。');
    for (const item of report.明细) {
      const projDir = 本地路径(ctx.dir, item.工程);
      const result = await Promise.resolve().then(() => withOpenFilmWriteLock(projDir, 'look-preflight', async () => {
        const bins = resolveMediaBinaries();
        const timelinePath = path.join(projDir, 'timeline.json');
        const timeline = 读JSON(timelinePath);
        const cachedPlan = 读JSON(path.join(projDir, '.pipeline-cache', 'compiled_plan.json'));
        if (cachedPlan.timelineSha256 !== 文件摘要(timelinePath).sha256) throw Error('时间线已更新，请重新编译后再运行 Look。');
        const plan = applyOpenFilmRuntimeEdits({ projDir, plan: cachedPlan, bins, tier: 'master' });
        return runOpenFilmLookGate({
          projDir, bins, fps: plan.fps,
          nativeStateSha256: plan.nativeState.hash,
          windows: collectOpenFilmQualityWindows(plan, timeline, projDir),
          evidenceDir: path.join(projDir, 'render_reviews', 'preflight'),
        });
      })).catch(error => ({ status: 'blocked', errors: [error.message], warnings: [] }));
      item.Look = result;
      if (result.errors.length) {
        item.错误数 = (item.错误数 || 0) + result.errors.length;
        item.状态 = 'blocked';
      }
      if (result.warnings.length) {
        item.警告数 = (item.警告数 || 0) + result.warnings.length;
      }
      report.错误.push(...result.errors.map(error => item.工程 + '：' + error));
      report.警告.push(...result.warnings.map(warning => item.工程 + '：' + warning));
    }
    report.错误数 = report.错误.length;
    report.警告数 = report.警告.length;
    if (report.错误数) report.状态 = 'blocked';
    return report;
  }],
  '质检 剧本工程': [false, '剧本 目标时长 输出', 检查剧本工程],
  '质检 分镜工程': [false, '来源 资产 版本 剧本 豁免清单 集 仅待生成 输出', 检查分镜工程],
  '质检 发布核验': [false, '视频 工程 集 画幅 标题 简介 签发单 输出', 核验平台发布包],
  '制片 原片索引': [false, '目录 工作区 演练 输出', 构建原片索引],
  '后期 起稿': [false, '工程 来源工程 来源HTML 音频目录 底片目录 采用清单 帧率 画幅 比例 保留原声 静音底片 输出 档位 分集资产', 起稿时间线],
  '后期 排雷': [false, '工程 首窗 尾窗 仅待排', 排查可用带],
  '后期 标准化': [false, '工程 档位 强制超分 强制超分镜头', 标准化媒体],
  '后期 编译': [false, '工程 档位 跳过体检', 编译时间线],
  '后期 渲染': [false, '工程 档位 跳过验收 强制超分 强制超分镜头', 渲染时间线],
  '后期 一键出片': [false, '工程 档位 跳过验收 强制超分 强制超分镜头', 一键出片],
  '盲审 导出剧本': [false, '剧本 集 上集 目标时长 类型 行号 底稿版本 输出 拆附件目录', 导出剧本盲审包],
  '盲审 回填剧本': [false, '剧本 回执 底稿版本 底稿哈希 演练', 回填剧本Patch],
  '盲审 导出分镜': [false, '来源 集 仅待生成 干声已锁 底稿版本 输出', 导出分镜盲审包],
  '盲审 回填分镜': [false, '目标 回执 底稿版本 底稿哈希 演练 允许改已出片', 回填分镜Patch],
  '盲审 导出看片包': [false, '视频 分镜 场次说明 间隔 单页帧数 包含视频 代理视频 高敏转本地 底稿版本 输出', 导出看片盲审包],
  '盲审 解析看片回执': [false, '回执 清单 期望片段 视频 备料Flow 底稿版本 底稿哈希 输出', 解析看片回执]
};
function resolveProjectForSync(explicitId) {
  if (explicitId) return 文字(explicitId, '--项目');
  const projectsDir = path.join(root, '项目');
  if (!fs.existsSync(projectsDir)) throw Error('找不到项目目录，请通过 --项目 指定编号。');
  const candidates = fs.readdirSync(projectsDir, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(projectsDir, d.name, '项目数据库.sqlite')))
    .map(d => d.name);
  if (candidates.length === 1) return candidates[0];
  throw Error('请通过 --项目 <编号> 显式指定要核对的项目。');
}
async function command() {
  const strings = ['项目','请求','名称','幂等键','资产','版本','工作区','OiiOii目录','画布文件','输出交接单','内存画布','导入','输出','章','上集','角色','挑卡','最大章','工程','来源工程','来源HTML','音频目录','底片目录','采用清单','档位','帧率','画幅','主力模型','比例','目录','强制超分镜头','剧本','豁免清单','集','目标时长','类型','行号','拆附件目录','回执','来源','目标','视频','分镜','场次说明','间隔','单页帧数','清单','期望片段','底稿版本','底稿哈希','标题','简介','签发单','分集资产','首窗','尾窗'];
  const flags = ['帮助','help','json','check','offline','纯Toonflow','跳过验收','跳过体检','强制超分','保留原声','静音底片','演练','仅待生成','干声已锁','允许改已出片','允许覆盖已出片','包含视频','代理视频','高敏转本地','备料Flow','仅待排','开启Look闸门'];
  const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
    ...strings.map(k => [k, { type: 'string' }]), ...flags.map(k => [k, { type: 'boolean' }])
  ]) });
  if (values.帮助 || values.help || !positionals.length) return { 使用: 'node 工作室/入口/工作室.mjs <命令> <动作> --项目 <编号>',
    命令: ['接入 初始化','接入 状态','接入 读取版本','质检 章节正文','sync --check',...Object.keys(actions)], 请求说明: '工作室/入口/使用.md' };
  const action = positionals.join(' ');
  if (action === 'sync') {
    for (const k of Object.keys(values)) if (!['项目','json','check','offline','工作区','OiiOii目录','集','豁免清单'].includes(k)) throw Error('sync 不接受 --' + k);
    if (!values.check) throw Error('手点前校验请显式使用：studio sync --check [--项目 <编号>]');
    const id = resolveProjectForSync(values.项目);
    const result = await 运行项目(root, id, false, c => 同步检查(c, {
      offline: values.offline,
      工作区: values.工作区,
      OiiOii目录: values.OiiOii目录,
      集: values.集,
      豁免清单: values.豁免清单,
    }));
    return result;
  }
  const id = 文字(values.项目, '--项目');
  const directArgs = {
    '接入 同步设定': ['请求','幂等键'],
    '接入 导出分章': ['请求','导入','输出'],
    '编剧 备稿包': ['请求','章','上集','角色','挑卡','输出'],
    '编剧 导出设定快照': ['请求','最大章','输出'],
    '导演 备镜包': ['请求','剧本','上集','工作区','挑卡','输出'],
    '导演 派生分集': ['请求','资产','版本','工作区','画布文件','OiiOii目录','输出交接单','内存画布','纯Toonflow','允许改已出片','允许覆盖已出片'],
    '画布 刷新预览': ['请求','工作区','目录','演练'],
    '质检 OpenFilm工程': ['请求','工程','档位','开启Look闸门'],
    '质检 剧本工程': ['请求','剧本','目标时长','输出'],
    '质检 分镜工程': ['请求','来源','资产','版本','剧本','豁免清单','集','仅待生成','输出'],
    '质检 发布核验': ['请求','视频','工程','集','画幅','标题','简介','签发单','输出'],
    '制片 原片索引': ['请求','目录','工作区','演练','输出'],
    '后期 起稿': ['请求','工程','来源工程','来源HTML','音频目录','底片目录','采用清单','帧率','画幅','比例','保留原声','静音底片','输出','档位','分集资产'],
    '后期 排雷': ['请求','工程','首窗','尾窗','仅待排'],
    '后期 标准化': ['请求','工程','档位','强制超分','强制超分镜头'],
    '后期 编译': ['请求','工程','档位','跳过体检'],
    '后期 渲染': ['请求','工程','档位','跳过验收','强制超分','强制超分镜头'],
    '后期 一键出片': ['请求','工程','档位','跳过验收','强制超分','强制超分镜头'],
    '盲审 导出剧本': ['请求','剧本','集','上集','目标时长','类型','行号','底稿版本','输出','拆附件目录'],
    '盲审 回填剧本': ['请求','剧本','回执','底稿版本','底稿哈希','演练'],
    '盲审 导出分镜': ['请求','来源','集','仅待生成','干声已锁','底稿版本','输出'],
    '盲审 回填分镜': ['请求','目标','回执','底稿版本','底稿哈希','演练','允许改已出片'],
    '盲审 导出看片包': ['请求','视频','分镜','场次说明','间隔','单页帧数','包含视频','代理视频','高敏转本地','底稿版本','输出'],
    '盲审 解析看片回执': ['请求','回执','清单','期望片段','视频','备料Flow','底稿版本','底稿哈希','输出'],
  };
  const applicable = action === '接入 初始化' ? ['名称','幂等键','画幅','主力模型'] : action === '接入 状态' ? ['资产']
    : ['质检 章节正文','接入 读取版本'].includes(action) ? ['资产','版本']
    : directArgs[action] ?? ['请求'];
  for (const k of Object.keys(values)) if (!['项目','json',...applicable].includes(k)) throw Error('该动作不接受 --' + k);
  if (action === '接入 初始化') return 初始化(root, values);
  if (action === '接入 状态') return 运行项目(root,id,false,c => 项目状态(c,values.资产));
  if (action === '质检 章节正文') return 运行项目(root,id,false,c => 校验章节(c,values.资产,values.版本));
  if (action === '接入 读取版本') return 运行项目(root,id,false,c => {
    const result = 精确版本(c,values.资产,values.版本);
    return { 资产正文对象: result.body, 版本目录: result.dir, 文件: result.files, 清单SHA256: result.清单SHA256 };
  });
  if (!Object.hasOwn(actions, action)) throw Error('未知命令：' + action);
  const [write, fields, handler] = actions[action];
  if (action.startsWith('后期 ')) {
    const projCtx = 运行项目(root, id, false, c => ({ dir: c.dir, id: c.id, name: c.name, uuid: c.uuid }));
    let request = {};
    if (values.请求) {
      const loaded = 读JSON(本地路径(projCtx.dir, values.请求));
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) throw Error('请求须为 JSON 对象。');
      request = { ...loaded };
    }
    for (const k of ['工程','来源工程','来源HTML','音频目录','底片目录','采用清单','档位','帧率','画幅','比例','输出','强制超分镜头','分集资产','首窗','尾窗']) {
      if (values[k] !== undefined) request[k] = values[k];
    }
    if (values.跳过验收) request.跳过验收 = true;
    if (values.跳过体检) request.跳过体检 = true;
    if (values.强制超分) request.强制超分 = true;
    if (values.保留原声) request.保留原声 = true;
    if (values.静音底片) request.静音底片 = true;
    if (values.仅待排) request.仅待排 = true;
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('请求须为 JSON 对象。');
    const allowed = new Set(fields.split(' ').filter(Boolean));
    for (const k of Object.keys(request)) if (!allowed.has(k)) throw Error('该动作不接受请求字段：' + k);
    return await handler(projCtx, request);
  }
  return 运行项目(root,id,write,c => {
    const buildCliOverrides = () => {
      const ov = {};
      if (values.幂等键 !== undefined) ov.幂等键 = values.幂等键;
      if (action === '接入 导出分章') {
        if (values.导入 !== undefined) ov.导入编号 = values.导入;
        if (values.输出 !== undefined) ov.输出目录 = values.输出;
      } else if (action === '编剧 备稿包') {
        if (values.章 !== undefined) ov.章 = values.章;
        for (const k of ['上集','角色','挑卡','输出']) if (values[k] !== undefined) ov[k] = values[k];
      } else if (action === '编剧 导出设定快照') {
        for (const k of ['最大章','输出']) if (values[k] !== undefined) ov[k] = values[k];
      } else if (action === '导演 备镜包') {
        for (const k of ['剧本','上集','工作区','挑卡','输出']) if (values[k] !== undefined) ov[k] = values[k];
      } else if (action === '导演 派生分集') {
        for (const k of ['资产','版本','工作区','画布文件','OiiOii目录','输出交接单','内存画布']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.纯Toonflow) ov.纯Toonflow = true;
        if (values.允许改已出片) ov.允许改已出片 = true;
        if (values.允许覆盖已出片) ov.允许覆盖已出片 = true;
      } else if (action === '画布 刷新预览') {
        for (const k of ['工作区','目录']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.演练) ov.演练 = true;
      } else if (action === '质检 OpenFilm工程') {
        for (const k of ['工程','档位']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.开启Look闸门) ov.开启Look闸门 = true;
      } else if (action === '质检 剧本工程') {
        for (const k of ['剧本','目标时长','输出']) if (values[k] !== undefined) ov[k] = values[k];
      } else if (action === '质检 分镜工程') {
        for (const k of ['来源','资产','版本','剧本','豁免清单','集','输出']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.仅待生成) ov.仅待生成 = true;
      } else if (action === '质检 发布核验') {
        for (const k of ['视频','工程','集','画幅','标题','简介','签发单','输出']) if (values[k] !== undefined) ov[k] = values[k];
      } else if (action === '制片 原片索引') {
        for (const k of ['目录','工作区','输出']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.演练) ov.演练 = true;
      } else if (action === '盲审 导出剧本') {
        for (const k of ['剧本','集','上集','目标时长','类型','行号','底稿版本','输出','拆附件目录']) if (values[k] !== undefined) ov[k] = values[k];
      } else if (action === '盲审 回填剧本') {
        for (const k of ['剧本','回执','底稿版本','底稿哈希']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.演练) ov.演练 = true;
      } else if (action === '盲审 导出分镜') {
        for (const k of ['来源','集','底稿版本','输出']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.仅待生成) ov.仅待生成 = true;
        if (values.干声已锁) ov.干声已锁 = true;
      } else if (action === '盲审 回填分镜') {
        for (const k of ['目标','回执','底稿版本','底稿哈希']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.演练) ov.演练 = true;
        if (values.允许改已出片) ov.允许改已出片 = true;
      } else if (action === '盲审 导出看片包') {
        for (const k of ['视频','分镜','场次说明','间隔','单页帧数','底稿版本','输出']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.包含视频) ov.包含视频 = true;
        if (values.代理视频) ov.代理视频 = true;
        if (values.高敏转本地) ov.高敏转本地 = true;
      } else if (action === '盲审 解析看片回执') {
        for (const k of ['回执','清单','期望片段','视频','底稿版本','底稿哈希','输出']) if (values[k] !== undefined) ov[k] = values[k];
        if (values.备料Flow) ov.备料Flow = true;
      }
      return ov;
    };
    let request;
    if (values.请求) {
      const loaded = 读JSON(本地路径(c.dir, values.请求));
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) throw Error('请求须为 JSON 对象。');
      request = { ...loaded, ...buildCliOverrides() };
    } else if (Object.hasOwn(directArgs, action)) {
      request = buildCliOverrides();
      if (action === '编剧 备稿包' && request.章 === undefined) request.章 = values.章;
    } else {
      throw Error(`命令「${action}」需要 --请求 <作品目录内相对 JSON 路径>`);
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('请求须为 JSON 对象。');
    const allowed = new Set([...fields.split(' '),'幂等键']);
    for (const k of Object.keys(request)) if (!allowed.has(k)) throw Error('该动作不接受请求字段：' + k);
    if (action === '接入 登记资产') 文字(request.幂等键, '登记幂等键');
    if (!write || request.幂等键 === undefined) return handler(c, request);
    const key = 文字(request.幂等键, '幂等键');
    const fileDigests = [];
    const collectFileDigest = rel => {
      if (typeof rel !== 'string' || !rel.trim()) return;
      try {
        const abs = 本地路径(c.dir, rel.trim());
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          fileDigests.push(`${rel.trim()}:${文件摘要(abs).sha256}`);
        }
      } catch {}
    };
    collectFileDigest(request.来源相对路径);
    collectFileDigest(request.来源资产JSON路径);
    for (const f of Array.isArray(request.文件) ? request.文件 : []) collectFileDigest(f?.来源相对路径);
    for (const it of Array.isArray(request.条目) ? request.条目 : []) collectFileDigest(it?.文件);
    const hash = SHA(Buffer.concat([JSON字节(request), Buffer.from('|' + fileDigests.sort().join('|'), 'utf8')]));
    const previous = c.db.prepare('SELECT * FROM 请求 WHERE 幂等键=?').get(key);
    if (previous) {
      if (previous.动作 !== action || previous.摘要 !== hash) throw Error('同一幂等键已绑定其他输入。');
      const result = JSON.parse(previous.结果);
      // 小说导入的原工作文件可能已经移走；重试直接核验正式副本。
      if (action === '接入 导入原文') 核验原文(c,result);
      if (action === '接入 保存版本') 精确版本(c,result.资产编号,result.版本号);
      if (action === '接入 建立章节') for (const ch of result.章节) 校验章节(c,ch.资产编号,ch.版本号);
      if (action === '质检 采用') {
        const curAdopted = c.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(result.资产编号);
        if (!curAdopted || curAdopted.版本号 !== result.版本号) {
          throw Error(`幂等键对应的采用状态已变更为 ${curAdopted?.版本号 ?? '未采用'}（原记录 ${result.版本号}），请使用新幂等键。`);
        }
      }
      return { ...result, 幂等复用: true };
    }
    const out = handler(c,request);
    if (out && typeof out.then === 'function') {
      return out.then(res => {
        c.db.prepare('INSERT INTO 请求 VALUES(?,?,?,?)').run(key, action, hash, JSON.stringify(res));
        return res;
      });
    }
    c.db.prepare('INSERT INTO 请求 VALUES(?,?,?,?)').run(key, action, hash, JSON.stringify(out));
    return out;
  });
}
try {
  const result = await command();
  const statusStr = String(result?.状态 ?? result?.回执?.状态 ?? '').toLowerCase();
  const ok = !['blocked', 'pending_review', 'failed', 'error', 'manual_check_safety_blocked'].includes(statusStr) && result?.安全拦截 !== true;
  process.stdout.write(JSON.stringify({ 成功: ok, 结果: result }, null, process.argv.includes('--json') ? 0 : 2) + '\n');
  if (!ok) process.exitCode = 1;
} catch (e) {
  process.stderr.write(JSON.stringify({ 成功: false, 错误: e.message, 错误代码: e.代码 ?? e.code }) + '\n');
  process.exitCode = 1;
}
