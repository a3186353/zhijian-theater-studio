/** 无损TXT分章：所有定位绑定原字节，正文不清洗、不改换行或猜测编码。 */
import { createHash } from 'node:crypto';
import { 工作室错误 } from './存储.mjs';

const SHA = 字节 => createHash('sha256').update(字节).digest('hex');
const 数码 = '[0-9０-９〇零一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟]';
const 空白 = '[ \\t\\u3000]';
// 感叹号和问号仅用于章回节标记与题名之间有明确空白的标题。
const 章节标题 = new RegExp(
  `^第${空白}*${数码}{1,20}${空白}*[章回节](?:[^。！？!?]{0,100}|(?=${空白}+[^\\s。！？!?])[^。！？!?]{1,99}[！？!?])$`, 'u',
);
const 卷标题 = new RegExp(`^第${空白}*${数码}{1,20}${空白}*卷(?:[^。！？!?]{0,100})$`, 'u');
const 别名 = new Map([
  ['utf8', 'utf-8'], ['utf-8', 'utf-8'], ['utf16le', 'utf-16le'], ['utf-16le', 'utf-16le'],
  ['utf16be', 'utf-16be'], ['utf-16be', 'utf-16be'], ['gb18030', 'gb18030'],
]);
const 报错 = (代码, 消息, 上下文 = {}) => new 工作室错误(代码, 消息, { 上下文 });
export const 最大小说索引字节 = 32 * 1024 * 1024;
export function 检查小说索引预算(字节数) {
  if (字节数 > 最大小说索引字节) throw new 工作室错误('原文索引规模超限', '完整索引超过32MiB工程上限；未写入、截断或漏掉任何片段。', {
    建议: '请检查输入文件和手工分章边界。',
  });
  return 字节数;
}
export function 创建小说索引预算(索引, { 动态章节数 = false } = {}) {
  // 只序列化固定外壳；合法手工行数组逐值计量，避免先造完整大数组JSON。
  const 手工行 = 索引.分章规则?.章节起始行;
  const 外壳 = { ...索引, 片段: [], ...(动态章节数 ? { 章节数: 0 } : {}) };
  if (Array.isArray(手工行)) 外壳.分章规则 = { ...索引.分章规则, 章节起始行: [] };
  let 字节数 = 检查小说索引预算(Buffer.byteLength(JSON.stringify(外壳)) + 1);
  if (Array.isArray(手工行)) for (let 序 = 0; 序 < 手工行.length; 序++) {
    字节数 = 检查小说索引预算(字节数 + Buffer.byteLength(JSON.stringify(手工行[序])) + (序 ? 1 : 0));
  }
  let 片段数 = 0, 章节数 = 0;
  return 片段 => {
    let 增量 = Buffer.byteLength(JSON.stringify(片段)) + (片段数 ? 1 : 0);
    if (动态章节数 && 片段.类型 === '章节') {
      增量 += String(章节数 + 1).length - String(章节数).length;
      章节数++;
    }
    字节数 = 检查小说索引预算(字节数 + 增量);
    片段数++;
    return 字节数;
  };
}

