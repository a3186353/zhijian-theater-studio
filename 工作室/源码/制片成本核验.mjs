import { markdownTables } from './卡片表格.mjs';
import { summarizeAttempts } from './返修决策.mjs';

const columns = ['开工前余额','在途+本批预计上界','完工后实测余额','实耗积分','成片有效秒数','每有效秒成本/重抽率'];
const clean = text => text.normalize('NFKC').replace(/^\*\*(.+)\*\*$/u,'$1').trim();
const points = /^(?:pts?|积分|点)?$/iu;
const seconds = /^(?:s|秒)?$/iu;
const perSecond = /^(?:pts?|积分|点)\s*\/\s*(?:秒|s)$/iu;

// 保留原小数位，按填写的精度核对，避免 201 / 200 舍入为 1.00。
function decimal(text, unit) {
  if (text.length > 128) return null;
  const m = text.match(/^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d+))?\s*(.*)$/u);
  if (!m || !unit.test(m[3])) return null;
  const fraction = m[2] ?? '';
  return { n:BigInt(m[1].replaceAll(',','') + fraction), d:10n ** BigInt(fraction.length) };
}
const add = (a,b) => ({n:a.n*b.d+b.n*a.d, d:a.d*b.d});
const diff = (a,b) => a.n*b.d-b.n*a.d;

function readCap(text, error, clipBilling) {
  const [expr,total,...extra] = text.split('=');
  if (extra.length || text.length > 512) return null;
  let sum = {n:0n,d:1n};
  for (const term of expr.split('+')) {
    const value = term.trim().replace(/^(?:在途(?:任务)?|本批(?:预计上界)?)\s*:?\s*/u,'');
    const parts = value.split(/\s*[×*x]\s*/iu);
    let amount = decimal(value,points);
    if (parts.length === 2) {
      const perClip = parts[0].endsWith('条');
      const count = decimal(parts[0],perClip ? /^条$/u : /^(?:秒|s)$/iu);
      const rate = decimal(parts[1],perClip ? /^(?:pts?|积分|点)\s*\/\s*条$/iu : perSecond);
      if (!count || !rate) return null;
      if (count.n < 0n || rate.n < 0n || (perClip && count.n % count.d)) {
        error('上界计费数量或单价无效');
        return null;
      }
      if (clipBilling !== undefined && /^本批/u.test(term.trim()) && perClip !== clipBilling) {
        error('本批乘式单位与通道计费口径不符');
      }
      amount = {n:count.n*rate.n,d:count.d*rate.d};
    }
    if (!amount) return null;
    if (amount.n < 0n) {
      error('在途或本批上界为负');
      return null;
    }
    sum = add(sum,amount);
  }
  if (total !== undefined) {
    const stated = decimal(total.trim(),points);
    if (!stated) return null;
    if (diff(sum,stated)) error('在途与本批上界合计不符');
  }
  return sum;
}

function readResult(field) {
  if (field.length > 512) return {};
  // “/”也可能属于积分/秒，只在右边明确为重抽字段时切开。
  const split = field.search(/[·;]|,\s+|(?:\/\s*|\s+)(?=重抽|—|待填|[+-]?\d+(?:\.\d+)?\s*%$)/u);
  const costText = split < 0 ? field : field.slice(0,split).trim();
  const rateText = (split < 0 ? field : field.slice(split+1)).trim().replace(/^重抽率?\s*:?\s*/u,'');
  const cost = decimal(costText,perSecond) ?? decimal(costText,/^$/u);
  const rate = decimal(rateText,/^%$/u);
  return {cost, rate};
}

