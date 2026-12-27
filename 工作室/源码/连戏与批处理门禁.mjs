import fs from 'node:fs';
import { rawTableCells } from './卡片表格.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const NATURAL_COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** 自然数值排序比较器：保证 S1 < S2 < S10、EP2 < EP10 < EP30、MEDIA-999 < MEDIA-1000。 */
export function naturalCompare(a, b) {
  return NATURAL_COLLATOR.compare(String(a ?? ''), String(b ?? ''));
}

/** 资产编号排序比较器：按 (类型, 整数尾号) 自然递增，消除 999 -> 1000 字典序倒挂。 */
export function compareAssetIds(aId, bId) {
  const ma = String(aId ?? '').match(/^([A-Z0-9_-]+)-([A-Z]+)-(\d+)$/iu);
  const mb = String(bId ?? '').match(/^([A-Z0-9_-]+)-([A-Z]+)-(\d+)$/iu);
  if (ma && mb) {
    const pCmp = naturalCompare(ma[1], mb[1]);
    if (pCmp !== 0) return pCmp;
    const tCmp = naturalCompare(ma[2], mb[2]);
    if (tCmp !== 0) return tCmp;
    return Number(ma[3]) - Number(mb[3]);
  }
  return naturalCompare(aId, bId);
}

const ZH_DIGIT_MAP = new Map([
  ['零', 0], ['〇', 0],
  ['一', 1], ['壹', 1],
  ['二', 2], ['贰', 2], ['两', 2],
  ['三', 3], ['叁', 3],
  ['四', 4], ['肆', 4],
  ['五', 5], ['伍', 5],
  ['六', 6], ['陆', 6],
  ['七', 7], ['柒', 7],
  ['八', 8], ['捌', 8],
  ['九', 9], ['玖', 9],
]);

const ZH_UNIT_MAP = new Map([
  ['十', 10], ['拾', 10],
  ['百', 100], ['佰', 100],
  ['千', 1000], ['仟', 1000],
]);

export const ZH_OR_ARABIC_NUM_PATTERN = '[0-9０-９〇零一二三四五六七八九十百千两壹贰叁肆伍陆柒捌玖拾佰仟]+';

/** 将阿拉伯数字（含全角）或中文数字（如 十五、二十八、一百零八）精确解析为正整数。 */
export function parseZhOrArabicInt(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw)
    .trim()
    .replace(/[０-９]/gu, ch => String(ch.codePointAt(0) - 0xff10));
  if (!s) return null;
  if (/^\d+$/u.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  }
  let total = 0;
  let section = 0;
  let curDigit = null;
  for (const ch of s) {
    if (ZH_DIGIT_MAP.has(ch)) {
      curDigit = ZH_DIGIT_MAP.get(ch);
    } else if (ZH_UNIT_MAP.has(ch)) {
      const unit = ZH_UNIT_MAP.get(ch);
      const d = curDigit === null ? (unit === 10 ? 1 : 0) : curDigit;
      section += d * unit;
      curDigit = null;
    } else {
      return null;
    }
  }
  total += section + (curDigit ?? 0);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

const NEGATED_NOT_REACHED_RE = new RegExp(
  `(?:(?:尚未|仍未|还未|未)(?:到|至|进入|达|解锁)|(?:严禁|禁止|禁|切勿|不得)(?:提前)?(?:出现|透支|写出|引入|解锁|使用)[^。；;\\n]{0,18}?)\\s*(?:第\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*章|Ch\\s*0*\\d+)|(?:第\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*章|Ch\\s*0*\\d+)\\s*(?:的)?(?:规则|道具|服装|造型|能力|设定)?(?:尚未|仍未|还未|未)(?:生效|解锁|开启|登场|出现)`,
  'giu',
);

const CH_RANGE_ARABIC_RE = /\bCh\s*0*(\d+)(?:\s*[—\-–~+＋至-]\s*(?:Ch\s*)?0*(\d+))?\b/giu;
const CH_RANGE_ZH_RE = new RegExp(
  `(?:第|卷\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*[·・.:\\-]?\\s*第?)\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章?(?:\\s*[—\\-–~+＋至]\\s*第?\\s*(${ZH_OR_ARABIC_NUM_PATTERN}))?\\s*章`,
  'gu',
);
const CH_BRACKET_RE = new RegExp(
  `[（(【\\[]\\s*(${ZH_OR_ARABIC_NUM_PATTERN})(?:\\s*[—\\-–~+＋至]\\s*(${ZH_OR_ARABIC_NUM_PATTERN}))?\\s*章\\s*[）)】\\]]`,
  'gu',
);

/** 提取文本中所有非否定句的章号区间 `[startCh, endCh]`（同时支持阿拉伯数字与中文数字章号）。 */
export function extractChapterRanges(text, { stripNegated = true } = {}) {
  const src = stripNegated ? String(text ?? '').replace(NEGATED_NOT_REACHED_RE, '') : String(text ?? '');
  const ranges = [];
  for (const m of src.matchAll(CH_RANGE_ARABIC_RE)) {
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (Number.isFinite(a) && a > 0) ranges.push([a, Number.isFinite(b) && b >= a ? b : a]);
  }
  for (const re of [CH_RANGE_ZH_RE, CH_BRACKET_RE]) {
    for (const m of src.matchAll(re)) {
      const a = parseZhOrArabicInt(m[1]);
      const b = m[2] !== undefined ? parseZhOrArabicInt(m[2]) : a;
      if (a !== null && a > 0) ranges.push([a, b !== null && b >= a ? b : a]);
    }
  }
  return ranges;
}

/** 判断文本是否引用了 `> maxCh` 的未解锁未来章节（同时覆盖第15章 / 第十五章 / Ch15）。 */
export function containsFutureChapterRef(text, maxCh) {
  if (!Number.isFinite(maxCh)) return false;
  return extractChapterRanges(text, { stripNegated: true }).some(([s, e]) => s > maxCh || e > maxCh);
}

/** 从集数标识（如 `EP1`、`EP05`、`新第 12 集`、`第十二集`）提取精确整数集号。 */
export function parseEpisodeNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const mEp = s.match(/(?:^|[^A-Za-z0-9])EP\s*0*(\d+)(?!\d)/iu);
  if (mEp) return Number(mEp[1]);
  const mZh = s.match(new RegExp(`(?:新\\s*)?第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*集`, 'u'));
  if (mZh) return parseZhOrArabicInt(mZh[1]);
  if (/^\d+$/u.test(s)) return Number(s);
  return null;
}

/**
 * 严格集号边界匹配：彻底杜绝 `--上集 EP1` 子串误命中 `EP10..EP19`、`EP2` 误命中 `EP20..EP29`。
 * 仅当 targetHint 不含任何集号数字（如「主预告」）时才按归一化全名匹配。
 */
