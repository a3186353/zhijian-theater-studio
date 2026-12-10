/**
 * 创作保护与极简防炸底线：
 * 1. 所有导出正则均不挂 `/g` 有状态标志，确保 `.test()` 跨调用幂等。
 * 2. 剧本端仅保留极少数真违法硬底线；视频平台易拒审极端画面词仅作分镜端不阻断提醒，自动排除否定前缀。
 * 3. 反自我阉割门禁仅扫现役规则文档，防规则退回宽泛道德说教。
 */

import { collectUniqueMatches } from './存储.mjs';

export const ABSTRACT_MORAL_CENSOR_RE =
  /(?:严禁|禁止|禁写|禁拍|禁用|不得|切忌|忌写)[^。\n；;]{0,16}(?:低俗擦边|擦边|性感|诱惑|色气|媚眼|直拍穿刺血腥|黏腻液体音|全身腿部福利镜)|直男刹车|禁低俗擦边|禁擦边|禁性感|禁诱惑|禁色气|禁暴力|禁血腥(?!红闪)/u;

export const CONCRETE_VISUAL_DEADLINE_RE =
  /(?:露点|露乳|全裸出镜|裸露隐私|下体裸露|偷拍裙底|裙底风光|恶俗怼胸|恶俗怼臀|怼裆(?:特写)?|直怼胸口沟壑|直怼裆部|鲜红人血|人血喷溅|人血狂飙|动脉喷血|满脸鲜红人血|开膛破肚|肠穿肚烂|内脏(?:流出|外露)|脑浆迸裂|分尸肢解)/u;

export const CONCRETE_TEXT_DEADLINE_RE =
  /(?:肉蒲团|嫖娼|卖淫|未成年人?(?:色情|性侵|猥亵|援交)|幼女(?:诱惑|猥亵)|校园凌辱裸拍)/u;

const NEGATION_PREFIX_RE = /(?:(?:绝无|绝不|严禁|禁止|不得|切忌|避免|勿现|无现实|不含|没有|并非)[^，。；;！？!\n（）()]{0,6}|(?:非|禁|无|不(?!由|断|顾|停|住|绝|歇|朽|凡|堪))[^，。；;！？!\n（）()]{0,3})$/u;

function collectPositiveMatches(text, regex) {
  const src = String(text ?? '');
  if (!src) return [];
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const hits = new Set();
  for (const m of src.matchAll(re)) {
    const idx = m.index ?? 0;
    const prefix = src.slice(Math.max(0, idx - 12), idx);
    if (NEGATION_PREFIX_RE.test(prefix)) continue;
    hits.add(m[0]);
  }
  return [...hits];
}

export function scanAbstractMoralCensorship(text) {
  return collectUniqueMatches(text, ABSTRACT_MORAL_CENSOR_RE);
}

export function scanConcreteVisualDeadlines(text) {
  return collectPositiveMatches(text, CONCRETE_VISUAL_DEADLINE_RE);
}

export function scanConcreteTextDeadlines(text) {
  return collectPositiveMatches(text, CONCRETE_TEXT_DEADLINE_RE);
}
