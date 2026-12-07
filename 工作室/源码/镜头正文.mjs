import fs from 'node:fs';

function loadPromptPolicyFallback() {
  try {
    const p = new URL('../../配置/提示词策略.json', import.meta.url);
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch { /* fallback to built-in defaults */ }
  return {
    短镜推荐甜区: [350, 800],
    长镜推荐甜区: [900, 1600],
    创作硬顶: 4000,
    目标长度上限: 4500,
    本地长度上限: 5000,
  };
}

export const DEFAULT_PROMPT_POLICY = Object.freeze(loadPromptPolicyFallback());

function 拆分提示词分段(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const bracketRe = /^【([^】]+)】/;
  const headingRe = /^#{1,3}\s+(.+)$/;
  const fieldRe = /^(画面|动作|对白|声音|约束|时间|导演意图|场景|人物|光照|画面描述|起态|首帧|终态|尾帧|情绪|景别|运镜|转场|保持|排除|限制|视频限制|负面约束|视频原文)：/;
  const hasBrackets = lines.some(l => bracketRe.test(l.trim()));
  const hasHeadings = !hasBrackets && lines.filter(l => headingRe.test(l.trim())).length >= 2;
  const hasFields = !hasBrackets && !hasHeadings && lines.filter(l => fieldRe.test(l.trim())).length >= 2;
  const segments = [];
  let curTitle = null;
  let buf = [];
  const flush = () => {
    const content = buf.join('\n').trim();
    if (!content) return;
    segments.push({ 标题: curTitle ?? '引导段', 内容: content });
    buf = [];
  };
  if (hasBrackets || hasHeadings || hasFields) {
    for (const line of lines) {
      const t = line.trim();
      let match = null;
      if (hasBrackets) match = bracketRe.exec(t)?.[0];
      else if (hasHeadings) match = headingRe.exec(t)?.[1];
      else if (hasFields) match = fieldRe.exec(t)?.[1];
      if (match) {
        flush();
        curTitle = match.slice(0, 32);
      }
      buf.push(line);
    }
    flush();
  } else {
    const parts = normalized.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
    if (parts.length > 1) parts.forEach((p, idx) => segments.push({ 标题: `第${idx + 1}段`, 内容: p }));
    else if (normalized.trim()) segments.push({ 标题: '整段', 内容: normalized });
  }
  return segments.length ? segments : [{ 标题: '整段', 内容: '' }];
}

const EIGHT_SECTION_WEIGHTS = Object.freeze({
  '【参考资产】': 0.075,
  '【场景与起始状态】': 0.075,
  '【时间线与动作】': 0.55,
  '【摄影机】': 0.06,
  '【光线与风格】': 0.06,
  '【声音】': 0.06,
  '【终止状态】': 0.06,
  '【画面边界】': 0.06,
});

function resolveSectionLimits(parts, 目标上限, 硬上限) {
  const matchedStandard = parts.filter(p => Object.hasOwn(EIGHT_SECTION_WEIGHTS, p.标题)).length;
  if (matchedStandard >= 4) {
    const rawWeights = parts.map(p => EIGHT_SECTION_WEIGHTS[p.标题] ?? 0.05);
    const sumW = rawWeights.reduce((a, b) => a + b, 0) || 1;
    return {
      mode: 'weighted_8',
      limits: rawWeights.map(w => ({
        建议上限: Math.max(1, Math.round((目标上限 * w) / sumW)),
        均分上限: Math.max(1, Math.round((硬上限 * w) / sumW)),
      })),
    };
  }
  const 段数 = parts.length;
  const 均分目标 = Math.max(1, Math.floor(目标上限 / 段数));
  const 均分硬限 = Math.max(1, Math.floor(硬上限 / 段数));
  return {
    mode: 'equal',
    limits: parts.map(() => ({
      建议上限: 段数 === 1 ? 目标上限 : 均分目标,
      均分上限: 段数 === 1 ? 硬上限 : 均分硬限,
    })),
  };
}

/** 统计整段与各细分段落的长度、目标(4500)、硬限(5000)超限明细及自然段优化建议。 */
export function 统计提示词分段预算(text, policy = {}) {
  const 目标上限 = policy.目标长度上限 ?? DEFAULT_PROMPT_POLICY.目标长度上限 ?? 4500;
  const 硬上限 = policy.本地长度上限 ?? DEFAULT_PROMPT_POLICY.本地长度上限 ?? 5000;
  const durationSec = policy.durationSec;
  const 正文UTF16 = text.length;
  const JSON字段UTF16 = JSON.stringify(text).length;
  const 计入总长 = Math.max(正文UTF16, JSON字段UTF16);
  const parts = 拆分提示词分段(text);
  const 段数 = parts.length;
  const { mode, limits } = resolveSectionLimits(parts, 目标上限, 硬上限);
  const 分段明细 = parts.map((p, idx) => {
    const 字数 = p.内容.length;
    const JSON增量 = JSON.stringify(p.内容).length - 2;
    const 建议上限 = limits[idx].建议上限;
    const 均分上限 = limits[idx].均分上限;
    return {
      序号: idx + 1,
      标题: p.标题,
      字数,
      JSON增量,
      建议上限,
      均分上限,
      超出建议: 字数 - 建议上限,
      超出均分硬限: 字数 - 均分上限,
    };
  });
  const 短镜上沿 = (policy.短镜推荐甜区 ?? DEFAULT_PROMPT_POLICY.短镜推荐甜区 ?? [350, 800])[1];
  const 长镜上沿 = (policy.长镜推荐甜区 ?? DEFAULT_PROMPT_POLICY.长镜推荐甜区 ?? [900, 1600])[1];
  const 优化建议 = [];
  if (mode !== 'weighted_8') {
    if (Number.isFinite(durationSec) && durationSec > 0 && durationSec < 20 && 正文UTF16 > 短镜上沿) {
      优化建议.push(`短镜自然导演段（${durationSec}s）当前 ${正文UTF16} 字，建议精简至 ${短镜上沿} 字内以保焦点与动作张力（I2V 勿复述首帧静态外貌）。`);
    } else if ((!Number.isFinite(durationSec) || durationSec >= 20) && 段数 === 1 && 正文UTF16 > 长镜上沿) {
      优化建议.push(`长镜无分段单块当前 ${正文UTF16} 字，建议拆为「参考职责 + 按秒段动作流」简洁结构。`);
    }
  }
  const ok = 计入总长 <= 硬上限;
  const 达标 = 计入总长 <= 目标上限;
  return {
    状态: ok ? 'ready' : 'blocked',
    达标,
    分配模式: mode,
    长度: { 正文UTF16, JSON字段UTF16, 目标上限, 上限: 硬上限 },
    超出目标: Math.max(0, 计入总长 - 目标上限),
    超出上限: Math.max(0, 计入总长 - 硬上限),
    分段数: 段数,
    分段明细,
    优化建议,
  };
}

export function 格式化分段超限明细(report, 前缀 = '正文') {
  const { 长度, 超出上限, 分段数, 分段明细, 分配模式 } = report;
  const modeDesc = 分配模式 === 'weighted_8'
    ? '按 8 段权重配额分配（头2段 15% / 时间线与动作 55% / 尾5段 30%）'
    : `单段均分目标 ≤ ${分段明细[0]?.建议上限 ?? 长度.目标上限} 字 / 均分硬线 ≤ ${分段明细[0]?.均分上限 ?? 长度.上限} 字`;
  const lines = [
    `${前缀}超出本地上限 ${长度.上限} 字（正文 ${长度.正文UTF16} 字 / JSON字段 ${长度.JSON字段UTF16} 字，共超 ${超出上限} 字；整段展开目标 ≤ ${长度.目标上限} 字（创作硬顶 ≤ ${DEFAULT_PROMPT_POLICY.创作硬顶 ?? 4000} 字））。`,
    `逐段明细（共 ${分段数} 段，${modeDesc}）：`,
  ];
  const hardLabel = 分配模式 === 'weighted_8' ? '加权硬线' : '均分硬线';
  const overHardPrefix = 分配模式 === 'weighted_8' ? '超加权线' : '超均分线';
  for (const s of 分段明细) {
    const targetDelta = s.超出建议 > 0 ? `超目标 +${s.超出建议} 字` : `余 ${-s.超出建议} 字`;
    const hardDelta = s.超出均分硬限 > 0 ? `${overHardPrefix} +${s.超出均分硬限} 字` : `未超${hardLabel}`;
    lines.push(`- [${s.序号}] ${s.标题}：${s.字数} 字（目标 ${s.建议上限} 字，${targetDelta}；${hardLabel} ${s.均分上限} 字，${hardDelta}）`);
  }
  return lines.join('\n');
}
