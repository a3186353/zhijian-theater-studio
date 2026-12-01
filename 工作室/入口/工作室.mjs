#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { 本地路径, SHA, 读JSON, 文字 } from '../源码/存储.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 采用版本, 项目状态, 登记, 保存, 精确版本 } from '../源码/资产.mjs';
import { 导入, 核验原文, 选章, 校验章节, 导出分章 } from '../源码/原文.mjs';
import { 提示词, Toonflow文件夹, 双编译 } from '../源码/镜头.mjs';
import { 核对Toonflow读回 } from '../源码/Toonflow读回.mjs';
import { 同步检查 } from '../源码/同步检查.mjs';
import { 分场试写输入 } from '../源码/分场试写.mjs';
import { 生成备稿包, 同步设定入库 } from '../源码/编剧备稿.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const actions = {
  '编剧 试写输入': [false, '模型 选段 专属约束', 分场试写输入],
  '编剧 备稿包': [false, '章 上集 角色 输出', 生成备稿包],
  '接入 原文预演': [false, '来源相对路径 原文SHA256 编码 模式 章节起始行', (c,r) => 导入(c,r,true)],
  '接入 导入原文': [true, '来源相对路径 原文SHA256 编码 模式 章节起始行', (c,r) => 导入(c,r,false)],
  '接入 核验原文': [false, '导入编号', 核验原文],
  '接入 建立章节': [true, '导入编号 片段序号 章节范围 自动采用 采用依据', 选章],
  '接入 导出分章': [false, '导入编号 输出目录', 导出分章],
  '接入 同步设定': [true, '条目', 同步设定入库],
  '接入 登记资产': [true, '类型 标题 原因', 登记],
  '接入 保存版本': [true, '资产编号 版本号 原因 资产正文对象 来源资产JSON路径 文件', 保存],
  '质检 采用': [true, '资产编号 版本号 依据', 采用版本],
  '质检 Toonflow读回': [false, '交接 读回', 核对Toonflow读回],
  '编译 预演': [false, '资产编号 版本号', (c,r) => 提示词(c,r,true)],
  '编译 提示词': [true, '资产编号 版本号', (c,r) => 提示词(c,r,false)],
  '编译 Toonflow文件夹': [true, '镜头', Toonflow文件夹],
  '编译 交付预演': [false, '镜头 构建时间UTC', (c,r) => 双编译(c,r,true)],
  '编译 双编译': [true, '镜头 构建时间UTC', (c,r) => 双编译(c,r,false)]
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
  const strings = ['项目','请求','名称','幂等键','资产','版本','工作区','OiiOii目录','导入','输出','章','上集','角色'];
  const flags = ['帮助','help','json','check','offline'];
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
    '编剧 备稿包': ['请求','章','上集','角色','输出'],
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
      if (values.输出 !== undefined) request.输出 = values.输出;
    } else {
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
      if (action.startsWith('编译 ')) return { ...handler(c,request), 幂等复用: true };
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
