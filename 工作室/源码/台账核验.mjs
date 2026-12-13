import { markdownTables } from './卡片表格.mjs';
import { parseCardChapter, parseLedgerFirstChapter, parseZhOrArabicInt, ZH_OR_ARABIC_NUM_PATTERN } from './连戏与批处理门禁.mjs';

const clean = s => typeof s === 'string' ? s.replaceAll('**','').trim() : '';
const missing = s => !s || /^(?:<[^>]+>|〈[^〉]+〉|待补(?:充)?|待填(?:写)?|未定|暂无|无|[-—]+)$/u.test(s);
const num = ZH_OR_ARABIC_NUM_PATTERN;
const zhSpan = new RegExp('^第\\s*('+num+')\\s*章?\\s*[-—–~至]\\s*第?\\s*('+num+')\\s*章$', 'u');

export function auditWorldStages({markdown} = {}) {
  const errors = [], warnings = [], metrics = {stages:0};
  for (const {line,headers,rows} of markdownTables(markdown ?? '')) {
    const idx = headers.findIndex(s => /^起始章(?:节)?(?:$|[（(])/u.test(s) || (s === '时点' && headers.includes('生效规则与限制')));
    if (idx < 0) continue;
    if (headers.filter(s => s.startsWith('起始章')).length > 1) errors.push('L'+line+' 起始章列重复');
    let previous = 0;
    for (const {line,cells} of rows) {
      const field = clean(cells[idx]).normalize('NFKC').replace(/章起$/u,'章');
      const span = zhSpan.exec(field) ?? /^Ch\s*(\d+)\s*[-—–~至]\s*(?:Ch\s*)?(\d+)$/iu.exec(field);
      const n = span ? parseZhOrArabicInt(span[1]) : parseCardChapter(field);
      if (span && (!(n > 0) || !(parseZhOrArabicInt(span[2]) >= n))) {
        errors.push('L'+line+' 世界观章节区间倒序或无效');
        continue;
      }
      if (!Number.isSafeInteger(n) || n < 1 || cells.length !== headers.length) {
        errors.push('L'+line+' 起始章或列数无效');
        continue;
      }
      if (n < previous) errors.push('L'+line+' 世界观起始章倒序');
      if (n === previous) warnings.push('L'+line+' 同章生效，请核对是否合并');
      previous = n;
      metrics.stages++;
    }
  }
  if (!metrics.stages) errors.push('未找到有效的起始章记录');
  return {errors,warnings,metrics};
}

const columns = [
  ['编号',/^(?:道具)?编号$/u], ['名称',/^(?:道具)?名称$/u], ['首次出现章',/^(?:首次出现章|首现章|起始章)/u],
  ['母版',/视觉参考|资产号|母版|净底图/u], ['材质',/材质|^核心特性与使用限制$/u], ['持有人',/持有|归属/u],
];

function propRecords(markdown, errors, warnings) {
  const records = new Map();
  for (const {line,headers,rows} of markdownTables(markdown)) {
    const cols = columns.map(([,pattern]) => headers.findIndex(s => pattern.test(s)));
    if (cols.filter(idx => idx >= 0).length < 2) continue;
    const bad = columns.find(([,pattern]) => headers.filter(s => pattern.test(s)).length !== 1);
    if (bad || new Set(cols).size !== cols.length) {
      errors.push('L'+line+' 道具表列缺失、重复或重叠 '+(bad?.[0] ?? ''));
      continue;
    }
    if (!headers[cols[4]].includes('材质')) warnings.push('L'+line+' 旧表未单列材质，请核对核心特性');
    for (const {line,cells} of rows) {
      const prefix='L'+line+' ';
      const values=cols.map(idx => clean(cells[idx]));
      const [id,,first,master] = values;
      if (cells.length !== headers.length) errors.push(prefix+'道具列数与表头不符');
      values.forEach((value,i) => {
        if (i !== 3 && !(i === 5 && value === '无') && missing(value)) errors.push(prefix+columns[i][0]+'待填');
      });
      const n = parseLedgerFirstChapter(first);
      if (n > 0 && n !== parseCardChapter(first)) warnings.push(prefix+'首现章附注或并列章号，请核对起始章');
      if (!Number.isSafeInteger(n) || n < 1) errors.push(prefix+'首次出现章无效');
      if (records.has(id)) errors.push(prefix+'道具编号重复');
      if (!missing(id)) records.set(id,{prefix,master,uses:[],required:/[\[【](?:视觉锚点|情感锚点|核心因果)[\]】]/u.test(cells.join(' '))});
    }
  }
  if (!records.size) errors.push('未识别道具台账记录');
  return records;
}

function collectUses(items, records, errors, warnings) {
  if (items === undefined) return;
  if (!Array.isArray(items)) { errors.push('items 须为分镜数组'); return; }
  const seen = new Set();
  items.forEach((item,i) => {
    const seg = clean(item?.seg);
    const at = '分镜'+(i+1)+' ';
    if (!seg || seen.has(seg) || !Array.isArray(item.props)
      || (item.refs !== undefined && (!Array.isArray(item.refs) || item.refs.some(r => !r || typeof r !== 'object' || Array.isArray(r))))) {
      errors.push(at+'镜号重复或缺少有效的 seg、props 或 refs');
      return;
    }
    seen.add(seg);
    const images = item.refs?.filter(r=>r.mediaType === 'image') ?? [];
    const frame = r => Boolean(clean(r.asset_id ?? r.assetId) || clean(r.rel ?? r.file ?? r.path)) &&
      (r.isKeyFrame === true || r.is_key_frame === true || /^(?:完整|合成|生成)?(?:首帧|起始帧|定帧|first[_-]?frame|key[_-]?frame)/iu.test(clean(r.role)));
    const used = new Set();
    for (const value of item.props) {
      const {id,core=false,inStartFrame=false} = typeof value === 'string' ? {id:value} : value ?? {};
      const record = records.get(clean(id));
      if (!record || used.has(record) || typeof core !== 'boolean' || typeof inStartFrame !== 'boolean') {
        errors.push(at+'道具未登记、重复或标记无效');
        continue;
      }
      used.add(record);
      record.required ||= core;
      const combined = inStartFrame && images.some(frame);
      if (inStartFrame && !combined) warnings.push(at+'标记已合首帧但未见首帧图片');
      const ids = record.master.match(/(?<![A-Za-z0-9_-])(?:[A-Z0-9_-]+-)?(?:PROP|MEDIA)-\d+(?![A-Za-z0-9_-])/gu) ?? [];
      const direct = images.some(r => {
        const asset = clean(r.asset_id ?? r.assetId);
        const file = clean(r.rel ?? r.file ?? r.path).replaceAll('\\','/');
        return !frame(r) && ((asset && (record.master === asset || ids.includes(asset))) || (file && record.master.replaceAll('\\','/') === file));
      });
      if (direct && combined) warnings.push(at+'已合首帧，单品图可能重复占槽');
      record.uses.push(direct || combined);
    }
  });
}

// 单品是否净底、首帧是否真的包含该物，仍需比对画面。只按显式出镜清单计数。
export function auditPropLedger({ markdown, items } = {}) {
  const errors = [], warnings = [];
  const records = propRecords(markdown ?? '', errors, warnings);
  collectUses(items,records,errors,warnings);
  const metrics = {props:records.size,required:0,bound:0};
  for (const {prefix,master,required,uses} of records.values()) {
    const needed = required || uses.length >= 2;
    if (needed) metrics.required++;
    if (missing(master)) (needed ? errors : warnings).push(prefix+'道具母版待补');
    else if (needed && uses.some(Boolean)) metrics.bound++;
    else if (needed) warnings.push(prefix+'未见单品图或已合首帧的对应实绑，请核对');
  }
  if (items === undefined) warnings.push('未提供分镜清单，未核跨镜道具');
  return {errors,warnings,metrics};
}