// 同一镜可拆子镜或追加版本后缀。此模块同时供浏览器、批次和静帧验收使用。
// _START / _END 专供首尾参考帧，不能另作子镜，否则会错误沿用正镜的已审结论。
export const shotSegment = (shot, fallback='') => String(shot?.seg ?? shot?.镜号 ?? shot?.段号 ?? fallback).trim();
export const isShotSegment = seg => typeof seg === 'string' && !/_(START|END)$/u.test(seg) &&
  /^EP\d+-S\d+[A-Z0-9]*(?:[-_][A-Z0-9]+)*$/u.test(seg);