export function matchesEpisodeBoundary(cellText, targetHint) {
  const hint = String(targetHint ?? '').trim();
  if (!hint) return false;
  const primary = String(cellText ?? '')
    .replace(/\*\*/gu, '')
    .split(/[*(（]/u)[0]
    .replace(/`[^`]*`/gu, '')
    .trim();
  if (!primary) return false;

  const targetNum = parseEpisodeNumber(hint) ?? (hint.match(/(\d+)/u) ? Number(hint.match(/(\d+)/u)[1]) : null);
  if (targetNum !== null && Number.isFinite(targetNum)) {
    const rowNum = parseEpisodeNumber(primary);
    return rowNum !== null && rowNum === targetNum;
  }
  const norm = x => x.replace(/[\s　_-]+/gu, '').toUpperCase();
  return norm(primary) === norm(hint);
}

/**
 * 分镜段号/节点按集过滤：支持 `--集 EP1`、`--集 EP05`、`--集 第10集`、`--集 10`。
 * 严格卡死数字右边界，保证 `--集 EP1` 绝不吞入 `EP10-S01`，且 `--集 EP05` 能命中 `EP5-S01`。
 */
export function matchesEpisodeFilter(seg, epField, rawFilter) {
  if (!rawFilter || !String(rawFilter).trim()) return true;
  const filterStr = String(rawFilter).trim();
  const targetEp = parseEpisodeNumber(filterStr);
  const segStr = String(seg ?? '').trim();
  const epStr = String(epField ?? '').trim();

  if (targetEp !== null) {
    const segEp = parseEpisodeNumber(segStr);
    if (segEp !== null) return segEp === targetEp;
    const fieldEp = parseEpisodeNumber(epStr);
    if (fieldEp !== null) return fieldEp === targetEp;
    return false;
  }

  const upperFilter = filterStr.toUpperCase();
  const upperSeg = segStr.toUpperCase();
  if (upperSeg === upperFilter) return true;
  if (upperSeg.startsWith(upperFilter)) {
    const nextCh = upperSeg[upperFilter.length] || '';
    return !/\d/u.test(nextCh);
  }
  return epStr.toUpperCase() === upperFilter;
}

/** 统一私域保密发声模式判定（覆盖 闭口 / 贴耳 / 内心 / 心声 / 独立 OS 标签）。 */
export function isPrivateVoiceMode(modeStr) {
  const m = String(modeStr ?? '').trim();
  if (!m) return false;
  return /闭口|贴耳|内心|心声|(?:^|[^A-Za-z])OS(?:$|[^A-Za-z])/iu.test(m);
}

const EXPLICIT_DANMAKU_SPEAKER_RE = /(?:弹幕|直播间?(?:网友|观众|水友))/u;
const LIVESTREAM_EXTRA_DANMAKU_SPEAKER_RE = /(?:网友|水友|键盘侠|黑粉|老铁)/u;

/** 检测本应写入 `> **后期公播弹幕层**` 却误写进剧本正场对白的弹幕角色。 */
export function isDanmakuSpeaker(speaker, mode, syncPolicy = {}) {
  const sp = String(speaker ?? '').trim();
  if (!sp) return false;
  const customList = Array.isArray(syncPolicy?.danmakuSpeakerPatterns) ? syncPolicy.danmakuSpeakerPatterns : [];
  for (const entry of customList) {
    if (typeof entry === 'string' && entry.trim()) {
      if (sp === entry.trim() || sp.includes(entry.trim())) return true;
    } else if (entry && typeof entry === 'object' && entry.pattern) {
      if (new RegExp(entry.pattern, entry.flags || 'u').test(sp)) return true;
    }
  }
  if (/画外|弹幕/u.test(String(mode ?? ''))) {
    if (EXPLICIT_DANMAKU_SPEAKER_RE.test(sp)) return true;
    if (syncPolicy?.hasPublicLivestreamShell === true && LIVESTREAM_EXTRA_DANMAKU_SPEAKER_RE.test(sp)) {
      return true;
    }
  }
  return false;
}

/** 判断 STATE 行是否属于尚未拍摄/定稿的规划预填行。 */
export function isPreFilledUnshotStateRow(rowText) {
  return /规划预填态|尚未开拍|未开拍|待开拍|待写草稿|预填待拍/u.test(String(rowText ?? ''));
}

function parseStateRowEpisodeNumber(primary, firstRaw) {
  const ep = parseEpisodeNumber(primary) ?? parseEpisodeNumber(firstRaw);
  if (ep !== null) return ep;
  if (/^(?:先导|主预告|预告(?:片)?|试播(?:集)?)$/u.test(primary)) return 0;
  return null;
}

function hasIllegalNegativeBalance(rawBalanceText) {
  const cleaned = String(rawBalanceText ?? '')
    .replace(/\*\*/gu, '')
    .replace(/`/gu, '')
    .trim();
  if (!cleaned) return false;

  // 1. 裸负数或分号独立子句为裸负数（如 "-9"、"-9 积分"、"-200 / 1000"）
  for (const clause of cleaned.split(/[；;\n]/u)) {
    const t = clause.trim();
    if (!t) continue;
    if (/^-\s*\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:\/\s*[\d,]+|分|积分|点|点数|元|%|min|分钟))?$/iu.test(t)) {
      return true;
    }
  }

  // 2. 结余/剩余类关键词后直接紧跟负数（如 "余额 -200"、"精确余 -9"、"结余：-5"）
  if (/(?:余额|精确余|结余|剩余|总余|现余|余)\s*[：:=为]?\s*-\s*\d+/u.test(cleaned)) {
    return true;
  }

  // 3. 数值名后直接设为负数且非消耗流水（如 "系统积分 -9"、"供氧 -3min"，排除 "双抽 -200" / "约 -10~20"）
  for (const m of cleaned.matchAll(/(?:系统积分|当前积分|积分|供氧|电量)\s*[：:=为]?\s*(-\s*\d+(?:,\d{3})*(?:\.\d+)?)/gu)) {
    const tail = cleaned.slice((m.index || 0) + m[0].length).trim();
    if (!/^[~～\-–—]\s*\d|^(?:[^；;\n]*?(?:→|->|=))/u.test(tail)) {
      return true;
    }
  }
  return false;
}

const STATE_NON_MAINLINE_CH_RE = new RegExp(
  `(?:穿插|闪回|回忆)[^；。，,\\n）)]{0,24}?(?:第\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*[集章]|Ch\\s*0*\\d+)|(?:严禁提前出现|规则尚未生效|尚未生效|禁提前)[^；。，,\\n）)]{0,18}?(?:第\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*章|Ch\\s*0*\\d+)|第\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*章规则尚未生效`,
  'giu',
);

/**
 * 统一解析并强校验 `STATE-*.md` 分集连续性状态台账：
 * - 校验存在合法分集 Markdown 表格、分隔行、表头语义列与每行列数（严禁退化为普通列表或空表）；
 * - 校验每行集号可解析、无重复集号、无集号倒退；
 * - 校验无 NaN/undefined/null、无负余额（含裸 `-9` 与标签负余额）；
 * - 校验主线章节单调不倒退（同时覆盖单章如 `第20章 -> 第2章` 与合章区间）；
 * - 旧版 2–4 列精简表仅在 `allowLegacyCompact: true`（或文件显式标注 `<!-- STATE_SCHEMA: legacy-compact -->`）时兼容放行并给出迁移警告。
 */
