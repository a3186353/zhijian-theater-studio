import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { 本地路径, SHA, 发布文件组, 文字 } from './存储.mjs';
import { 当前引用 } from './资产.mjs';
import { 编译双包 } from './交付/双编译.mjs';
import { 识别媒体文件 } from './交付/媒体头.mjs';
import { 核正文图签 } from './交付/正文图签.mjs';
import { 整理镜头正文, 统计提示词分段预算, 格式化分段超限明细 } from './镜头正文.mjs';

const policy = JSON.parse(readFileSync(new URL('../../配置/提示词策略.json', import.meta.url), 'utf8'));
export function 镜头输入(ctx, r, seen = new Map()) {
  const shot = 当前引用(ctx, r.资产编号, r.版本号, seen);
  if (shot.body.type !== 'SHOT') throw Error('需要已采用的 SHOT 资产。');
  const { data, refs } = shot.body;
  const { 正文: body, 参数: parameters } = 整理镜头正文(data);
  if (parameters.提交状态 === '已核未提交' && !parameters.提交依据?.trim()) parameters.提交状态 = '未知';
  const references = [], sources = [];
  for (const ref of refs) {
    if (ref.file === undefined && ref.输入标签 === undefined) {
      sources.push({ 资产编号: ref.asset_id, 版本号: ref.version, 职责: ref.role });
      continue;
    }
    const snap = seen.get(ref.asset_id + '@' + ref.version);
    const files = Object.keys(snap.files).filter(p => p !== 'asset.json');
    if (ref.file && !files.includes(ref.file)) throw Error('明确选择的参考附件不存在：' + ref.file);
    // 同一版本可附来源说明等材料；每镜只投喂明确选定的媒体。
    const media = ref.file ? [ref.file] : files.filter(p => /\.(?:png|jpe?g|webp|gif|bmp|mp4|mov|webm|wav|mp3|ogg|flac|m4a)$/iu.test(p));
    if (media.length !== 1) throw Error('请用 refs[].file 精确选择本镜所用附件。');
    for (const p of media) {
      const item = snap.files[p];
      const source = 本地路径(snap.dir, p);
      文字(ref.role, '媒体参考职责 refs[].role');
      let mediaHeader;
      if (ref.输入标签 !== undefined) {
        mediaHeader = 识别媒体文件(source);
        const type = mediaHeader.类别;
        if (!['图片','视频','音频'].includes(type) || !new RegExp('^@' + type + '[A-Za-z0-9_-]+$').test(ref.输入标签))
          throw Error('输入标签须匹配实际附件类型，例如 @图片A。');
      }
      references.push({ 资产编号: ref.asset_id, 版本号: ref.version, 职责: ref.role ?? '', 输入标签: ref.输入标签,
        相对路径: p, 来源绝对路径: source, 字节: item.size, SHA256: item.sha256, 媒体头: mediaHeader });
    }
  }
  return { 资产编号: r.资产编号, 版本号: r.版本号, 冻结正文路径: 本地路径(shot.dir, 'asset.json'), 清单SHA256: shot.清单SHA256, 正文: body, 参数: parameters, 参考: references, 来源依据: sources };
}
function 校验正文(shot) {
  const report = 统计提示词分段预算(shot.正文, policy);
  return { 完整提示词: shot.正文, ...report };
}
export function 提示词(ctx, r, 预演) {
  const shot = 镜头输入(ctx, r);
  const result = 校验正文(shot);
  if (预演) return result;
  if (result.状态 !== 'ready') throw Error(格式化分段超限明细(result, '正文') + '\n可用「编译 预演」查看完整内容与逐段预算。');
  const dir = '生产过程/提示词/' + shot.资产编号 + '/' + shot.版本号;
  发布文件组(ctx.dir, dir, [{ 名称: '提示词.txt', 内容: Buffer.from(shot.正文) }], { 本次新目录: ctx.本次新目录 });
  return { ...result, 相对路径: dir + '/提示词.txt', 来源清单SHA256: shot.清单SHA256 };
}
function 选择镜头(ctx, selection) {
  if (!Array.isArray(selection) || !selection.length) throw Error('请明确选择要交付的镜头版本。');
  const seen = new Map();
  const shots = selection.map(item => 镜头输入(ctx, item, seen));
  const ownership = shots.map(shot => {
    const sources = shot.来源依据;
    const episodes = sources.filter(ref => ref.资产编号.startsWith(ctx.id + '-EP-'));
    const sequences = sources.filter(ref => ref.资产编号.startsWith(ctx.id + '-SC-'));
    if (episodes.length !== 1 || sequences.length !== 1) return null;
    const key = ref => ref.资产编号 + '@' + ref.版本号;
    return { 集: key(episodes[0]), 段: key(sequences[0]) };
  });
  if (new Set(ownership.filter(Boolean).map(item => JSON.stringify(item))).size > 1) {
    for (const [i, shot] of shots.entries()) shot.归属 = ownership[i];
  }
  return shots;
}