function 选编码(字节, 选项) {
  if ((字节[0] === 0xff && 字节[1] === 0xfe && 字节[2] === 0 && 字节[3] === 0)
      || (字节[0] === 0 && 字节[1] === 0 && 字节[2] === 0xfe && 字节[3] === 0xff)) throw 报错('原文编码不支持', '检测到UTF-32 BOM，不能误当UTF-16接入。');
  if (选项.编码 !== undefined && typeof 选项.编码 !== 'string') throw 报错('原文编码无效', '编码必须是明确支持的字符串。');
  const 指定 = 选项.编码 === undefined ? null : 别名.get(选项.编码.toLowerCase());
  if (选项.编码 !== undefined && !指定) throw 报错('原文编码不支持', '仅支持utf-8、utf-16le、utf-16be和显式gb18030。');
  const BOM = 字节[0] === 0xef && 字节[1] === 0xbb && 字节[2] === 0xbf ? 'utf-8'
    : 字节[0] === 0xff && 字节[1] === 0xfe ? 'utf-16le'
      : 字节[0] === 0xfe && 字节[1] === 0xff ? 'utf-16be' : null;
  if (BOM && 指定 && BOM !== 指定) throw 报错('原文编码与BOM冲突', '显式编码与原文件BOM不一致，不能猜测转换。', { 编码: 指定, BOM });
  return 指定 ?? BOM ?? 'utf-8';
}
function 新解码器(编码) {
  try { return new TextDecoder(编码, { fatal: true, ignoreBOM: true }); }
  catch { throw 报错('原文编码不可用', '当前Node运行时不支持所选编码。', { 编码 }); }
}
function 单元读取(字节, 编码) {
  return 编码.startsWith('utf-16')
    ? 编码 === 'utf-16le' ? 位置 => 字节.readUInt16LE(位置) : 位置 => 字节.readUInt16BE(位置)
    : 位置 => 字节[位置];
}
function 验证并计行(字节, 编码) {
  const 宽度 = 编码.startsWith('utf-16') ? 2 : 1;
  if (宽度 === 2 && 字节.length % 2) throw 报错('原文编码字节不完整', 'UTF-16原文字节数必须为偶数。');
  const 解码器 = 新解码器(编码), 单元 = 单元读取(字节, 编码);
  let 行数 = 0, 起始 = 0, 位置 = 0;
  try {
    // 第一遍完整fatal验证并计实际行；不保留全文字符串或行对象。
    for (let 块 = 0; 块 < 字节.length; 块 += 64 * 1024) {
      const 末 = Math.min(块 + 64 * 1024, 字节.length);
      解码器.decode(字节.subarray(块, 末), { stream: true });
      for (; 位置 < 末; 位置 += 宽度) {
        const 值 = 单元(位置);
        if (值 !== 10 && 值 !== 13) continue;
        if (值 === 13 && 位置 + 宽度 < 字节.length && 单元(位置 + 宽度) === 10) 位置 += 宽度;
        行数++;
        起始 = 位置 + 宽度;
      }
    }
    解码器.decode();
  } catch { throw 报错('原文解码失败', '原文字节不符合所选编码；未进行替换、清洗或继续分章。', { 编码 }); }
  return 行数 + (起始 < 字节.length ? 1 : 0);
}
function* 逐行范围(字节, 编码) {
  const 宽度 = 编码.startsWith('utf-16') ? 2 : 1, 单元 = 单元读取(字节, 编码);
  let 起始 = 0, 行号 = 0;
  for (let 位置 = 0; 位置 < 字节.length; 位置 += 宽度) {
    const 值 = 单元(位置);
    if (值 !== 10 && 值 !== 13) continue;
    const 正文结束 = 位置;
    if (值 === 13 && 位置 + 宽度 < 字节.length && 单元(位置 + 宽度) === 10) 位置 += 宽度;
    yield { 起始字节: 起始, 正文结束, 行号: ++行号 };
    起始 = 位置 + 宽度;
  }
  if (起始 < 字节.length) yield { 起始字节: 起始, 正文结束: 字节.length, 行号: ++行号 };
}
function 取模式(行数, 选项) {
  const 模式 = 选项.模式 ?? '自动';
  if (!['自动', '手工'].includes(模式)) throw 报错('分章模式不支持', '分章模式只能为自动或手工。');
  if (模式 === '自动' && 选项.章节起始行 !== undefined) throw 报错('分章参数冲突', '章节起始行仅供手工模式使用，不能静默覆盖自动规则。');
  if (模式 === '手工') {
    const 起始行 = 选项.章节起始行;
    if (!Array.isArray(起始行) || !起始行.length) {
      throw 报错('手工分章边界无效', '必须提供非空、严格递增、无重复且位于实际行范围内的章节起始行。');
    }
    for (let 序 = 0; 序 < 起始行.length; 序++) {
      const 值 = 起始行[序];
      if (!Number.isSafeInteger(值) || 值 < 1 || 值 > 行数 || (序 > 0 && 值 <= 起始行[序 - 1])) {
        throw 报错('手工分章边界无效', '必须提供非空、严格递增、无重复且位于实际行范围内的章节起始行。');
      }
    }
  }
  return 模式;
}

export function 分章原文(字节, 选项 = {}, 索引骨架 = 数据 => 数据) {
  if (!Buffer.isBuffer(字节) || !字节.length) throw 报错('原文字节无效', '原文必须是非空Buffer；调用方不得先转成字符串。');
  if (!选项 || typeof 选项 !== 'object' || Array.isArray(选项) || Object.keys(选项).some(键 => !['编码', '模式', '章节起始行'].includes(键))) throw 报错('分章选项无效', '分章选项只能包含编码、模式和章节起始行。');
  const 编码 = 选编码(字节, 选项), 行数 = 验证并计行(字节, 编码), 模式 = 取模式(行数, 选项);
  // 固定64位ASCII仅用于精确长度预算，绝不进入返回值或最终索引。
  const 计量 = 创建小说索引预算(索引骨架({ 编码, 片段: [], 章节数: 0, 原文SHA256: '0'.repeat(64), 字节数: 字节.length }), { 动态章节数: true });
  const 解码器 = 新解码器(编码), 片段 = [];
  let 待封口 = null, 手工游标 = 0, 章节数 = 0;
  const 加片段 = (项, 结束字节, 结束行) => {
    const 段 = { 序号: 片段.length + 1, 类型: 项.类型, 标题: 项.标题, 起始字节: 项.起始字节, 结束字节, 起始行: 项.行号, 结束行, SHA256: '0'.repeat(64) };
    计量(段);
    段.SHA256 = SHA(字节.subarray(项.起始字节, 结束字节));
    片段.push(段);
    if (段.类型 === '章节') 章节数++;
  };
  for (const 行 of 逐行范围(字节, 编码)) {
    if (模式 === '手工' && 行.行号 !== 选项.章节起始行[手工游标]) continue;
    let 标题;
    try { 标题 = 解码器.decode(字节.subarray(行.起始字节, 行.正文结束)); }
    catch { throw 报错('原文解码失败', '原文字节不符合所选编码；未进行替换、清洗或继续分章。', { 编码 }); }
    if (行.行号 === 1) 标题 = 标题.replace(/^\uFEFF/, '');
    标题 = 标题.trim();
    const 类型 = 模式 === '手工' || 章节标题.test(标题) ? '章节' : 卷标题.test(标题) ? '包装' : null;
    if (!类型) continue;
    if (待封口) 加片段(待封口, 行.起始字节, 行.行号 - 1);
    else if (行.起始字节 > 0) 加片段({ 起始字节: 0, 行号: 1, 类型: '包装', 标题: '原文包装' }, 行.起始字节, 行.行号 - 1);
    待封口 = { 起始字节: 行.起始字节, 行号: 行.行号, 类型, 标题 };
    if (模式 === '手工') 手工游标++;
  }
  加片段(待封口 ?? { 起始字节: 0, 行号: 1, 类型: '包装', 标题: '原文包装' }, 字节.length, 行数);
  return { 编码, 片段, 章节数, 原文SHA256: SHA(字节), 字节数: 字节.length };
}