export function parseStateLedger(
  stateText,
  {
    maxPreFillRows = 1,
    allowLegacyCompact = true,
    requireStandardColumns = false,
  } = {},
) {
  const errors = [];
  const warnings = [];
  const text = String(stateText ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
  const explicitLegacyTag = /<!--\s*STATE_SCHEMA\s*:\s*legacy[-_]?compact\s*-->/iu.test(text);
  const lines = text.split('\n');
  const tables = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('|')) {
      if (!cur) cur = [];
      cur.push({ lineNo: i + 1, raw: t });
    } else if (cur) {
      tables.push(cur);
      cur = null;
    }
  }
  if (cur) tables.push(cur);

  const splitCells = rawTableCells;

  const isEpisodeHeaderTable = tbl => {
    if (!tbl || tbl.length < 2) return false;
    const h0 = (splitCells(tbl[0].raw)[0] || '').replace(/\*\*/gu, '').trim();
    return /^(?:集|集数|集号|分集)$/u.test(h0);
  };

  const target = tables.find(t => isEpisodeHeaderTable(t) && t[0].raw.includes('集末'))
    ?? tables.find(t => isEpisodeHeaderTable(t) && t[0].raw.includes('知情'))
    ?? tables.find(isEpisodeHeaderTable);

  if (!target || target.length < 3) {
    errors.push('STATE 台账 Schema 违规：缺少合法的分集 Markdown 状态表（表头首列须为「集/集数」且至少含 1 行已定稿或有效分集记录，严禁退化为普通列表或空表）');
    return {
      ok: false,
      schemaMode: 'invalid',
      errors,
      warnings,
      headerCells: [],
      rawHeaderLines: [],
      rows: [],
    };
  }

  const headerCells = splitCells(target[0].raw).map(c => c.replace(/\*\*/gu, '').trim());
  const sepCells = splitCells(target[1].raw);

  if (headerCells.length < 2) {
    errors.push(`STATE 台账 Schema 违规（L${target[0].lineNo}）：表头列数不足（至少 2 列，实得 ${headerCells.length} 列）`);
  }
  if (sepCells.length !== headerCells.length || !sepCells.every(c => /^:?-{2,}:?$/u.test(c))) {
    errors.push(`STATE 台账 Schema 违规（L${target[1].lineNo}）：Markdown 表头分隔行无效或与表头列数（${headerCells.length} 列）不一致`);
  }
  const hasStateSemantics = headerCells.slice(1).some(c => /入|出|状态|结余|知情|数值|积分|余额|账本|章节|外观/u.test(c));
  if (!hasStateSemantics) {
    errors.push(`STATE 台账 Schema 违规（L${target[0].lineNo}）：表头缺少状态/出入场/余额/结余语义列（${headerCells.join(' | ')}）`);
  }

  const strict = (requireStandardColumns || !allowLegacyCompact) && !explicitLegacyTag;
  const findings = strict ? errors : warnings;
  const balanceColIdx = headerCells.findIndex(c => /数值|积分|余额|账本/u.test(c));
  const versionColIdx = headerCells.findIndex(c => /剧本版本|现行版本|^版本$|工程状态/u.test(c));
  const columns = [
    0, versionColIdx, balanceColIdx,
    headerCells.findIndex(c => /^入(?:场(?:状态)?)?$/u.test(c)),
    headerCells.findIndex(c => /^(?:出|离场)/u.test(c)),
    headerCells.findIndex(c => /知情|认知差/u.test(c)),
    headerCells.findIndex((c, i) => i !== balanceColIdx && /集末|结余|外观/u.test(c)),
  ];
  const hasStandardCols = !columns.includes(-1) && new Set(columns).size === columns.length;
  const schemaMode = hasStandardCols ? 'standard_ssot' : 'legacy_compact';
  if (!hasStandardCols) {
    if (strict) {
      errors.push(
        `STATE 台账 Schema 违规（L${target[0].lineNo}）：表头不符合标准分集 SSOT 列结构（当前 ${headerCells.length} 列：${headerCells.join(' | ')}），请按模板补齐表头或添加 <!-- STATE_SCHEMA: legacy-compact --> 显式兼容标记`,
      );
    } else {
      warnings.push(
        `STATE 台账处于旧版精简兼容模式（${headerCells.length} 列：${headerCells.join(' | ')}），建议迁移至 7 列标准 SSOT 状态表`,
      );
    }
  }

  const seenEps = new Map();
  const parsedRows = [];
  let prevEpNum = -1;
  let maxSeenMainCh = 0;
  let preFillCount = 0;

  for (let rIdx = 2; rIdx < target.length; rIdx++) {
    const { lineNo, raw } = target[rIdx];
    const cells = splitCells(raw);
    if (!cells.length || cells.every(c => /^:?-{2,}:?$/u.test(c))) continue;

    if (cells.length !== headerCells.length) {
      errors.push(
        `STATE 台账 Schema 违规（L${lineNo}）：数据行列数（${cells.length} 列）与表头（${headerCells.length} 列）不一致`,
      );
    }

    const firstRaw = cells[0] || '';
    const primary = firstRaw
      .replace(/\*\*/gu, '')
      .split(/[*(（]/u)[0]
      .replace(/`[^`]*`/gu, '')
      .trim();
    const epNum = parseStateRowEpisodeNumber(primary, firstRaw);
    const version = (cells[versionColIdx >= 0 ? versionColIdx : 1] || '').replace(/[*\x60]/gu, '').trim();
    const isPreFilled = isPreFilledUnshotStateRow(firstRaw) || isPreFilledUnshotStateRow(version);
    if (hasStandardCols && !isPreFilled && /^(?:[-—–]+|<版本与相对路径>)?$/u.test(version)) {
      findings.push('STATE 台账 L' + lineNo + ' 的剧本版本为空或仍为占位符');
    }
    if (isPreFilled) preFillCount++;

    if (epNum === null) {
      errors.push(
        `STATE 台账 Schema 违规（L${lineNo}）：集号列「${firstRaw || '空'}」无法解析为合法集号（须为 EP01 / 第 1 集 等标准集号）`,
      );
    } else {
      if (seenEps.has(epNum)) {
        errors.push(`STATE 台账 Schema 违规（L${lineNo}）：第 ${epNum} 集出现重复状态行（与 L${seenEps.get(epNum)} 冲突），严禁追加重复集号污染连续性真源`);
      } else {
        seenEps.set(epNum, lineNo);
      }
      if (epNum < prevEpNum) {
        errors.push(`STATE 台账 Schema 违规（L${lineNo}）：集号顺序倒退（第 ${epNum} 集排在第 ${prevEpNum} 集之后）`);
      } else {
        prevEpNum = epNum;
      }
    }

    if (/\b(?:NaN|undefined|null)\b/u.test(raw)) {
      errors.push(`STATE 台账 Schema 违规（L${lineNo}）：检测到非法序列化脏值 NaN/undefined/null`);
    }

    if (balanceColIdx >= 0 && cells[balanceColIdx]) {
      const balText = cells[balanceColIdx];
      if (hasIllegalNegativeBalance(balText)) {
        warnings.push(`STATE 台账负数结余提醒（L${lineNo}）：请确认属于剧情负债/惩罚欠分/零下低温，还是误算扣减（${balText.replace(/\*\*/gu, '').slice(0, 40)}）`);
      }
    } else {
      for (let cIdx = 1; cIdx < cells.length; cIdx++) {
        if (/(?:余额|精确余|结余|剩余)\s*[：:=为]?\s*-\s*\d+/u.test(cells[cIdx].replace(/\*\*/gu, ''))) {
          warnings.push(`STATE 台账负数结余提醒（L${lineNo}）：请确认属于剧情负债/欠分还是误算（${cells[cIdx].replace(/\*\*/gu, '').slice(0, 40)}）`);
          break;
        }
      }
    }

    const chSourceText = cells
      .filter((_, idx) => idx !== 0 && idx !== versionColIdx && idx !== balanceColIdx)
      .join(' ')
      .replace(STATE_NON_MAINLINE_CH_RE, '');
    const rowChRanges = extractChapterRanges(chSourceText, { stripNegated: true });
    if (rowChRanges.length > 0 && epNum !== null) {
      const rowMaxCh = Math.max(...rowChRanges.map(([, e]) => e));
      if (maxSeenMainCh > 0 && rowMaxCh < maxSeenMainCh) {
        warnings.push(`STATE 台账跨章重排/倒叙提醒（L${lineNo}）：第 ${epNum} 集涉及章节（≤第 ${rowMaxCh} 章）早于前集（第 ${maxSeenMainCh} 章），若为倒叙冷开场或补支线可忽略`);
      } else {
        maxSeenMainCh = Math.max(maxSeenMainCh, rowMaxCh);
      }
    }

    parsedRows.push({ lineNo, raw, epNum, isPreFilled, cells });
  }

  if (parsedRows.length === 0) {
    errors.push(`STATE 台账 Schema 违规（L${target[0].lineNo}）：分集状态表无任何有效分集数据行`);
  }

  if (preFillCount > maxPreFillRows) {
    errors.push(`STATE 台账 Schema 违规：存在 ${preFillCount} 行尚未开拍的规划预填行（上限 ${maxPreFillRows} 行），严禁批量预填未拍集污染连戏状态库`);
  }

  const foreshadowIds = new Set();
  const units = [['章', /^(?:ch\s*(\d+)|第\s*(\S+)\s*章)$/iu], ['集', /^(?:ep\s*(\d+)|第\s*(\S+)\s*集)$/iu]];
  for (const table of tables) {
    const cleanCells = row => splitCells(row.raw).map(s => s.replace(/[*\x60]/gu, '').trim());
    const head = cleanCells(table[0]);
    const idCol = head.indexOf('伏笔编号');
    const startCol = head.findIndex(c => /^埋设[章集]/u.test(c));
    const endCol = head.findIndex(c => /^计划回收[章集]/u.test(c));
    const statusCol = head.findIndex(c => /^状态(?:[（(]|$)/u.test(c));
    if ([idCol, startCol, endCol, statusCol].includes(-1)) continue;
    for (const row of table.slice(2)) {
      const cells = cleanCells(row);
      const label = 'STATE 伏笔 L' + row.lineNo + ' ';
      const id = cells[idCol];
      if (!id) findings.push(label + '编号为空');
      else if (foreshadowIds.has(id)) findings.push(label + '编号重复 ' + id);
      else foreshadowIds.add(id);
      if (!['已埋', '待兑', '已兑', '废弃'].includes(cells[statusCol])) findings.push(label + '状态无效');
      for (const [unit, re] of units) {
        const value = col => {
          const matches = (cells[col] || '').normalize('NFKC').split(/\s*\/\s*/u).map(s => s.match(re)).filter(Boolean);
          return matches.length === 1 ? parseZhOrArabicInt(matches[0][1] ?? matches[0][2]) : null;
        };
        const start = value(startCol), end = value(endCol);
        if (start !== null && end !== null && end < start) findings.push(label + '回收' + unit + '早于埋设' + unit);
      }
    }
  }

  return {
    ok: errors.length === 0,
    schemaMode,
    errors,
    warnings,
    headerCells,
    rawHeaderLines: [target[0].raw, target[1].raw],
    rows: parsedRows,
  };
}

export function validateStateLedgerSchema(stateText, opts = {}) {
  return parseStateLedger(stateText, opts);
}

function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function parseSemverFromName(name) {
  const m = String(name || '').match(/_v?(\d+(?:\.\d+)*)\.md$/iu);
  return m ? m[1].split('.').map(Number) : [0];
}

function cmpSemverArrays(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function pickLatestDiskStateFiles(settingDirAbs) {
  if (!fs.existsSync(settingDirAbs)) return [];
  const files = fs.readdirSync(settingDirAbs, { withFileTypes: true })
    .filter(d => d.isFile() && /^STATE-.*\.md$/iu.test(d.name))
    .map(d => ({ name: d.name, abs: path.join(settingDirAbs, d.name) }));
  const groups = new Map();
  for (const f of files) {
    const key = canonicalSettingGroupKey(f.name);
    const ver = parseSemverFromName(f.name);
    const prev = groups.get(key);
    if (!prev || cmpSemverArrays(ver, prev.ver) > 0 || (cmpSemverArrays(ver, prev.ver) === 0 && naturalCompare(f.name, prev.file.name) > 0)) {
      groups.set(key, { file: f, ver });
    }
  }
  return [...groups.values()].map(g => g.file).sort((a, b) => naturalCompare(a.name, b.name));
}

function readFrozenSnapshotBody(projectDir, assetId, version, manifestJsonStr) {
  const manifestSha = sha256Bytes(Buffer.from(String(manifestJsonStr ?? ''), 'utf8'));
  const snapDir = path.join(projectDir, '冻结快照', assetId, version, manifestSha);
  const bodyPath = path.join(snapDir, 'asset.json');
  if (!fs.existsSync(bodyPath)) {
    throw Error(`冻结快照文件缺失：${assetId}@${version}`);
  }
  const files = JSON.parse(String(manifestJsonStr));
  for (const [relFile, expected] of Object.entries(files || {})) {
    const fileAbs = path.resolve(snapDir, relFile);
    if (!fs.existsSync(fileAbs) || sha256Bytes(fs.readFileSync(fileAbs)) !== expected?.sha256) {
      throw Error(`冻结快照清单校验失败：${assetId}@${version} (${relFile})`);
    }
  }
  return JSON.parse(fs.readFileSync(bodyPath, 'utf8'));
}

/**
 * 编剧备稿、导演备镜与盲审导出共用的唯一 STATE 主源加载器：
 * 1) 严格从项目 SQLite `采用` 表 + `冻结快照/` 读取已采用 STATE 快照（校验影子文件与磁盘未同步漂移）；
 * 2) 严禁吞掉查库异常静默改读磁盘，严禁正常生产中磁盘回退或按文件名猜最新版；
 * 3) 一律经 `parseStateLedger` 强校验表头、列数、集号、余额与主线章号。
 */
export function loadAdoptedStateLedger(ctxOrDir, { allowLegacyCompact = true } = {}) {
  const projectDir = typeof ctxOrDir === 'string' ? ctxOrDir : ctxOrDir?.dir;
  if (!projectDir) throw Error('loadAdoptedStateLedger 缺少项目目录');
  const settingDirAbs = path.join(projectDir, '制作资料', '剧情与设定');
  const diskFiles = pickLatestDiskStateFiles(settingDirAbs);

  let externalDb = typeof ctxOrDir === 'object' && ctxOrDir?.db ? ctxOrDir.db : null;
  let tempDb = null;
  const sqlitePath = path.join(projectDir, '项目数据库.sqlite');
  if (!externalDb && fs.existsSync(sqlitePath)) {
    tempDb = new DatabaseSync(sqlitePath, { readOnly: true });
    externalDb = tempDb;
  }

  if (!externalDb) {
    if (diskFiles.length > 0) {
      throw Error(
        `项目尚未初始化 SQLite 主源或未连接数据库，禁止绕过主源直接读取磁盘状态台账（${diskFiles.map(f => f.name).join('、')}）！`,
      );
    }
    return { found: false, sourceMode: 'adopted_snapshot', entries: [] };
  }

  const entries = [];
  try {
    const adoptedRows = externalDb.prepare(`
      SELECT c.资产编号, c.版本号, v.清单
      FROM 采用 c
      JOIN 资产 a ON a.编号 = c.资产编号
      JOIN 版本 v ON v.资产编号 = c.资产编号 AND v.版本号 = c.版本号
      WHERE a.类型 = 'STATE'
      ORDER BY c.资产编号
    `).all();

    if (adoptedRows.length === 0) {
      if (diskFiles.length > 0) {
        throw Error(
          `检测到磁盘存在未显式登记采用的 STATE 台账（${diskFiles.map(f => f.name).join('、')}）：新剧首次登记须显式通过「接入 同步设定 --请求」入库采用，已禁用磁盘回退与按文件名猜最新版！`,
        );
      }
      return { found: false, sourceMode: 'adopted_snapshot', entries: [] };
    }

    const adoptedSrcMap = new Map();
    for (const row of adoptedRows) {
      const body = readFrozenSnapshotBody(projectDir, row.资产编号, row.版本号, row.清单);
      const sf = body?.data?.source_file ? String(body.data.source_file).replace(/\\/g, '/') : null;
      if (sf) adoptedSrcMap.set(row.资产编号, sf);
      const snapSha = body?.data?.sha256 || null;
      let content = typeof body?.data?.content === 'string' ? body.data.content : null;
      const diskAbs = sf ? path.resolve(projectDir, sf) : null;
      if (diskAbs && fs.existsSync(diskAbs)) {
        const diskBytes = fs.readFileSync(diskAbs);
        if (snapSha && sha256Bytes(diskBytes) !== snapSha) {
          throw Error(`已采用 STATE 设定磁盘与冻结快照漂移 (${row.资产编号}@${row.版本号}: ${sf})，请先显式运行 接入 同步设定 --请求`);
        }
        if (content === null) content = diskBytes.toString('utf8');
      }
      if (content === null) {
        throw Error(`已采用 STATE 快照缺少正文内容 (${row.资产编号}@${row.版本号})`);
      }
      const name = sf ? path.posix.basename(sf) : `${row.资产编号}@${row.版本号}`;
      const parsed = parseStateLedger(content, { allowLegacyCompact });
      if (!parsed.ok) {
        throw Error(`STATE 状态库污染阻断 (${name})：${parsed.errors.join('；')}`);
      }
      entries.push({
        sourceMode: 'adopted_snapshot',
        assetId: row.资产编号,
        version: row.版本号,
        name,
        rel: sf,
        sourceDirAbs: diskAbs ? path.dirname(diskAbs) : settingDirAbs,
        content,
        parsed,
      });
    }
    const shadowErrs = detectShadowSettingFiles(projectDir, adoptedSrcMap, { strictAllGroups: false });
    if (shadowErrs.length > 0) {
      throw Error(shadowErrs.join('；'));
    }
    return { found: true, sourceMode: 'adopted_snapshot', entries };
  } finally {
    if (tempDb) {
      try { tempDb.close(); } catch { /* ignore close */ }
    }
  }
}

/**
 * 在已校验的 STATE 台账上定位上一集连续性记录：
 * - 首集（`currentEpNum === 1` 或 `minCh <= 1` 且未显式传 `prevEpHint`）无需上集行；
 * - 非首集或显式传入 `--上集` 时，必须精确命中唯一 1 条已定稿（非规划预填）的上集状态行，否则立即阻断。
 */
export function resolvePrevEpisodeFromLedger(
  ledgerBundle,
  {
    prevEpHint = null,
    currentEpNum = null,
    minCh = null,
  } = {},
) {
  const cleanHint = prevEpHint !== null && prevEpHint !== undefined ? String(prevEpHint).trim() : '';
  const isFirstEp = !cleanHint && (
    currentEpNum === 1
    || (currentEpNum === null && minCh !== null && minCh <= 1)
  );

  if (!ledgerBundle?.found || !ledgerBundle.entries?.length) {
    if (cleanHint) {
      throw Error(`缺少 STATE-*.md 状态台账，无法核验上集「${cleanHint}」连续性状态。`);
    }
    if (!isFirstEp) {
      throw Error('非首集缺少已采用 STATE-*.md 状态台账，严禁无上集状态裸跑！');
    }
    return { hasLedger: false, isFirstEpisode: isFirstEp, targetHint: null, entry: null, matchedRow: null };
  }

  if (isFirstEp) {
    return { hasLedger: true, isFirstEpisode: true, targetHint: null, entry: ledgerBundle.entries[0], matchedRow: null };
  }

  const targetHint = cleanHint || (currentEpNum !== null && currentEpNum > 1 ? `EP${currentEpNum - 1}` : '');
  if (!targetHint) {
    throw Error('非首集必须提供 `--上集` 参数（如 `EP01` 或 `第1集`），为防串集已拒绝静默兜底 STATE 最后一行！');
  }

  const hits = [];
  for (const entry of ledgerBundle.entries) {
    for (const row of entry.parsed.rows) {
      const firstCell = (row.cells[0] ?? '').replace(/\*\*/gu, '');
      if (matchesEpisodeBoundary(firstCell, targetHint)) {
        hits.push({ entry, row });
      }
    }
  }

  if (hits.length > 1) {
    throw Error(`STATE 台账异常：上集「${targetHint}」命中 ${hits.length} 条重复状态行，请先清理重复集号行！`);
  }
  if (hits.length === 0) {
    throw Error(`未在 STATE 台账中精确匹配到唯一上集「${targetHint}」（为防串集已拒绝静默兜底最后一行，请核对 --上集 参数或先更新采用 STATE 台账）！`);
  }
  if (hits[0].row.isPreFilled) {
    throw Error(`上集「${targetHint}」在 STATE 台账中仍标为「规划预填态/尚未开拍」，严禁将未定稿预填行作为下集连续性真源连跑！`);
  }

  return {
    hasLedger: true,
    isFirstEpisode: false,
    targetHint,
    entry: hits[0].entry,
    matchedRow: hits[0].row,
  };
}

function canonicalSettingGroupKey(fileName) {
  const m = String(fileName || '').match(/^([A-Z]+-\d+)(?:_|\.|$)/iu);
  if (m) return m[1].toUpperCase();
  const prefix = String(fileName || '').match(/^(WORLD|PLOT|STATE|PROP|LOC)(?:[_.-]|$)/iu);
  if (prefix && !/^LOC-\d+/iu.test(fileName)) return prefix[1].toUpperCase();
  return String(fileName || '').replace(/_v?\d+(?:\.\d+)*\.md$/iu, '').toUpperCase();
}

/**
 * 检测 `制作资料/剧情与设定/` 下的多版本影子设定文件（防止磁盘新建 `STATE-001_2.0.0.md` 劫持备稿包却绕过 SQLite 采用校验）。
 */
export function detectShadowSettingFiles(projectDir, adoptedSourceFiles = new Map(), { strictAllGroups = false } = {}) {
  const errors = [];
  const settingDir = path.join(projectDir, '制作资料', '剧情与设定');
  if (!fs.existsSync(settingDir)) return errors;

  const mdFiles = fs.readdirSync(settingDir, { withFileTypes: true })
    .filter(d => d.isFile() && /\.md$/iu.test(d.name) && /^(?:WORLD-|PLOT-|STATE-|PROP|LOC[_-])/iu.test(d.name))
    .map(d => d.name)
    .sort(naturalCompare);

  const byGroup = new Map();
  for (const name of mdFiles) {
    const key = canonicalSettingGroupKey(name);
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(name);
  }

  if (strictAllGroups) {
    for (const [key, list] of byGroup.entries()) {
      if (list.length > 1) {
        errors.push(`设定目录存在多版本影子文件冲突（${key}）：${list.join('、')}（同一设定在制作资料/剧情与设定/下只允许保留唯一活跃主文件，历史版本归口冻结快照）`);
      }
    }
  }

  for (const [assetId, srcRel] of adoptedSourceFiles.entries()) {
    const normRel = String(srcRel || '').replace(/\\/g, '/');
    if (!normRel.startsWith('制作资料/剧情与设定/') || normRel.includes('/角色/')) continue;
    const base = path.posix.basename(normRel);
    const key = canonicalSettingGroupKey(base);
    const diskList = byGroup.get(key) || [];
    for (const diskName of diskList) {
      if (diskName !== base) {
        errors.push(`设定主源脱钩拦截（${assetId}）：SQLite 采用绑定 "${base}"，但磁盘同时存在影子文件 "${diskName}"，严禁未同步影子文件劫持下游备稿包`);
      }
    }
  }
  return [...new Set(errors)];
}

/**
 * 分析 PROP / LOC 台账单行在当前目标章区间 `[minCh, maxCh]` 的真实生命周期状态：
 * - 先以清洗掉 `> maxCh` 未来剧透后的文本为准（防止第25章耗尽提前在第10集杀死现役道具）；
 * - 再精确识别 `<= minCh - 1` 已迁离/弃离/折断/损毁/淘汰/用尽/搬前专属或已被同基地更高阶段替代的失效条目。
 */
export function analyzeLedgerRowLifecycle({
  rawName,
  fullNameCell,
  filteredCells,
  minCh,
  maxCh,
  unlockedCampStages = new Map(),
}) {
  const statusText = filteredCells.slice(1).join(' ｜ ').replace(/\*\*/gu, '');
  let retiredAtCh = null;
  let retireReason = '';

  // 1. 显式章号退场/损毁/迁离/弃离/耗尽/退居备用（不再硬编码特定单剧搬家章号）
  const retirePatterns = [
    new RegExp(`(?:已在\\s*)?(?:Ch\\s*0*(\\d+)|第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章)\\s*(?:末|后|起)?[^；。\\n]{0,18}?(?:清空|耗尽|用尽|击杀|折断|损毁|碎裂|报废|遗失|丢失|迁离|弃离|废弃|淘汰|退居备用)`, 'giu'),
    new RegExp(`(?:Ch\\s*0*(\\d+)\\s*[—\\-–~至]\\s*(?:Ch\\s*)?0*(\\d+)|第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*[—\\-–~至]\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章)\\s*(?:驻地|演进态|过渡态)`, 'giu'),
  ];

  for (const m of statusText.matchAll(retirePatterns[0])) {
    const ch = m[1] !== undefined ? Number(m[1]) : parseZhOrArabicInt(m[2]);
    if (ch !== null && ch <= maxCh && (retiredAtCh === null || ch < retiredAtCh)) {
      retiredAtCh = ch;
      retireReason = m[0].trim();
    }
  }

  if (retiredAtCh === null) {
    for (const m of statusText.matchAll(retirePatterns[1])) {
      const endCh = m[2] !== undefined ? Number(m[2]) : parseZhOrArabicInt(m[4]);
      if (endCh !== null && endCh < minCh) {
        retiredAtCh = endCh;
        retireReason = m[0].trim();
      }
    }
  }

  // 3. 无章号一次性消耗标注（如“已在第2集零点上传清空”“仅作百米预警避险威慑奇观，未猎杀”）
  if (retiredAtCh === null && /已在第\s*\d+\s*集[^；。\n]*(?:清空|耗尽|用尽|击杀)|初现踪迹/u.test(statusText)) {
    retiredAtCh = Math.max(1, minCh - 1);
    retireReason = '前期一次性消耗/过场';
  }

  // 4. 同一据点/营地多阶段演进覆盖（阶段④已建成后旧阶段自动退场，不再硬编码特定地名修饰词）
  const stageMatch = String(fullNameCell || rawName || '').match(/^(.+?)[·・\s]*阶段\s*(?:([①②③④⑤⑥⑦⑧⑨])|(\d+))/u);
  if (stageMatch) {
    const campBase = stageMatch[1].trim();
    const circledIdx = stageMatch[2] ? '①②③④⑤⑥⑦⑧⑨'.indexOf(stageMatch[2]) + 1 : Number(stageMatch[3]);
    const highestActiveStage = unlockedCampStages.get(campBase) || 0;
    if (circledIdx > 0 && highestActiveStage > circledIdx) {
      retiredAtCh = Math.max(1, minCh - 1);
      retireReason = `已演进至阶段${highestActiveStage}`;
    }
  }

  const isRetired = retiredAtCh !== null && retiredAtCh < minCh;
  return {
    isRetired,
    retiredAtCh,
    retireReason,
  };
}

/** 扫描台账中截至 `minCh` 已建成的同基地最高营地阶段号。 */
export function collectUnlockedCampStages(lines, { chColIdx, nameColIdx, upToCh }) {
  const map = new Map();
  if (chColIdx < 0 || nameColIdx < 0) return map;
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = rawTableCells(t);
    if (cells.length <= Math.max(chColIdx, nameColIdx) || cells.every(c => /^:?-{2,}:?$/u.test(c))) continue;
    const chRanges = extractChapterRanges(cells[chColIdx], { stripNegated: false });
    const plainNum = cells[chColIdx].match(/(\d+)/u);
    const firstCh = chRanges.length ? chRanges[0][0] : (plainNum ? Number(plainNum[1]) : null);
    if (firstCh === null || firstCh > upToCh) continue;
    const cleanName = cells[nameColIdx].replace(/\*\*/gu, '').trim();
    const sm = cleanName.match(/^(.+?)[·・\s]*阶段\s*(?:([①②③④⑤⑥⑦⑧⑨])|(\d+))/u);
    if (!sm) continue;
    const campBase = sm[1].trim();
    const stageNo = sm[2] ? '①②③④⑤⑥⑦⑧⑨'.indexOf(sm[2]) + 1 : Number(sm[3]);
    if (stageNo > (map.get(campBase) || 0)) map.set(campBase, stageNo);
  }
  return map;
}

/** 从剧本正文头部、集数参数、画布名或段号自动推断当前 `{ epNum, minCh, maxCh }` 上下文。 */
export function inferEpisodeAndChapterContext({ scriptText = '', epHint = '', canvasFile = '', seg = '' } = {}) {
  const headLines = scriptText ? String(scriptText).replace(/\r\n?/gu, '\n').split('\n').slice(0, 18) : [];
  const h1 = headLines.find(l => /^#\s+/u.test(l.trim())) || '';
  const hintBase = epHint ? path.posix.basename(String(epHint).replace(/\\/g, '/')) : '';
  const epNum = parseEpisodeNumber(seg)
    ?? parseEpisodeNumber(h1)
    ?? parseEpisodeNumber(hintBase)
    ?? parseEpisodeNumber(epHint)
    ?? parseEpisodeNumber(canvasFile);

  let minCh = null;
  let maxCh = null;

  if (headLines.length) {
    const chNums = [];
    for (const m of headLines.join('\n').matchAll(/Ch0*(\d+)\.md/giu)) {
      chNums.push(Number(m[1]));
    }
    for (const [s, e] of extractChapterRanges(headLines.join('\n'), { stripNegated: true })) {
      chNums.push(s, e);
    }
    if (chNums.length) {
      minCh = Math.min(...chNums);
      maxCh = Math.max(...chNums);
    }
  }

  return { epNum, minCh, maxCh };
}

function matchStageRulePattern(refPathOrName, patterns = []) {
  const norm = String(refPathOrName ?? '').replace(/\\/g, '/');
  if (!norm) return false;
  const base = path.posix.basename(norm);
  return (patterns || []).some(p => {
    if (!p) return false;
    if (typeof p === 'string') {
      const np = p.replace(/\\/g, '/');
      return np.includes('/') ? norm.includes(np) : (base.includes(np) || norm.includes(np));
    }
    if (typeof p === 'object' && p.pattern) {
      return new RegExp(p.pattern, p.flags || 'iu').test(norm);
    }
    return false;
  });
}

const HEADLESS_MANNEQUIN_RE = /(?:空气人台|无头(?:无颈|无手|无掌|人台|模特|服装图|衣架|正背)|ghost[_\-\s]?mannequin|服装人台|衣架(?:正背|服装)?图)/iu;

/** 检测仅供静态换装过渡的无头空气人台/衣架服装图（严禁直接作为视频生成参考图送模）。 */
export function isHeadlessMannequinAsset(filePathOrLabel) {
  const s = String(filePathOrLabel ?? '').trim();
  if (!s) return false;
  return HEADLESS_MANNEQUIN_RE.test(s);
}

const EXPLICIT_FLASHBACK_SHOT_TAG_RE = /(?:^|[【\[（(_\-\s|｜])(?:闪回(?:镜|镜头|段)?|FLASHBACK(?:[_-]?\d+)?)(?=$|[】\]）)_\-\s|｜])/iu;

export function parseChapterSpecToRange(spec) {
  if (spec === null || spec === undefined || spec === '') return null;
  if (typeof spec === 'number' && Number.isFinite(spec) && spec > 0) return [spec, spec];
  if (Array.isArray(spec) && spec.length > 0) {
    const nums = spec.map(x => (typeof x === 'number' ? x : parseZhOrArabicInt(x))).filter(n => n !== null && n > 0);
    if (nums.length > 0) return [Math.min(...nums), Math.max(...nums)];
  }
  const str = String(spec).trim();
  if (!str) return null;
  if (/^\d+$/u.test(str)) {
    const n = Number(str);
    return n > 0 ? [n, n] : null;
  }
  const ranges = extractChapterRanges(str, { stripNegated: true });
  if (ranges.length > 0) {
    return [Math.min(...ranges.map(([s]) => s)), Math.max(...ranges.map(([, e]) => e))];
  }
  const plainSpan = str.match(/^0*(\d+)\s*[—\-–~+＋至]\s*0*(\d+)$/u);
  if (plainSpan) {
    const a = Number(plainSpan[1]);
    const b = Number(plainSpan[2]);
    if (a > 0 && b >= a) return [a, b];
  }
  return null;
}

/**
 * 提取单镜级阶段与版本锁定元数据：
 * - 支持节点结构字段 `chapter` / `chRange` / `chapters`、`adoptedVersion` / `adoptedAssets`、`flashback`；
 * - 支持段号、标题或提示词首行头部显式标签（如 `[Ch18]`、`【第19章】`、`[采用版本:003@1.0.0]`、`[闪回镜]`）；
 * - 严禁从对白引号或正文普通描写中泛化豁免。
 */
export function extractShotStageMetadata({ seg = '', title = '', prompt = '', data = null, canvasFile = '' } = {}) {
  const promptLines = String(prompt ?? '').replace(/\r\n?/gu, '\n').split('\n');
  const headLine = (promptLines[0] || '').trim();
  const secondLine = (promptLines[1] || '').trim();
  const headerProbe = [
    String(seg ?? ''),
    String(title ?? ''),
    headLine,
    /^(?:参考素材职责|【章段|\[Ch|【第)/iu.test(secondLine) ? secondLine : '',
  ].filter(Boolean).join(' ');

  const epNum = (data?.epNum !== undefined && Number.isFinite(Number(data.epNum)) ? Number(data.epNum) : null)
    ?? parseEpisodeNumber(seg)
    ?? parseEpisodeNumber(title)
    ?? parseEpisodeNumber(data?.ep || '')
    ?? parseEpisodeNumber(canvasFile);

  let chRange = parseChapterSpecToRange(data?.chRange ?? data?.chapters ?? data?.chapter);
  if (!chRange) {
    const headerRanges = extractChapterRanges(headerProbe, { stripNegated: true });
    if (headerRanges.length > 0) {
      chRange = [Math.min(...headerRanges.map(([s]) => s)), Math.max(...headerRanges.map(([, e]) => e))];
    }
  }

  let adoptedVersion = typeof data?.adoptedVersion === 'string' && data.adoptedVersion.trim()
    ? data.adoptedVersion.trim()
    : null;
  if (!adoptedVersion) {
    const verMatch = headerProbe.match(/(?:采用版本|资产版本|造型版本)\s*[：:=]\s*([^\s】\]）),，;；]+)/u);
    if (verMatch) adoptedVersion = verMatch[1].trim();
  }
  const adoptedAssets = (data?.adoptedAssets && typeof data.adoptedAssets === 'object') ? data.adoptedAssets : null;

  const isFlashbackShot = Boolean(
    data?.flashback === true
    || data?.isFlashback === true
    || EXPLICIT_FLASHBACK_SHOT_TAG_RE.test(String(seg ?? ''))
    || EXPLICIT_FLASHBACK_SHOT_TAG_RE.test(String(title ?? ''))
    || /^\s*[【\[（(]\s*(?:闪回镜|闪回镜头|FLASHBACK)\s*[】\]）)]/iu.test(headLine),
  );

  return {
    epNum,
    minCh: chRange ? chRange[0] : null,
    maxCh: chRange ? chRange[1] : null,
    hasExplicitShotChapter: Boolean(chRange),
    adoptedVersion,
    adoptedAssets,
    isFlashbackShot,
  };
}

function isTransitionEpisodeForRule(rule, epNum, allRules = []) {
  if (epNum === null || !Array.isArray(rule?.validChRange) || rule.validChRange.length < 2) return false;
  const [rMinCh, rMaxCh] = [Number(rule.validChRange[0]), Number(rule.validChRange[1])];
  for (const other of allRules) {
    if (!other || other === rule) continue;
    if (!Array.isArray(other.validEpRange) || other.validEpRange.length < 2) continue;
    if (!Array.isArray(other.validChRange) || other.validChRange.length < 2) continue;
    if (rule.speaker && other.speaker && rule.speaker !== other.speaker) continue;
    if (Boolean(rule.speaker) !== Boolean(other.speaker)) continue;
    const [oMinEp, oMaxEp] = [Number(other.validEpRange[0]), Number(other.validEpRange[1])];
    if (epNum < oMinEp || epNum > oMaxEp) continue;
    const [oMinCh, oMaxCh] = [Number(other.validChRange[0]), Number(other.validChRange[1])];
    const disjointCh = rMaxCh < oMinCh || oMaxCh < rMinCh;
    if (disjointCh) return true;
  }
  return false;
}

function isContextWithinStageRule(rule, context = {}, { allRules = [], allowRangeOverlap = false } = {}) {
  const { epNum = null, minCh = null, maxCh = null } = context;
  const hasChRule = Array.isArray(rule.validChRange) && rule.validChRange.length >= 2;
  const hasEpRule = Array.isArray(rule.validEpRange) && rule.validEpRange.length >= 2;
  const hasChCtx = minCh !== null && maxCh !== null;
  const hasEpCtx = epNum !== null && epNum !== undefined;

  if (!hasChRule && !hasEpRule) {
    return { applicable: false, valid: true };
  }

  // 纯章级规则在缺少章号上下文时严禁静默放行
  if (hasChRule && !hasEpRule && !hasChCtx) {
    return {
      applicable: true,
      valid: false,
      unknownStage: true,
      reasonOverride: '镜头缺少对应章段标记（如 [Ch18]），纯章级受控资产在阶段不明时严禁放行',
    };
  }

  // 集号与章段均未知时严禁静默放行
  if (!hasChCtx && !hasEpCtx) {
    return {
      applicable: true,
      valid: false,
      unknownStage: true,
      reasonOverride: '镜头集号与章段均不明，阶段受控资产严禁在未知阶段默认放行',
    };
  }

  if (hasChRule && hasChCtx) {
    const [vMinCh, vMaxCh] = [Number(rule.validChRange[0]), Number(rule.validChRange[1])];
    if (allowRangeOverlap) {
      return { applicable: true, valid: maxCh >= vMinCh && minCh <= vMaxCh };
    }
    const contained = minCh >= vMinCh && maxCh <= vMaxCh;
    if (!contained) {
      const overlapsBoundary = maxCh >= vMinCh && minCh <= vMaxCh;
      return {
        applicable: true,
        valid: false,
        crossBoundary: overlapsBoundary,
        reasonOverride: overlapsBoundary
          ? `当前区间 Ch${minCh}–Ch${maxCh} 跨越换装/阶段边界（合法窗 Ch${vMinCh}–Ch${vMaxCh}），分镜须按镜标定单一章段或按换装点拆镜`
          : null,
      };
    }
    return { applicable: true, valid: true };
  }

  if (hasEpRule && hasEpCtx) {
    const [vMinEp, vMaxEp] = [Number(rule.validEpRange[0]), Number(rule.validEpRange[1])];
    const epOk = epNum >= vMinEp && epNum <= vMaxEp;
    if (!epOk) return { applicable: true, valid: false };
    if (!allowRangeOverlap && hasChRule && !hasChCtx && isTransitionEpisodeForRule(rule, epNum, allRules)) {
      return {
        applicable: true,
        valid: false,
        crossBoundary: true,
        reasonOverride: `EP${epNum} 处于跨章换装/阶段过渡集，镜头必须显式携带章段（如 [Ch${rule.validChRange[0]}]）以防提前或滞后穿帮`,
      };
    }
    return { applicable: true, valid: true };
  }

  return {
    applicable: true,
    valid: false,
    unknownStage: true,
    reasonOverride: '镜头缺少校验该阶段资产所需的章段或集号上下文',
  };
}

export function matchesAdoptedVersionToken(refPathOrName, expectedToken) {
  const normRef = String(refPathOrName ?? '').replace(/\\/g, '/').toLowerCase();
  const token = String(expectedToken ?? '').trim().toLowerCase();
  if (!token) return true;
  const parts = token.split('@').map(s => s.trim()).filter(Boolean);
  return parts.every(p => {
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (/^\d+(?:\.\d+)*$/u.test(p)) {
      return new RegExp(`(?<![0-9]|\\d\\.)${esc}(?![0-9]|\\.\\d)`, 'iu').test(normRef);
    }
    return new RegExp(`(?<![a-z0-9-])${esc}(?![a-z0-9-])`, 'iu').test(normRef);
  });
}

/**
 * 校验单个绑定参考图/资产是否违反 `同步规则.json -> stageAssetRules` 逐镜阶段与采用版本锁。
 * - 闪回豁免严格限定到显式声明的指定镜头（`isFlashbackShot` 或 `flashbackShots` 列表），严禁凭正文出现“回忆画面”豁免整条提示词；
 * - 跨换装边界或阶段不明时立即阻断。
 */
export function evaluateStageAssetRules(
  refPathOrName,
  context = {},
  stageAssetRules = [],
  {
    seg = '',
    isFlashbackShot = false,
    flashbackShots = null,
    allowRangeOverlap = false,
  } = {},
) {
  if (!Array.isArray(stageAssetRules) || !stageAssetRules.length) return [];
  const segStr = String(seg ?? '').trim();
  const inGlobalFlashbackList = Boolean(
    segStr && Array.isArray(flashbackShots) && flashbackShots.some(s => String(s).trim().toUpperCase() === segStr.toUpperCase()),
  );
  const violations = [];

  for (const rule of stageAssetRules) {
    if (!rule || !Array.isArray(rule.matchPatterns)) continue;
    if (!matchStageRulePattern(refPathOrName, rule.matchPatterns)) continue;
    const inRuleFlashbackList = Boolean(
      segStr && Array.isArray(rule.flashbackShots) && rule.flashbackShots.some(s => String(s).trim().toUpperCase() === segStr.toUpperCase()),
    );
    const exemptAsFlashback = (Boolean(isFlashbackShot) || Boolean(context?.isFlashbackShot) || inGlobalFlashbackList || inRuleFlashbackList)
      && !rule.forbidFlashback;
    if (exemptAsFlashback) continue;

    if (rule.adoptedVersion && !matchesAdoptedVersionToken(refPathOrName, rule.adoptedVersion)) {
      violations.push({
        ruleId: rule.id || rule.label || 'stage_version_lock',
        label: rule.label || path.basename(String(refPathOrName)),
        currentContext: segStr || '当前镜',
        validWindow: String(rule.adoptedVersion),
        reason: `未命中规则锁定的采用版本「${rule.adoptedVersion}」`,
      });
      continue;
    }

    const declaredForSpeaker = rule.speaker && context?.adoptedAssets && typeof context.adoptedAssets === 'object'
      ? context.adoptedAssets[rule.speaker]
      : null;
    const effectiveDeclaredVer = declaredForSpeaker || (!rule.speaker ? context?.adoptedVersion : null);
    if (effectiveDeclaredVer && !matchesAdoptedVersionToken(refPathOrName, effectiveDeclaredVer)) {
      violations.push({
        ruleId: rule.id || rule.label || 'shot_adopted_version_lock',
        label: rule.label || path.basename(String(refPathOrName)),
        currentContext: segStr || '当前镜',
        validWindow: String(effectiveDeclaredVer),
        reason: `与本镜声明的采用版本「${effectiveDeclaredVer}」不一致`,
      });
      continue;
    }

    const res = isContextWithinStageRule(rule, context, { allRules: stageAssetRules, allowRangeOverlap });
    if (res.applicable && !res.valid) {
      const ctxDesc = [
        context.epNum !== null && context.epNum !== undefined ? `EP${context.epNum}` : '',
        context.minCh !== null && context.minCh !== undefined
          ? (context.maxCh && context.maxCh !== context.minCh ? `Ch${context.minCh}-${context.maxCh}` : `Ch${context.minCh}`)
          : '',
      ].filter(Boolean).join('/');
      const rangeDesc = [
        Array.isArray(rule.validEpRange) ? `EP${rule.validEpRange[0]}–EP${rule.validEpRange[1]}` : '',
        Array.isArray(rule.validChRange) ? `Ch${rule.validChRange[0]}–Ch${rule.validChRange[1]}` : '',
      ].filter(Boolean).join(' / ');
      violations.push({
        ruleId: rule.id || rule.label || 'stage_rule',
        label: rule.label || path.basename(String(refPathOrName)),
        currentContext: ctxDesc || '未知阶段',
        validWindow: rangeDesc,
        reason: res.reasonOverride || rule.reason || `仅限 ${rangeDesc} 阶段使用`,
      });
    }
  }
  return violations;
}

/**
 * 导演备镜包角色参考图阶段感知筛选与优先级排序：
 * - 自动剔除在当前集/章节完全无关的已退役或远期未解锁造型图及无头空气人台；
 * - 优先把命中当前阶段专属 `stageAssetRules` 的定妆图排在最前（解决字母序死锁初期旧衣服）。
 */
export function filterStageValidImages(images, speaker, context = {}, stageAssetRules = []) {
  const cleanImages = (images || []).filter(img => !isHeadlessMannequinAsset(img.rel || img.base || ''));
  const rules = Array.isArray(stageAssetRules) ? stageAssetRules : [];
  if (!rules.length || (context.epNum === null && context.minCh === null)) {
    return { validImages: [...cleanImages].sort((a, b) => naturalCompare(a.rel, b.rel)), blockedByStage: [] };
  }

  const validImages = [];
  const blockedByStage = [];

  for (const img of cleanImages) {
    const targetStr = img.rel || img.base || '';
    const vios = evaluateStageAssetRules(targetStr, context, rules, { allowRangeOverlap: true });
    if (vios.length > 0) {
      blockedByStage.push({ file: img.base || targetStr, reason: vios[0].reason });
      continue;
    }
    let stageScore = 0;
    for (const rule of rules) {
      if (rule.speaker && speaker && !String(speaker).includes(rule.speaker) && !String(rule.speaker).includes(speaker)) {
        continue;
      }
      if (matchStageRulePattern(targetStr, rule.matchPatterns)) {
        const check = isContextWithinStageRule(rule, context, { allRules: rules, allowRangeOverlap: true });
        if (check.applicable && check.valid) stageScore += 10;
      }
    }
    validImages.push({ ...img, _stageScore: stageScore });
  }

  validImages.sort((a, b) => (b._stageScore - a._stageScore) || naturalCompare(a.rel, b.rel));
  return { validImages, blockedByStage };
}

/**
 * 后期起稿规范化镜头主键提取：
 * - 完整保留多级拆镜后缀与语义段号（`EP5-S04B1` !== `EP5-S04B2`、`S15BA` !== `S15BB`、`EP5-FIGHT-24S`）；
 * - 自动剥离 `_V2` 重抽版号以及 `_6s` / `_1080p` / `_HappyWan` / `_Prime` / `_Magi2` / 中文描述尾缀，确保音画 1:1 精准配对。
 */
function normalizeEpisodeAndSepInShotToken(rawToken) {
  let token = String(rawToken ?? '').toUpperCase().replace(/[_\-]+/gu, '-');
  // 统一集号前导零与分隔符（EP05_S01 / EP05-S01 / EP5_S01 -> EP5-S01），保留多级拆镜后缀
  token = token.replace(/^EP0*(\d+)-/u, (_, d) => `EP${Number(d)}-`);
  return token;
}

const NON_SEMANTIC_SHOT_SUFFIX_RE =
  /^(?:v\d+|redo\d*|fix\d*|reroll[a-z0-9]*|patch\d*|take[a-z0-9]*|cand[a-z0-9]*|try\d*|alt[a-z0-9]*|bak|old|draft|test|prob\d*|topaz|upscale\d*|trim\d*|crop\d*|clean|sub|master|proxy|raw|happywan(?:prime)?|wan\d*(?:prime)?|prime|magi\d*|seedance\d*|vidu\d*|veo\d*|flow\d*|oiioii|toonflow|1080p|720p|480p|4k|2k|\d+fps|\d+(?:\.\d+)?s|\d+x\d+)$/iu;

export function extractCanonicalShotKey(filename) {
  const base = path.basename(String(filename ?? ''), path.extname(String(filename ?? '')));
  if (!base) return '';

  // 1) 优先匹配带标准段号前缀（支持多级拆镜如 S04B1、S15BA、SEG03A2、语义动作段 EP5-FIGHT-24S 及业务子槽位如 _LAB / _DIPLO / _GD04PRE）
  const mRich = base.match(
    /(?:^|[_\-])((?:ep\d+[_\-])?(?:(?:seg|sc|shot|s|pr|ht|gd|new|sup|ext)\d+[a-z0-9]*|fight(?:[_\-]\d+s)?))(?=$|[_\-])/iu,
  );
  if (mRich) {
    let token = mRich[1].toUpperCase().replace(/[_\-]V\d+$/iu, '');
    const matchEnd = (mRich.index ?? 0) + mRich[0].length;
    const tail = base.slice(matchEnd).replace(/^[_\-]+/u, '');
    if (tail) {
      const nextSeg = tail.split(/[_\-]/u)[0] || '';
      if (
        /^[A-Za-z][A-Za-z0-9]{1,11}$/u.test(nextSeg)
        && !NON_SEMANTIC_SHOT_SUFFIX_RE.test(nextSeg)
      ) {
        token = `${token}-${nextSeg.toUpperCase()}`;
      }
    }
    return normalizeEpisodeAndSepInShotToken(token);
  }

  // 2) 兼容 `EP10-CUSTOM01_描述_6s` 形态
  const mEpPrefix = base.match(/^(EP\d+[_\-][A-Za-z0-9]+?)(?:[_\-]V\d+)?(?=_|$)/iu);
  if (mEpPrefix) return normalizeEpisodeAndSepInShotToken(mEpPrefix[1]);

  // 3) 兼容纯序号 `001_开场.mp4`
  const mNum = base.match(/^(\d{1,4})(?=[_\-]|$)/u);
  if (mNum) return mNum[1];

  return normalizeEpisodeAndSepInShotToken(base);
}

export function parseCardChapter(cell) {
  const raw = String(cell ?? '').normalize('NFKC').replace(/[*\x60]/gu, '').trim();
  const label = raw.match(/^第\s*(\S+?)\s*章$/u)?.[1] ?? raw.match(/^Ch\s*(\d+)$/iu)?.[1] ?? raw;
  return parseZhOrArabicInt(label);
}

export function parseLedgerFirstChapter(cell) {
  const raw = String(cell ?? '').normalize('NFKC').replace(/[*\x60]/gu,'').trim();
  const leading = raw.match(/^(第\s*\S+?\s*章|Ch\s*\d+)\s*(?=[(/])/iu);
  return parseCardChapter(leading?.[1] ?? raw);
}

// 播出底线和创作区间分开。剧本只报估时风险，发行只拿实片与明确配置比较。
export function episodeTiming(policy={},episode) {
  const n=parseEpisodeNumber(episode);
  const guide=policy?.episodeDurationGuide??{}, waivers=policy?.durationWaivers??{};
  const waiver=n==null ? null : waivers[String(n)] ?? waivers['EP'+String(n).padStart(2,'0')] ?? waivers['EP'+n];
  const sec=value=>(typeof value==='number'||typeof value==='string') && Number.isFinite(+value) && +value>0 ? +value : null;
  const range=pair=>Array.isArray(pair) && pair.length===2 && pair.every(sec) && +pair[0]<=+pair[1] ? pair.map(Number) : null;
  const regular=range(guide.singleChapterSec),climax=range(guide.mergedOrClimaxSec);
  const baseMax=sec(policy?.approvedMaxDurationSec);
  return {regular,climax,baseMax,preferredMax:climax?.[1]??regular?.[1]??null,
    minSec:sec(waiver?.minSec)??sec(guide.minDurationSec),
    maxSec:sec(typeof waiver==='number'?waiver:waiver?.maxSec)??baseMax};
}
