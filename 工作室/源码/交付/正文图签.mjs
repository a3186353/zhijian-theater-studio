export const 图签表达式 = /\{\{ref\b[^}\r\n]*\}{0,2}|@(?:图片|视频|音频)[A-Za-z0-9_-]+|@\[node:[^\]\r\n]*\]?/gu;

// 原生图签按总槽序编号。文件夹正文还可使用交接单里绑定的交付标签。
export function 核正文图签(text, 来源, 槽数, { 交付标签, 上游槽位 } = {}) {
  return [...text.matchAll(图签表达式)].flatMap(({ 0: 图签, index }) => {
    if (交付标签?.has(图签)) return [];
    const number = /^(?:\{\{ref[ \t]+|@(?:图片|视频|音频))(\d+)\b/u.exec(图签)?.[1];
    const 槽位 = number === undefined ? null : Number(number);
    if (槽位 >= 1 && 槽位 <= 槽数 && 图签 === '{{ref ' + 槽位 + '}}') return [];
    return [{ 图签, 来源, 行: text.slice(0, index).split('\n').length, 槽位,
      ...(上游槽位 ? { 上游槽位 } : {}),
      原因: 图签.startsWith('{{') ? '原生图签找不到对应槽'
        : 交付标签 && !图签.startsWith('@[node:') ? '未绑定的参考标签' : '当前入口无法解析该标签' }];
  });
}
