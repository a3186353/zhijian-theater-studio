import { posix } from 'node:path';
import policy from '../../配置/提示词策略.json' with { type: 'json' };
import { markdownTables } from './卡片表格.mjs';

const maxSeconds = policy.参考音频总长上限秒;
const unbound = /^(?:强情绪|单人|弹幕|走|采用|无锚点(?:设计)?|voice\s*design|\s)+$/iu;
const singleUse = /^(?:(?:BreezeBlue|用于|强情绪|纯|2D)\s*)*(?:单人弹幕|固定克隆|固定音色复刻|固化\s*\.breeze)$/iu;
const key = file => posix.normalize(file.trim().replaceAll('\\', '/')).toLowerCase();
const missing = text => /^(?:|[-—–]+|无|未填|待定|空|n\/a|null|<[^>]+>)$/iu.test(text);

function indexSamples(samples, errors) {
  const index = new Map();
  if (!Array.isArray(samples)) {
    errors.push('samples 应为数组');
    return index;
  }
  for (const [i, s] of samples.entries()) {
    const label = '样音 #' + (i + 1);
    if (typeof s?.file !== 'string' || !s.file.trim() ||
        !Number.isFinite(s.durationSec) || s.durationSec <= 0 ||
        (s.group !== undefined && typeof s.group !== 'boolean') ||
        (s.integratedLufs !== undefined && !Number.isFinite(s.integratedLufs)) ||
        (s.source !== undefined && !['frozen', 'episode', 'guide'].includes(s.source))) {
      errors.push(label + ' 元数据无效，请核对 file、durationSec、group、integratedLufs 及 source');
      continue;
    }
    const path = key(s.file);
    if (index.has(path)) {
      errors.push(label + ' 路径重复，无法唯一匹配');
      index.set(path, null);
    } else index.set(path, s);
  }
  return index;
}