export function auditProductionCost({markdown,attempts} = {}) {
  const errors = [], warnings = [], metrics = {rows:0,budgets:0,costs:0,rates:0};
  for (const {headers,line,rows} of markdownTables(typeof markdown==='string' ? markdown : '')) {
    const names = headers.map(s=>clean(s).replace(/\s/gu,'').replace(/^每有效秒成本$/u,columns[5]));
    const indexes = columns.map(s=>names.indexOf(s));
    if (indexes.filter(i=>i>=0).length < 3) continue;
    if (indexes.some(i=>i<0 || names.lastIndexOf(names[i])!==i)) {
      errors.push('L'+line+' 成本台账核算列缺失或重复');
      continue;
    }
    for (const row of rows) {
      const error = message => errors.push('L'+row.line+' '+message);
      const warn = message => warnings.push('L'+row.line+' '+message);
      if (row.cells.length !== headers.length) { error('成本台账列数与表头不符'); continue; }
      const fields = indexes.map(i=>clean(row.cells[i]));
      if (fields.every(value=>/^(?:<[^<>]+>|[-—]*)$/u.test(value))) continue;
      metrics.rows++;
      const label = clean(row.cells[names.indexOf('通道与计费口径')] ?? '');
      const byTime = /\b(?:HappyWan|Magi-2)\b/iu.test(label);
      const byClip = /\bToonflow\s+Seedance(?:\s+2\.5)?\b(?!\s*\d)/iu.test(label);
      const secondsLabel = label.includes('按秒'), clipLabel = label.includes('按条');
      const clear = byTime !== byClip && secondsLabel !== clipLabel && !/不|非|禁|若|或|候选|备选|待定|[?？]/u.test(label);
      if (clear) {
        if (byTime !== secondsLabel) error('通道与计费口径不符');
      } else warn('通道或计费口径不唯一，仅核对已列金额');
      const amount = (i,unit) => {
        const value = decimal(fields[i],unit);
        if (!value) warn(columns[i]+'未填或单位不明，未核');
        else if (value.n < 0n) { error(columns[i]+'为负'); return null; }
        return value;
      };
      const start=amount(0,points), cap=readCap(fields[1],error,clear ? byClip : undefined);
      const end=amount(2,points), spent=amount(3,points), duration=amount(4,seconds);
      if (!cap) warn('在途与本批预计上界未填或口径不明，未核预算');
      if (start && cap) {
        metrics.budgets++;
        if (diff(start,cap)<0n) error('开工前余额不足以覆盖在途与本批上界');
      }
      if (start && end && spent && diff(start,add(end,spent))) warn('余额差与实耗不符，请核对充值或共享批次');
      if (spent && cap && diff(spent,cap)>0n) warn('实耗超过预计上界，请核对批次范围');
      const {cost, rate} = readResult(fields[5]);
      if (!rate) { /* 已取消手填重抽率 */ }
      else if (rate.n<0n) error('重抽率为负');
      else if (rate.n>100n*rate.d) warn('重抽率超过 100%，请核对分母口径');
      else warn('旧表重抽率仅供参考，按同批已结算付费条次核算');
      if (duration?.n === 0n) {
        if (cost) error('有效秒数为零，均价未定义，不能填数值');
        else warn('有效秒数为零，均价未定义');
      } else if (!cost) warn('每有效秒成本未填或单位不明，未核均价');
      else if (cost.n<0n) error('每有效秒成本为负');
      else if (duration && spent) {
        metrics.costs++;
        const numerator = spent.n*duration.d*cost.d;
        const denominator = spent.d*duration.n;
        if ((2n*numerator+denominator)/(2n*denominator)!==cost.n) error('每有效秒均价与实耗积分及有效秒数不符');
      }
    }
  }
  if (attempts !== undefined) {
    try {
      const costs=summarizeAttempts(attempts);
      metrics.byChannel=costs.groups;
      metrics.rates=costs.groups.length;
      if (costs.unknown) warnings.push(costs.unknown+' 条缺结算证据，重抽率仅覆盖已核条次');
    } catch(err) { errors.push(err.message); }
  }
  if (!metrics.rows && !metrics.rates) errors.push('未找到可核的成本台账行');
  return {errors,warnings,metrics};
}
