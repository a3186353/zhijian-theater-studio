import { parseZhOrArabicInt, ZH_OR_ARABIC_NUM_PATTERN } from './连戏与批处理门禁.mjs';

const positive = n => Number.isSafeInteger(n) && n > 0;
const heading = new RegExp('^ {0,3}###\\s*第\\s*(' + ZH_OR_ARABIC_NUM_PATTERN + ')\\s*章', 'u');
const reference = new RegExp('(承|后见)\\s*[:：]?\\s*(?:Ch\\s*(\\d+)(?![a-z0-9])|第\\s*(' + ZH_OR_ARABIC_NUM_PATTERN + ')\\s*章)', 'giu');
const lineRange = /[（(]\s*L(\d+)(?:\s*[至—–~～-]\s*L?(\d+))?\s*[）)]/giu;
const quoted = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu;

function indexSections(markdown) {
  const sections = [];
  let section, field, fence, title;
  for (const raw of markdown.replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    const delimiter = raw.match(/^ {0,3}(\x60{3,}|~{3,})/u)?.[1];
    if (fence) {
      if (delimiter?.startsWith(fence) && raw.trim() === delimiter) fence = null;
      continue;
    }
    if (delimiter) { fence = delimiter; continue; }
    if (!section && /^ {0,3}#\s+/u.test(raw)) title ??= raw;
    const h = raw.match(heading);
    if (h) {
      section = { chapter: parseZhOrArabicInt(h[1]), heading: raw, event: '', quotes: '', links: '' };
      sections.push(section);
      field = null;
    } else if (section) {
      const row = raw.trim().replace(/^[-+•*]\s+/u, '').replace(/\x60(?=[（(]L)|(?<=[）)])\x60/giu, '');
      const fieldMatch = row.match(/^[*_]*(核心事件|(?:原著必保)?金句(?:与亮点反应|\s*[&＆]\s*精彩弹幕)?|伏笔(?:埋设与跨章回收)?)[*_]*\s*[：:](.*)$/u);
      if (fieldMatch) {
        field = fieldMatch[1] === '核心事件' ? 'event' : fieldMatch[1].startsWith('伏笔') ? 'links' : 'quotes';
        section[field] += '\n' + fieldMatch[2];
      } else if (field && /^\s+\S/u.test(raw)) section[field] += '\n' + row;
      else if (row) field = null;
    }
  }
  return { sections, title };
}

function checkQuotes(section, source, range, report) {
  const { errors, warnings, metrics } = report;
  const where = 'Ch' + section.chapter;
  const text = section.quotes;
  const marks = [...text.matchAll(lineRange)];
  if (marks.length < 1 || marks.length > 3) warnings.push(where + ' 金句宜摘录 1–3 条并标原著行号');
  let pos = 0;
  for (const m of marks) {
    const first = Number(m[1]), last = Number(m[2] ?? m[1]);
    const item = text.slice(pos, m.index).replace(/^[\s、，,；;。/]+/u, '').trim();
    pos = m.index + m[0].length;
    const label = where + ' 摘录 L' + first + '–L' + last;
    if (!positive(first) || !positive(last) || last < first ||
        (range && (first < range[0] || last > range[1])) ||
        (source && (first < source.startLine || last >= source.startLine + source.lines.length))) {
      errors.push(label + ' 行号越界或倒序');
      continue;
    }
    const phrase = item.replace(/^(?:[①②③]|\d+[.、])\s*/u, '').replace(/^.{1,20}?[：:]\s*(?=[“「『"])/u, '');
    const excerpt = phrase.replace(/^(?:“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"]*)")$/u, '$1$2$3$4').trim();
    if (!excerpt) { warnings.push(label + ' 未辨认出对应原话'); continue; }
    if (!source) continue;
    const lines = source.lines.slice(first - source.startLine, last - source.startLine + 1);
    const needle = excerpt.replace(/\n/gu, '');
    if (lines.join('').includes(needle) || lines.join(' ').includes(needle)) metrics.verifiedQuotes++;
    else if (phrase.match(quoted)?.length > 1 || /[“「『"]/u.test(phrase) && phrase === excerpt)
      warnings.push(label + ' 包含注释或多句，待分条核对');
    else errors.push(label + ' 与对应原文不符');
  }
  if (marks.length && /[\p{L}\p{N}]/u.test(text.slice(pos))) warnings.push(where + ' 有未标行号的摘录或说明待核');
}

// chapters 只需本次提供的分章。未提供的跨卷章节不可推断为不存在。
export function auditChapterIndex({ markdown, chapters = [], currentChapter, totalChapters } = {}) {
  const errors = [], warnings = [], metrics = { chapters: 0, verifiedQuotes: 0, references: 0 };
  const result = { errors, warnings, metrics };
  if (typeof markdown !== 'string' || !markdown.trim()) errors.push('缺少逐章索引卡正文');
  if (!Array.isArray(chapters)) errors.push('章节元信息须为数组');
  if ([currentChapter, totalChapters].some(n => n !== undefined && !positive(n)) || currentChapter > totalChapters)
    errors.push('剧本进度或完本总章数无效');
  if (errors.length) return result;
  const sources = new Map();
  for (const c of chapters) {
    if (!positive(c?.chapter) || c.chapter > totalChapters || !positive(c.startLine) || sources.has(c.chapter) ||
        !Array.isArray(c.lines) || !c.lines.length || !positive(c.startLine + c.lines.length - 1) ||
        c.lines.some(line => typeof line !== 'string' || /[\r\n]/u.test(line))) {
      errors.push('章节元信息无效或章号重复');
      return result;
    }
    sources.set(c.chapter, c);
  }
  const { sections, title } = indexSections(markdown);
  metrics.chapters = sections.length;
  if (!sections.length || sections.some(s => !positive(s.chapter))) {
    errors.push('缺少有效的逐章索引章号');
    return result;
  }
  const first = sections[0].chapter, last = sections.at(-1).chapter;
  const declared = title?.match(/Ch\s*(\d+)\s*[至—–~～-]\s*(?:Ch\s*)?(\d+)/iu);
  if (declared && (first !== Number(declared[1]) || last !== Number(declared[2]))) errors.push('卷标题范围与首末章不符');
  if (sections.length > 20 || (sections.length < 10 && last !== totalChapters)) warnings.push('每卷宜覆盖 10–20 章，完本尾卷可不足 10 章');
  if (currentChapter !== undefined && last !== totalChapters && last - currentChapter < 10)
    warnings.push('本卷末章较剧本进度超前不足 10 章，需核对后续卷');
  const numbers = new Set(sections.map(s => s.chapter));
  if (numbers.size !== sections.length) errors.push('索引卡章号重复');
  let prev, previousEnd;
  for (const s of sections) {
    const n = s.chapter, where = 'Ch' + n;
    if (n > totalChapters) errors.push(where + ' 章号越界');
    if (prev && n < prev) errors.push(where + ' 章号倒序');
    if (prev && n > prev + 1) warnings.push(where + ' 前有缺章');
    prev = n;
    const source = sources.get(n);
    if (!source) warnings.push(where + ' 缺正文，未核原文与行号');
    const m = [...s.heading.matchAll(lineRange)].at(-1);
    const range = m ? [Number(m[1]), Number(m[2] ?? m[1])] : null;
    if (!range) warnings.push(where + ' 章标题缺原著行号');
    else {
      const [a, b] = range;
      if (!positive(a) || !positive(b) || a > b || a <= previousEnd) errors.push(where + ' 章行号无效、倒序或重叠');
      if (source && (a !== source.startLine || b !== source.startLine + source.lines.length - 1))
        errors.push(where + ' 章行号与分章元信息不符');
      previousEnd = b;
    }
    const sentences = s.event.replace(quoted, '引文').split(/[。！？!?]+/u).filter(t => t.trim());
    if (!sentences.length || sentences.length > 2) warnings.push(where + ' 核心事件宜为 1–2 句');
    checkQuotes(s, source, range, result);
    const links = s.links.replace(quoted, '').normalize('NFKC');
    if (/(?:后见|承)\s*[:：]?\s*(?:Ch(?!\s*\d+(?![a-z0-9]))|第\s*[Xx?？])/iu.test(links)) warnings.push(where + ' 伏笔章号未识别');
    for (const ref of links.matchAll(reference)) {
      const to = parseZhOrArabicInt(ref[2] ?? ref[3]);
      const label = where + ' ' + ref[1] + ' Ch' + to;
      metrics.references++;
      if (!positive(to) || to > totalChapters) errors.push(label + ' 章号越界');
      else if (ref[1] === '承' && to > n && !/(?:^|[\n(：:])\s*$/u.test(links.slice(0,ref.index))) warnings.push(label + ' 叙述中承接方向待核');
      else if (ref[1] === '承' ? to >= n : to <= n) errors.push(label + ' 伏笔方向错误');
      else if (!numbers.has(to) && !sources.has(to)) warnings.push(label + ' 未见引用章，待核');
    }
  }
  return result;
}