function checkSettings(text, mode, warn) {
  if (missing(text)) return;
  const cleaned = String(text).replace(/`/gu, '').trim();
  const pair = /^(?:cfg\s*[:=：]?\s*)?(\d+(?:\.\d+)?)(?:\s*[-–—~～]\s*(\d+(?:\.\d+)?))?(?:\s*\/\s*(?:temp\s*[:=：]?\s*)?\d+(?:\.\d+)?(?:\s*[-–—~～]\s*\d+(?:\.\d+)?)?)?$/iu.exec(cleaned);
  if (!pair) return warn('参数格式未识别，请复核 cfg / temp');
  const cfgLow = Number(pair[1]);
  const cfgHigh = pair[2] !== undefined ? Number(pair[2]) : cfgLow;
  if (cfgHigh < cfgLow) return warn('参数区间逆序，请复核 cfg');
  if (/固定克隆|固定音色复刻/u.test(mode)) {
    if (cfgLow < 1.0 || cfgHigh > 1.75) warn('固定复刻建议 cfg 1.0–1.75');
  } else if (/强情绪/u.test(mode) && /无锚点|voice\s*design/iu.test(mode)) {
    if (cfgLow < 1.35 || cfgHigh > 1.75) warn('强情绪设计建议 cfg 1.35–1.75');
  } else if (/平叙/u.test(mode) && (cfgLow < 1.15 || cfgHigh > 1.4)) warn('平叙建议 cfg 1.15–1.40');
}

// 只比已声明的声源。同一角色在不同身份阶段、电话和现场可各留一个基准。
export function changedVoices(shots) {
  const latest=new Map(),changes=[];
  for (const shot of shots) for (const [index,r] of (shot.refs??[]).entries()) {
    if (r?.mediaType!=='audio' || !r.sha256) continue;
    const who=r.voiceKey || (r.characterIds?.length===1?r.characterIds[0]:r.speaker||r.role);
    if (!who || /^(?:音色|音频|样音|音效|环境声|配乐|音色参考)$/u.test(who)) continue;
    const scope=[who,r.voiceStage,r.voiceField].filter(Boolean).join(' · ');
    const next={seg:shot.seg,order:index+1,sha256:r.sha256};
    const prev=latest.get(scope);
    if (prev && prev.sha256!==next.sha256) changes.push({scope,prev,next});
    latest.set(scope,next);
  }
  return changes;
}

export function auditVoiceTable({ markdown, samples = [], shots } = {}) {
  const errors = [], warnings = [], metrics = { rows: 0, matched: 0, ids: 0 };
  const index = indexSamples(samples, errors);
  if (shots!==undefined) {
    if (!Array.isArray(shots)||shots.some(r=>!r?.seg||!Array.isArray(r.refs))) errors.push('声源对照需要有镜号及实绑的 shots');
    else {
      metrics.换源=changedVoices(shots);
      for (const {scope,prev,next} of metrics.换源) warnings.push(scope+' 换源 '+prev.seg+' → '+next.seg+'，并听两句核身份和声场');
    }
  }
  for (const {headers, rows} of markdownTables(typeof markdown === 'string' ? markdown : '')) {
    const isBinding = h => /^(?:锁定母版(?:\s*[/／]\s*voice_id(?:\s*[/／]\s*实采样本)?)?|voice_id)(?:\s*[（(][^()（）]*[）)])?$/iu.test(h);
    const binding = headers.findIndex(isBinding);
    if (binding < 0) continue;
    if (headers.filter(isBinding).length !== 1) {
      warnings.push('声线绑定列不唯一，该表未核');
      continue;
    }
    const strategy = headers.findIndex(h => /^(?:默认)?出声策略$/u.test(h));
    const settings = headers.findIndex(h => /cfg(?:\s*\/\s*temp)?/iu.test(h));
    for (const {line, cells} of rows) {
      if (cells.every(missing)) continue;
      if (cells.length !== headers.length) { errors.push('第 ' + line + ' 行 声线表列数不匹配'); continue; }
      metrics.rows++;
      const warn = msg => warnings.push('第 ' + line + ' 行 ' + msg);
      const fail = msg => errors.push('第 ' + line + ' 行 ' + msg);
      const raw = (cells[strategy] ?? '').replace(/^\*\*(.+)\*\*$/u,'$1').trim();
      const mode = missing(raw) ? '' : raw.split(/[，,。；;]/u)
        .filter(s => !/禁|不|非|避免|若|如果|候选|或|待选|[\/／?？]/u.test(s)).join(' ');
      const design = /无锚点|voice\s*design/iu.test(mode);
      const ref = cells[binding] ?? '';
      const id = /^voice_id\s*[:=：]\s*(.*)$/iu.exec(ref)?.[1];
      checkSettings(cells[settings] ?? '', mode, warn);
      if (missing(id ?? ref)) {
        if (!design) warn('未明确母版或 voice_id');
        continue;
      }
      const linkMatch = /^\[[^\]]*\]\(\s*(?:<([^<>\n]+)>|([^()\n]+))\s*\)$/u.exec(ref);
      const linkPath = linkMatch ? (linkMatch[1] ?? linkMatch[2]).trim() : undefined;
      const labeledAudio = !linkPath && /(?:母版|定稿参考|主推母版|现场|通话|[^|：:]{1,24}态|样本)\s*[:：]\s*([^\s（()）<>|]+?\.(?:wav|mp3|m4a))/iu.exec(ref)?.[1];
      const file = linkPath ?? labeledAudio ?? ref;
      const sample = id === undefined && index.get(key(file));
      if (!sample) {
        if (id || /^[\w-]+(?:\.breeze)?$/iu.test(ref)) {
          metrics.ids++;
          if ((id || /^voice_id$/iu.test(headers[binding])) && design && unbound.test(raw) && /强情绪/u.test(mode) && /单人/u.test(mode)) fail('强情绪单人无锚点设计需留空 voice_id');
          else warn('仅有 voice_id，无法复核音频属性');
        } else warn('未匹配母版样音，无法复核音频属性');
        continue;
      }
      metrics.matched++;
      if (sample.durationSec > maxSeconds) fail('参考音频超过 ' + maxSeconds + ' 秒');
      if (singleUse.test(raw.replace(/\s*[（(]常驻[)）]$/u,''))) {
        if (sample.group === true) fail('群声母版不得用于单人弹幕或固定克隆');
        if (sample.group === undefined) warn('请确认母版为单人声源');
      }
      else if (sample.group && /单人弹幕|固定克隆|固定音色复刻|\.breeze/iu.test(raw)) warn('策略表述含多个条件，请复核群声用途');
      if (sample.source === 'episode' && (sample.durationSec < 3 || sample.durationSec > 6)) warn('同集对白建议截取 3–6 秒');
      if (sample.source === 'guide') warn('预演导轨优先级最低，请复核冻结母版与同集已验收对白');
      if (sample.source === 'frozen' && sample.integratedLufs !== undefined &&
          sample.integratedLufs.toFixed(1) !== '-16.0') warn('请复核单条干声目标 -16.0 LUFS');
    }
  }
  if (!metrics.rows) errors.push('未找到可核验的声线绑定行');
  return {errors, warnings, metrics};
}
