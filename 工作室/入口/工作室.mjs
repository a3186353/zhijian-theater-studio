#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { 本地路径, SHA, 读JSON, 文字 } from '../源码/存储.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 采用版本, 项目状态, 登记, 保存, 精确版本 } from '../源码/资产.mjs';
import { 导入, 核验原文, 选章, 校验章节, 导出分章 } from '../源码/原文.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { 分场试写输入 } from '../源码/分场试写.mjs';
import { 生成备稿包, 同步设定入库, 导出设定快照 } from '../源码/编剧备稿.mjs';
import { 刷新画布预览 } from '../源码/画布预览.mjs';
import { 检查OpenFilm工程 } from '../源码/OpenFilm体检.mjs';
import { 起稿时间线 } from '../源码/后期/起稿.mjs';
import { 标准化媒体 } from '../源码/后期/标准化.mjs';
import { 编译时间线 } from '../源码/后期/编译与分流.mjs';
import { 渲染时间线, 一键出片 } from '../源码/后期/渲染.mjs';
import { 导出剧本盲审包, 回填剧本Patch, 导出分镜盲审包, 回填分镜Patch } from '../源码/盲审打包与回填.mjs';
import { 导出看片盲审包, 解析看片回执 } from '../源码/看片初筛打包与解析.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const actions = {
  '编剧 试写输入': [false, '模型 选段 专属约束', 分场试写输入],
  '编剧 备稿包': [false, '章 上集 角色 挑卡 输出', 生成备稿包],
  '编剧 导出设定快照': [false, '最大章 输出', 导出设定快照],
  '画布 刷新预览': [false, '工作区 目录 演练', 刷新画布预览],
  '接入 原文预演': [false, '来源相对路径 原文SHA256 编码 模式 章节起始行', (c,r) => 导入(c,r,true)],
  '接入 导入原文': [true, '来源相对路径 原文SHA256 编码 模式 章节起始行', (c,r) => 导入(c,r,false)],
  '接入 核验原文': [false, '导入编号', 核验原文],
  '接入 建立章节': [true, '导入编号 片段序号 章节范围 自动采用 采用依据', 选章],
  '接入 导出分章': [false, '导入编号 输出目录', 导出分章],
  '接入 同步设定': [true, '条目', 同步设定入库],
  '接入 登记资产': [true, '类型 标题 原因', 登记],
  '接入 保存版本': [true, '资产编号 版本号 原因 资产正文对象 来源资产JSON路径 文件', 保存],
  '质检 采用': [true, '资产编号 版本号 依据', 采用版本],
  '质检 OpenFilm工程': [false, '工程', 检查OpenFilm工程],
  '后期 起稿': [false, '工程 来源工程 来源HTML 音频目录 底片目录 帧率 输出', 起稿时间线],
  '后期 标准化': [false, '工程 档位 强制超分 强制超分镜头', 标准化媒体],
  '后期 编译': [false, '工程', 编译时间线],
  '后期 渲染': [false, '工程 档位 跳过验收 强制超分 强制超分镜头', 渲染时间线],
  '后期 一键出片': [false, '工程 档位 跳过验收 强制超分 强制超分镜头', 一键出片],
  '盲审 导出剧本': [false, '剧本 集 上集 目标时长 类型 行号 输出 拆附件目录', 导出剧本盲审包],
  '盲审 回填剧本': [false, '剧本 回执 演练', 回填剧本Patch],
  '盲审 导出分镜': [false, '来源 集 仅待生成 干声已锁 输出', 导出分镜盲审包],
  '盲审 回填分镜': [false, '目标 回执 演练', 回填分镜Patch],
  '盲审 导出看片包': [false, '视频 分镜 场次说明 间隔 单页帧数 包含视频 高敏转本地 输出', 导出看片盲审包],
  '盲审 解析看片回执': [false, '回执 输出', 解析看片回执]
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
  const strings = ['项目','请求','名称','幂等键','资产','版本','工作区','OiiOii目录','导入','输出','章','上集','角色','挑卡','最大章','工程','来源工程','音频目录','底片目录','档位','帧率','目录','强制超分镜头','剧本','集','目标时长','类型','行号','拆附件目录','回执','来源','目标','视频','分镜','场次说明','间隔','单页帧数'];
  const flags = ['帮助','help','json','check','offline','跳过验收','强制超分','演练','仅待生成','干声已锁','包含视频','高敏转本地'];
  const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
    ...strings.map(k => [k, { type: 'string' }]), ...flags.map(k => [k, { type: 'boolean' }])
  ]) });
  if (values.帮助 || values.help || !positionals.length) return { 使用: 'node 工作室/入口/工作室.mjs <命令> <动作> --项目 <编号>',
    命令: ['接入 初始化','接入 状态','接入 读取版本','质检 章节正文','sync --check',...Object.keys(actions)], 请求说明: '工作室/入口/使用.md' };
  const action = positionals.join(' ');
  if (action === 'sync') {
    for (const k of Object.keys(values)) if (!['项目','json','check','offline','工作区','OiiOii目录'].includes(k)) throw Error('sync 不接受 --' + k);
    if (!values.check) throw Error('手点前校验请显式使用：studio sync --check [--项目 <编号>]');
    const id = resolveProjectForSync(values.项目);
    const result = await 运行项目(root, id, false, c => 同步检查(c, {
      offline: values.offline,
      工作区: values.工作区,
      OiiOii目录: values.OiiOii目录,
    }));
    return result;
  }
  const id = 文字(values.项目, '--项目');
  const directArgs = {
    '接入 导出分章': ['请求','导入','输出'],
    '编剧 备稿包': ['请求','章','上集','角色','挑卡','输出'],
    '编剧 导出设定快照': ['请求','最大章','输出'],
    '画布 刷新预览': ['请求','工作区','目录','演练'],
    '质检 OpenFilm工程': ['请求','工程'],
    '后期 起稿': ['请求','工程','来源工程','音频目录','底片目录','帧率','输出'],
    '后期 标准化': ['请求','工程','档位','强制超分','强制超分镜头'],
    '后期 编译': ['请求','工程'],
    '后期 渲染': ['请求','工程','档位','跳过验收','强制超分','强制超分镜头'],
    '后期 一键出片': ['请求','工程','档位','跳过验收','强制超分','强制超分镜头'],
    '盲审 导出剧本': ['请求','剧本','集','上集','目标时长','类型','行号','输出','拆附件目录'],
    '盲审 回填剧本': ['请求','剧本','回执','演练'],
    '盲审 导出分镜': ['请求','来源','集','仅待生成','干声已锁','输出'],
    '盲审 回填分镜': ['请求','目标','回执','演练'],
    '盲审 导出看片包': ['请求','视频','分镜','场次说明','间隔','单页帧数','包含视频','高敏转本地','输出'],
    '盲审 解析看片回执': ['请求','回执','输出'],
  };
  const applicable = action === '接入 初始化' ? ['名称','幂等键'] : action === '接入 状态' ? ['资产']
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
    let request;
    if (values.请求) {
      request = 读JSON(本地路径(projCtx.dir, values.请求));
    } else {
      request = {};
      for (const k of ['工程','来源工程','音频目录','底片目录','档位','帧率','输出','强制超分镜头']) {
        if (values[k] !== undefined) request[k] = values[k];
      }
      if (values.跳过验收) request.跳过验收 = true;
      if (values.强制超分) request.强制超分 = true;
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('请求须为 JSON 对象。');
    const allowed = new Set(fields.split(' ').filter(Boolean));
    for (const k of Object.keys(request)) if (!allowed.has(k)) throw Error('该动作不接受请求字段：' + k);
    return await handler(projCtx, request);
  }
  return 运行项目(root,id,write,c => {
    let request;
    if (values.请求) {
      request = 读JSON(本地路径(c.dir, values.请求));
    } else if (action === '接入 导出分章') {
      request = {};
      if (values.导入 !== undefined) request.导入编号 = values.导入;
      if (values.输出 !== undefined) request.输出目录 = values.输出;
    } else if (action === '编剧 备稿包') {
      request = { 章: values.章 };
      if (values.上集 !== undefined) request.上集 = values.上集;
      if (values.角色 !== undefined) request.角色 = values.角色;
      if (values.挑卡 !== undefined) request.挑卡 = values.挑卡;
      if (values.输出 !== undefined) request.输出 = values.输出;
    } else if (action === '编剧 导出设定快照') {
      request = {};
      if (values.最大章 !== undefined) request.最大章 = values.最大章;
      if (values.输出 !== undefined) request.输出 = values.输出;
    } else if (action === '画布 刷新预览') {
      request = {};
      if (values.工作区 !== undefined) request.工作区 = values.工作区;
      if (values.目录 !== undefined) request.目录 = values.目录;
      if (values.演练) request.演练 = true;
    } else if (action === '质检 OpenFilm工程') {
      request = {};
      if (values.工程 !== undefined) request.工程 = values.工程;
    } else if (action === '盲审 导出剧本') {
      request = {};
      for (const k of ['剧本','集','上集','目标时长','类型','行号','输出','拆附件目录']) {
        if (values[k] !== undefined) request[k] = values[k];
      }
    } else if (action === '盲审 回填剧本') {
      request = {};
      if (values.剧本 !== undefined) request.剧本 = values.剧本;
      if (values.回执 !== undefined) request.回执 = values.回执;
      if (values.演练) request.演练 = true;
    } else if (action === '盲审 导出分镜') {
      request = {};
      for (const k of ['来源','集','输出']) {
        if (values[k] !== undefined) request[k] = values[k];
      }
      if (values.仅待生成) request.仅待生成 = true;
      if (values.干声已锁) request.干声已锁 = true;
    } else if (action === '盲审 回填分镜') {
      request = {};
      if (values.目标 !== undefined) request.目标 = values.目标;
      if (values.回执 !== undefined) request.回执 = values.回执;
      if (values.演练) request.演练 = true;
    } else if (action === '盲审 导出看片包') {
      request = {};
      for (const k of ['视频','分镜','场次说明','间隔','单页帧数','输出']) {
        if (values[k] !== undefined) request[k] = values[k];
      }
      if (values.包含视频) request.包含视频 = true;
      if (values.高敏转本地) request.高敏转本地 = true;
    } else if (action === '盲审 解析看片回执') {
      request = {};
      if (values.回执 !== undefined) request.回执 = values.回执;
      if (values.输出 !== undefined) request.输出 = values.输出;
    } else {
      if (!values.请求) {
        throw Error(`命令「${action}」需要 --请求 <作品目录内相对 JSON 路径>`);
      }
      request = 读JSON(本地路径(c.dir, values.请求));
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('请求须为 JSON 对象。');
    const allowed = new Set([...fields.split(' '),'幂等键']);
    for (const k of Object.keys(request)) if (!allowed.has(k)) throw Error('该动作不接受请求字段：' + k);
    if (action === '接入 登记资产') 文字(request.幂等键, '登记幂等键');
    if (!write || request.幂等键 === undefined) return handler(c, request);
    const key = 文字(request.幂等键, '幂等键'), hash = SHA(JSON.stringify(request));
    const previous = c.db.prepare('SELECT * FROM 请求 WHERE 幂等键=?').get(key);
    if (previous) {
      if (previous.动作 !== action || previous.摘要 !== hash) throw Error('同一幂等键已绑定其他输入。');
      const result = JSON.parse(previous.结果);
      // 小说导入的原工作文件可能已经移走；重试直接核验正式副本。
      if (action === '接入 导入原文') 核验原文(c,result);
      if (action === '接入 保存版本') 精确版本(c,result.资产编号,result.版本号);
      if (action === '接入 建立章节') for (const ch of result.章节) 校验章节(c,ch.资产编号,ch.版本号);
      return { ...result, 幂等复用: true };
    }
    const result = handler(c,request);
    c.db.prepare('INSERT INTO 请求 VALUES(?,?,?,?)').run(key, action, hash, JSON.stringify(result));
    return result;
  });
}
try {
  const result = await command();
  const ok = result.状态 !== 'blocked';
  process.stdout.write(JSON.stringify({ 成功: ok, 结果: result }, null, process.argv.includes('--json') ? 0 : 2) + '\n');
  if (!ok) process.exitCode = 1;
} catch (e) {
  process.stderr.write(JSON.stringify({ 成功: false, 错误: e.message, 错误代码: e.代码 ?? e.code }) + '\n');
  process.exitCode = 1;
}
