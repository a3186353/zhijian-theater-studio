// 仅列出能在当前生成、1080p 编码、终审和签发间原样传递的工程画幅。
export const deliverySizes = Object.freeze({
  '9:16': Object.freeze({width:1080,height:1920}),
  '16:9': Object.freeze({width:1920,height:1080}),
});
export function productionAspect(value) {
  const ratio=String(value).trim();
  if (!Object.hasOwn(deliverySizes,ratio)) throw Error('无效画幅参数 '+ratio+'。正式工作流支持 9:16 或 16:9，其他比例请先在独立工程做全链路样片，不会自动转横屏。');
  return ratio;
}
export function aspectOf(width,height) {
  return Object.keys(deliverySizes).find(k=>deliverySizes[k].width===width && deliverySizes[k].height===height);
}
