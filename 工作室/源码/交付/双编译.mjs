import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { 识别媒体文件 } from './媒体头.mjs';
import { 压缩包 } from './ZIP.mjs';
import { 统计提示词分段预算, 格式化分段超限明细 } from '../镜头正文.mjs';

let 默认策略 = { 目标长度上限: 4500, 本地长度上限: 5000 };
try { 默认策略 = JSON.parse(readFileSync(new URL('../../../配置/提示词策略.json', import.meta.url), 'utf8')); } catch {}

const 映射 = JSON.parse(readFileSync(new URL('./画布映射.json', import.meta.url), 'utf8'));
const 摘要 = s => createHash('sha256').update(s).digest('hex');
const JSON条目 = (路径, 值) => ({ 路径, 内容: Buffer.from(JSON.stringify(值, null, 2) + '\n') });
const 标签表达式 = /@(?:图片|视频|音频)[a-zA-Z0-9_-]+/gu;
const 其他入口图签 = /\{\{ref\b[^}\r\n]*\}{0,2}|@\[node:[^\]\r\n]*\]?/gu;

function 画布参数(镜, 绑定) {
  const p = 镜.参数;
  if (p.提交状态 !== '已核未提交') return { 原因: '本镜版本没有已核未提交的记录' };
  if (!['模型', '输入模式', '画幅比例'].every(k => p[k] === 映射[k])) return { 原因: '该模型、模式或画幅没有站点原生字段映射' };
  if (p.清晰度 !== 映射.清晰度) return { 原因: p.清晰度 == null
    ? '本镜未注明清晰度，无法核对站点原生字段映射'
    : '清晰度 ' + p.清晰度 + ' 没有经回导核对的站点原生字段映射' };
  if (!Number.isInteger(p.目标时长秒) || p.目标时长秒 <= 0 || p.目标时长秒 > 30) return { 原因: '目标时长超出本地配置范围' };
  if (绑定.length > 9 || 绑定.some(r => !r.节点ID)) return { 原因: '该站点配置节点仅接收最多九张 PNG、JPEG 或静态 WebP 图' };
  const 标签 = new Map(绑定.map(r => [r.输入标签, r.节点ID]));
  const composerContent = 镜.正文.replace(标签表达式, k => `@[node:${标签.get(k)}]`);
  const budget = 统计提示词分段预算(composerContent, 默认策略);
  if (budget.状态 !== 'ready') return { 原因: 格式化分段超限明细(budget, 镜.资产编号 + ' 绑定后的正文') };
  return { 原生: { ...映射.原生字段, composerContent, seconds: String(p.目标时长秒), count: 1, videoCount: '1' } };
}

