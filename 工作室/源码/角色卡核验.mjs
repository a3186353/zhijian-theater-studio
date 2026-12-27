import { rawTableCells } from './卡片表格.mjs';

// 按备稿和盲审都能读回的单行格式核验，不展开 YAML 标签或多行值。
function textValue(raw) {
  const s = raw.trim();
  const quote = s[0];
  const quoted = quote === '"' || quote === "'";
  if (quoted && (s.length < 2 || !s.endsWith(quote) || s.slice(1, -1).includes(quote))) return '';
  if (!quoted && /(?:^\||["']$|^(?:null|true|false|~|[+-]?\d+(?:\.\d+)?)$)/iu.test(s)) return '';
  const value = quoted ? s.slice(1, -1).trim() : s;
  return /[<>{}\[\]#\\,，、/]/u.test(value) ? '' : value;
}

function checkSource(rows, label, field, warnings) {
  const values = rows.filter(([key]) => field.test(key)).map(([, body]) => body);
  const marker = /第\s*(?![0零〇]+\s*[章节场行])[一二三四五六七八九十百千两零〇\d]+\s*[章节场行]|(?<![0零〇])(?:章|场|行号?)\s*[:：]?\s*0*[1-9]\d*|(?<![a-z])(?:Ch|L|S|SC|Scene)\s*0*[1-9]\d*\b/iu;
  if (!values.length || values.some(body => !marker.test(body))) {
    warnings.push(label + ' 未识别到章号、行号或场次，请核对出处');
  } else if (values.some(body=>!/[\p{L}\p{N}]/u.test(body.replace(marker,'').replace(/出处|见原文/gu,'')))) {
    warnings.push(label+' 只有出处，缺人物事实或可演的行为界限');
  }
}

export function auditCharacterCard({ markdown } = {}) {
  const errors = [], warnings = [], metrics = { firstChapter: null, aliasCount: null };
  const report = { errors, warnings, metrics };
  const lines = typeof markdown === 'string' ? markdown.replace(/^\uFEFF/u, '').split(/\r?\n/u) : [];
  const end = lines.findIndex((line, i) => i > 0 && line.startsWith('---'));
  if (lines[0] !== '---' || end < 2 || lines[end].trimEnd() !== '---') {
    errors.push('角色卡须以完整的 --- 元数据块开头');
    return report;
  }

  const header = lines.slice(1, end);
  if (header.some(line => /[\r\u2028\u2029]/u.test(line))) {
    errors.push('角色卡元数据含非标准换行，无法可靠识别 first_chapter');
    return report;
  }
  const field = key => {
    const pattern = new RegExp('^' + key + '[ \\t]*:[ \\t]*(.*)$', 'u');
    const token = new RegExp('^\\s*' + key + '(?:\\s*:|\\s*$)', 'u');
    const rows = header.filter(line => token.test(line));
    if (rows.length > 1) errors.push(key + ' 字段重复');
    return rows.length === 1 ? pattern.exec(rows[0])?.[1].trim() ?? '' : '';
  };
  // 备稿取整数前缀，盲审要求独占一行。只接受两者读数相同的正整数。
  const first = field('first_chapter');
  if (/^\d+$/u.test(first) && Number.isSafeInteger(+first) && +first > 0) metrics.firstChapter = +first;
  else errors.push('first_chapter 须为单行无引号正整数，不可附加单位或注释');

  const asset = textValue(field('asset_id'));
  if (asset === '未登记') warnings.push('角色资产未登记');
  else if (/^(?:id|asset_?id|待填|未定)$/iu.test(asset)) warnings.push('角色资产号仍为占位');
  else if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(asset)) errors.push('asset_id 须填写资产号或未登记');
  const name = textValue(field('name'));
  if (!name) errors.push('name 须为非空主名');
  const raw = field('aliases').match(/^\[(.*)\]$/u)?.[1];
  const aliases = raw?.trim() ? raw.split(/[,，、/]/u).map(textValue) : [];
  if (raw === undefined || aliases.includes('')) errors.push('aliases 须写成单行数组，别名不能为空，无别名时填 []');
  else {
    metrics.aliasCount = aliases.length;
    if (new Set(aliases).size !== aliases.length) warnings.push('别名列表中有重复项');
  }

  // 旧卡可没有表头，不能要求先出现 Markdown 分隔行。
  const rows = [];
  let fence;
  for (const line of lines.slice(end + 1)) {
    const text = line.trim();
    if (fence) {
      if (fence.test(text)) fence = undefined;
      continue;
    }
    const block = /^(\x60{3,}|~{3,})/u.exec(text)?.[1];
    if (block) {
      fence = new RegExp('^' + block[0] + '{' + block.length + ',}$', 'u');
      continue;
    }
    if (!text.startsWith('|')) continue;
    const [key = '', body = ''] = rawTableCells(text);
    rows.push([key.replace(/\*\*/gu, '').trim(), body]);
  }
  checkSource(rows, '身份定位', /身份定位/u, warnings);
  checkSource(rows, '可检查底线', /底线/u, warnings);
  return report;
}
