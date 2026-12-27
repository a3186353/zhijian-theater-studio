import { verifiedFile } from './分集批次.mjs';
import { probeMedia, resolveMediaBinaries } from './后期/环境与锁.mjs';

const text = v => typeof v === 'string' && !!v.trim();
export const repairReason = v => text(v) && !/^(?:待补|待核|无|未试|已试|失败|全坏|重来|同上|n\/a|<[^>]*>)?[\p{P}\s]*$/iu.test(v.trim());
const validWindow = (window,duration) => Array.isArray(window) && window.length === 2 &&
  window.every(Number.isFinite) && window[0] >= 0 && window[1] > window[0] && window[1] <= duration + 0.001;

// 共用已记录的条次。方案标题改名不清零，按同一上游镜的成败记，历史缺口不推算为第一次。
export function repairHistory(records, seg) {
  const attempts = records.filter(r => r.seg === seg);
  const ids = new Set();
  let failures = 0, unknown = !attempts.length;
  for (const row of attempts) {
    if (!text(row.recordId) || ids.has(row.recordId)) throw Error(seg + ' 返修记录 ID 缺失或重复');
    ids.add(row.recordId);
    if (row.track !== 'B' && row.track !== 'B轨') {
      if (!['A','A轨'].includes(row.track) || !['passed','failed'].includes(row.result)) unknown = true;
      continue;
    }
    if (row.result === 'passed') failures = 0;
    else if (row.result === 'failed') failures++;
    else unknown = true;
  }
  return {attempts, failures, unknown};
}

export function inspectRepairs(ctx, data, scope, probe = file => {
  const bins = resolveMediaBinaries();
  return probeMedia(bins.ffprobe, file, bins.env);
}) {
  const errors = [], records = data.priorTakes || [];
  for (const shot of data.shots || []) {
    if (!scope.pending.includes(shot.seg)) continue;
    const fix = shot.repair;
    const seg = fix?.from || shot.seg;
    if (!fix && !records.some(r => r.seg === seg) && !data.retakePlan?.pending?.includes(seg)) continue;
    const stop = msg => errors.push('[返修] ' + shot.seg + ' ' + msg);
    if (!fix || !repairReason(fix.openFilm) || !['split','local','full'].includes(fix.scope)) {
      stop('先试 OpenFilm 保画、保声或绕剪。仍需补拍时说明剩余问题和范围');
      continue;
    }
    const {attempts, failures, unknown} = repairHistory(records,seg);
    const current = attempts.at(-1);
    if (unknown || !current?.source?.sha256 || current.source.sha256 !== fix.sourceSha256 ||
        !seg.startsWith((data.episode??data.ep) + '-')) { stop('缺条次结果或原片已变，回查同镜最近回片'); continue; }
    if (failures >= 2 && fix.scope !== 'split') stop('B 轨连败两次，须降维拆短');
    try {
      const media = probe(verifiedFile(ctx.dir,current.source,seg));
      const end = media.videoDuration || media.duration;
      if (!media.hasVideo || !Number.isFinite(end) || end <= 0) throw Error('缺可读原片');
      if (fix.scope === 'split' && (!(Number(shot.duration)>0 && Number(shot.duration)<end) || shot.seg === seg))
        stop('拆短须另列更短子镜并指回原镜');
      if (fix.scope==='local' && String(shot.contentProfile??shot.拍摄重点??'').trim()!=='视频局改' &&
          !(Number(shot.duration)>0 && Number(shot.duration)<end-0.001))
        stop('补镜须短于原片。平台视频局改须明确选用视频局改，暂不派生');
      if (fix.scope==='full' && !repairReason(fix.allUnusable)) stop('缺整条不可用理由');
      if (fix.scope!=='full' || fix.badWindowSec!==undefined) {
        if (!validWindow(fix.badWindowSec,end)) stop('坏窗须在原片时长内');
        else {
          const whole=fix.badWindowSec[0]===0 && fix.badWindowSec[1]>=end-0.001;
          if (fix.scope==='full' && !whole) stop('有好段时只补坏窗，禁止整条重抽');
          if (fix.scope==='local' && whole) stop('局改范围覆盖整条，核实坏窗或改为拆短');
        }
      }
    } catch (e) { stop(e.message); }
  }
  return errors;
}

// 只按渠道和计费单位内的正式扣款统计。未结算、估价与零积分导出不充当已付费尝试。
export function summarizeAttempts(rows = []) {
  const groups = new Map(), seen = new Set();
  let unknown = 0;
  for (const r of rows) {
    if (!text(r.recordId) || !text(r.channel) || !text(r.unit) || r.settled !== true ||
        !Number.isFinite(r.charged) || r.charged < 0 || typeof r.retry !== 'boolean') { unknown++; continue; }
    const id = JSON.stringify([r.channel,r.recordId]);
    if (seen.has(id)) throw Error('扣款记录重复 ' + r.recordId);
    seen.add(id);
    if (!r.charged) continue;
    const key = JSON.stringify([r.channel,r.unit]);
    const g = groups.get(key) ?? {channel:r.channel, unit:r.unit, paid:0, retries:0, spent:0};
    g.paid++;
    g.retries += Number(r.retry);
    g.spent += r.charged;
    groups.set(key,g);
  }
  return { unknown, groups:[...groups.values()].map(g=>({...g,retryRate:g.retries/g.paid})) };
}