// 独立工作区中的普通文档和原始附件。下游画布可按需另行接线。
export function Toonflow文件夹(ctx, r) {
  const shots = 选择镜头(ctx, r.镜头);
  const entries = [];
  const media = new Map();
  const guide = ['# ' + ctx.id + ' 镜头交接', '', '镜头文档保存导演定稿正文。以下参数和参考顺序供画布接线时取用。'];
  const checks = shots.map(shot => ({ shot, report: 校验正文(shot) }));
  const blocked = checks.filter(item => item.report.状态 !== 'ready');
  if (blocked.length) {
    const batchSummary = shots.length > 1
      ? ['整批分镜逐镜长度汇总：', ...checks.map(({ shot, report }) =>
          `- ${shot.资产编号}：${report.长度.正文UTF16} 字（目标 ≤ ${report.长度.目标上限}，${report.超出上限 > 0 ? '超本地上限 +' + report.超出上限 + ' 字' : report.超出目标 > 0 ? '超目标 +' + report.超出目标 + ' 字' : '合规'}）`)].join('\n') + '\n\n'
      : '';
    throw Error(batchSummary + blocked.map(({ shot, report }) => 格式化分段超限明细(report, shot.资产编号 + ' 的正文')).join('\n\n'));
  }
  for (const [index, shot] of shots.entries()) {
    const order = String(index + 1).padStart(2, '0');
    const promptPath = '镜头/' + order + '-' + shot.资产编号 + '.md';
    entries.push({ 名称: promptPath, 内容: Buffer.from(shot.正文) });
    guide.push('', '## ' + order + ' · ' + shot.资产编号 + ' @ ' + shot.版本号, '', '[导演定稿正文](' + promptPath + ')');
    if (shot.归属 !== undefined) guide.push('', shot.归属
      ? '归属　集 ' + shot.归属.集 + ' · 段 ' + shot.归属.段 : '集、段归属待核。');
    for (const source of shot.来源依据)
      guide.push('', '制作依据　' + source.资产编号 + ' @ ' + source.版本号 + (source.职责 ? ' · ' + source.职责 : ''));
    if (Object.keys(shot.参数).length) guide.push('', '```json', JSON.stringify(shot.参数, null, 2), '```');
    const counts = new Map(), labels = new Set();
    if (!shot.参考.length) guide.push('', '本镜没有外部参考附件。');
    for (const ref of shot.参考) {
      const kind = (ref.媒体头 ?? 识别媒体文件(ref.来源绝对路径)).类别;
      const number = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, number);
      const label = ref.输入标签 ?? '@' + kind + number;
      if (labels.has(label)) throw Error(shot.资产编号 + ' 的参考标签重复：' + label);
      labels.add(label);
      const file = '参考/' + ref.资产编号 + '/' + ref.版本号 + '/' + ref.相对路径.replaceAll('\\', '/');
      media.set(file, { 名称: file, 来源: ref.来源绝对路径, 来源SHA256: ref.SHA256 });
      const link = file.replaceAll('%', '%25').replaceAll('#', '%23');
      guide.push('', '- ' + label + ' · ' + ref.职责 + ' · ' + ref.资产编号 + ' @ ' + ref.版本号 + ' · [附件](<' + link + '>)');
    }
    const [issue] = 核正文图签(shot.正文, promptPath, shot.参考.length, { 交付标签: labels });
    if (issue) throw Error(issue.来源 + ' 第 ' + issue.行 + ' 行：' + issue.图签 + '，' + issue.原因 + '。');
  }
  entries.push({ 名称: '交接.md', 内容: Buffer.from(guide.join('\n') + '\n') });
  const key = SHA(JSON.stringify([ctx.uuid, shots.map(s => [s.资产编号, s.清单SHA256])])).slice(0, 24);
  const dir = '交付/Toonflow/' + key;
  const files = 发布文件组(ctx.dir, dir, [...entries, ...media.values()], { 本次新目录: ctx.本次新目录 });
  return { 相对目录: dir, 文件: files };
}

export function 双编译(ctx, r, 预演) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(r.构建时间UTC) || !Number.isFinite(Date.parse(r.构建时间UTC)))
    throw Error('构建时间UTC 需要显式 ISO UTC 时间，例如 2026-01-01T00:00:00Z。');
  const shots = 选择镜头(ctx, r.镜头);
  const { 文件 } = 编译双包({ 项目编号: ctx.id, 项目UUID: ctx.uuid, 镜头: shots, 构建时间UTC: r.构建时间UTC });
  if (预演) {
    const planned = 文件.map(({ 文件: 名称, 内容 }) => {
      const hash = createHash('sha256');
      let 字节 = 0;
      for (const block of 内容) { hash.update(block); 字节 += block.length; }
      return { 文件: 名称, 字节, SHA256: hash.digest('hex') };
    });
    return { 文件: planned };
  }
  const key = SHA(JSON.stringify([ctx.uuid, r.构建时间UTC, shots.map(x => x.清单SHA256)])).slice(0, 24);
  const dir = '交付/' + key;
  const files = 发布文件组(ctx.dir, dir, 文件.map(x => ({ 名称: x.文件, 内容: x.内容 })), { 本次新目录: ctx.本次新目录 });
  return { 相对目录: dir, 文件: files };
}