/** 调用方按当前项目解析采用版本和附件。本函数生成两个离线 ZIP，不改变项目状态。 */
export function 编译双包({ 项目编号, 项目UUID, 镜头, 构建时间UTC }) {
  if (!Array.isArray(镜头) || !镜头.length) throw new Error('至少选择一个采用的镜头版本。');
  if (new Set(镜头.map(m => m.资产编号)).size !== 镜头.length) throw new Error('一次交付中同一镜头只能选一次。');
  // 画布身份绑定本次镜头快照；同一构建重复预演会得到相同字节。
  const key = 摘要(JSON.stringify([项目UUID || 项目编号, 镜头.map(m => [m.资产编号, m.清单SHA256])]));
  const uuid = [key.slice(0, 8), key.slice(8, 12), '8' + key.slice(13, 16), '8' + key.slice(17, 20), key.slice(20, 32)].join('-');
  const files = [], nodes = [], connections = [], 任务镜头 = [], 资源表 = new Map(), 画布镜头 = [];
  for (const [i, 镜] of 镜头.entries()) {
    if (typeof 镜.正文 !== 'string' || !镜.正文.trim()) throw new Error('采用的镜头正文为空。');
    const y = i * 760;
    const groupId = 'group-' + 镜.资产编号;
    const 绑定 = [], 各类计数 = new Map();
    nodes.push({ id: groupId, type: 'group', title: 镜.资产编号, position: { x: 0, y }, width: 1800, height: 720, metadata: {} });
    for (const [j, ref] of 镜.参考.entries()) {
      let r = 资源表.get(ref.SHA256);
      if (!r) {
        if (!/^[0-9a-f]{64}$/.test(ref.SHA256)) throw new Error('引用的采用版本缺少附件摘要。');
        const 媒体 = ref.媒体头 ?? 识别媒体文件(ref.来源绝对路径);
        const 图片 = ['image/png', 'image/webp', 'image/jpeg'].includes(媒体.MIME);
        const 名称 = ref.SHA256 + 媒体.扩展名;
        const 画布路径 = 图片 ? `projects/${uuid}/files/${名称}` : 'protected/resources/' + 名称;
        r = { 媒体, 图片, 画布路径, 接口路径: 'resources/' + 名称, storageKey: 'image:' + uuid + ':' + ref.SHA256,
          条目: { 来源绝对路径: ref.来源绝对路径, SHA256: ref.SHA256, 字节: ref.字节 } };
        资源表.set(ref.SHA256, r);
        if (图片) files.push({ storageKey: r.storageKey, path: 画布路径, mimeType: 媒体.MIME, bytes: ref.字节 });
      }
      const 序号 = (各类计数.get(r.媒体.类别) || 0) + 1;
      各类计数.set(r.媒体.类别, 序号);
      const 标签 = ref.输入标签 || '@' + r.媒体.类别 + 序号;
      const 节点ID = r.图片 ? `image-${镜.资产编号}-${j + 1}` : null;
      if (节点ID) {
        nodes.push({ id: 节点ID, type: 'image', title: 'ref_' + ref.SHA256.slice(0, 16) + '_original',
          position: { x: 24 + (j % 3) * 200, y: y + 50 + Math.floor(j / 3) * 200 }, width: 180, height: 160,
          metadata: { content: 'data:,', storageKey: r.storageKey, status: 'success', bytes: ref.字节,
            mimeType: r.媒体.MIME, naturalWidth: r.媒体.宽, naturalHeight: r.媒体.高, images: [], groupId } });
      }
      绑定.push({ 资产编号: ref.资产编号, 版本号: ref.版本号, 相对路径: ref.相对路径, 职责: ref.职责,
        输入标签: 标签, SHA256: ref.SHA256, 字节: ref.字节, MIME: r.媒体.MIME, 节点ID });
    }
    const labels = 绑定.map(r => r.输入标签);
    const duplicated = labels.find((label, index) => labels.indexOf(label) !== index);
    if (duplicated) throw Error(镜.资产编号 + ' 的参考图签 ' + duplicated + ' 在槽 ' + (labels.indexOf(duplicated) + 1)
      + ' 与槽 ' + (labels.lastIndexOf(duplicated) + 1) + ' 重复。');
    const other = (镜.正文.match(其他入口图签) ?? [])[0];
    if (other) {
      const number = /^\{\{ref[ \t]+(\d+)\b/u.exec(other)?.[1];
      throw Error(镜.资产编号 + ' 正文含另一入口图签 ' + other + (number ? '（声明槽 ' + number + '）' : '') + '，双包中无对应槽。');
    }
    const unbound = (镜.正文.match(标签表达式) ?? []).find(label => !labels.includes(label));
    if (unbound) throw Error(镜.资产编号 + ' 正文含未绑定图签 ' + unbound + '，双包中无对应槽。');
    const { 原生, 原因 } = 画布参数({ ...镜, 参数: 镜.参数 || {} }, 绑定);
    const type = 原生 ? 'config' : 'text';
    const id = type + '-' + 镜.资产编号;
    const 公共 = { 镜头编号: 镜.资产编号, 版本号: 镜.版本号, 清单SHA256: 镜.清单SHA256, 正文: 镜.正文,
      ...(镜.归属 !== undefined ? { 归属: 镜.归属 } : {}),
      参数: 镜.参数, 状态: 原生 ? '本地配置' : '文字交接', ...(原因 ? { 原因 } : {}) };
    const 参考 = 路径字段 => 绑定.map(({ 节点ID, ...ref }) => ({ ...ref, 包内路径: 资源表.get(ref.SHA256)[路径字段] }));
    任务镜头.push({ ...公共, 参考: 参考('接口路径') });
    画布镜头.push({ ...公共, 节点ID: id, 参考: 参考('画布路径') });
    nodes.push({ id, type, title: 镜.资产编号 + '｜' + 公共.状态, position: { x: 660, y: y + 50 }, width: 1060, height: 600,
      metadata: { groupId, status: 'idle', ...(原生 ? { content: '', ...原生 } : { content: 镜.正文, fontSize: 16 }) } });
    if (原生) for (const r of 绑定) connections.push({ id: 'edge-' + r.节点ID, fromNodeId: r.节点ID, toNodeId: id });
  }
  const project = { id: uuid, title: 项目编号 + ' 分镜交付', createdAt: 构建时间UTC, updatedAt: 构建时间UTC,
    chatSessions: [], activeChatId: null, backgroundMode: 'lines', showImageInfo: true, viewport: { x: 0, y: 0, k: 0.5 }, nodes, connections };
  const 画布 = [JSON条目('projects.json', { app: 'infinite-canvas', version: 3, exportedAt: 构建时间UTC, projects: [{ project, files }] }),
    JSON条目('镜头映射.json', { 项目编号, 镜头: 画布镜头 })];
  const 接口 = [JSON条目('任务模板.json', { 格式版本: 1, 项目编号, 项目UUID, 构建时间UTC, 可提交: false, 镜头: 任务镜头 })];
  for (const r of 资源表.values()) {
    画布.push({ 路径: r.画布路径, ...r.条目 });
    接口.push({ 路径: r.接口路径, ...r.条目 });
  }
  return { 文件: [
    { 文件: '画布压缩包.zip', 内容: 压缩包(画布) },
    { 文件: '接口任务包.zip', 内容: 压缩包(接口) }
  ] };
}
