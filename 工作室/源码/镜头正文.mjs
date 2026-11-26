import { 文字 } from './存储.mjs';

const 文字字段 = {
  画面: '画面', 动作: '动作', 对白: '对白', 声音: '声音', 约束: '约束',
  director_intent: '导演意图', scene_description: '场景', characters: '人物', lighting: '光照',
  visual_description: '画面描述', entry_state: '起态', first_frame_description: '首帧',
  action: '动作', exit_state: '终态', end_frame_description: '尾帧', emotion: '情绪',
  dialogue: '对白', sound: '声音', shot_size: '景别', camera_movement: '运镜', transition: '转场',
  keep: '保持', exclude: '排除', constraints: '限制', video_constraints: '视频限制',
  negative_constraints: '负面约束', video_prompt: '视频原文',
};

const 计划字段 = {
  source_target_seconds: '目标时长秒', handle_before_seconds: '前余量秒', handle_after_seconds: '后余量秒',
};

function 整理时长(data, 参数) {
  const plan = data.generation_plan ?? {};
  if (typeof plan !== 'object' || Array.isArray(plan)) throw Error('请用对象填写 generation_plan 的生成时长和前后余量。');
  const extra = Object.keys(plan).filter(key => !Object.hasOwn(计划字段, key));
  if (extra.length) throw Error('请将 generation_plan 中的附加计划明确转写到 data.参数：' + extra.join('、'));

  const values = { 剪用时长秒: data.duration_seconds };
  for (const [key, label] of Object.entries(计划字段)) values[label] = plan[key];
  const times = [];
  for (const [label, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (参数[label] !== undefined && 参数[label] !== value) throw Error('镜头计划与 data.参数 中的' + label + '不一致。');
    参数[label] = value;
    times.push(label.slice(0, -1) + ' ' + value + ' 秒');
  }
  for (const label of Object.keys(values)) {
    if (!Object.hasOwn(参数, label)) continue;
    const value = 参数[label];
    if (!Number.isFinite(value) || value < 0 || (label.endsWith('时长秒') && value === 0))
      throw Error(label + '应为有效秒数，剪用与生成时长须大于零。');
  }
  if (参数.目标时长秒 !== undefined) {
    const segments = [参数.剪用时长秒, 参数.前余量秒, 参数.后余量秒].filter(value => value !== undefined);
    const used = segments.reduce((sum, value) => sum + value, 0);
    if (used > 参数.目标时长秒 + 1e-9) throw Error('剪用时长及前后余量合计超过生成目标时长。');
    if (segments.length === 3 && Math.abs(used - 参数.目标时长秒) > 1e-9)
      throw Error('完整填写的剪用时长及前后余量合计须等于生成目标时长。');
  }
  return times;
}

/** 仅组织一个 SHOT 的已给定语义。选择媒体和核对采用版本由调用方负责。 */
export function 整理镜头正文(data) {
  for (const key of ['planned_references', 'reference_bindings']) {
    const value = data[key];
    if (value != null && !(Array.isArray(value) && value.length === 0))
      throw Error('data.' + key + ' 含旧参考声明。请在新版本的 refs 中明确本镜选用的资产、版本、file 和 role，处理后移除该旧声明。');
  }
  if (data.参数 !== undefined && (data.参数 === null || typeof data.参数 !== 'object' || Array.isArray(data.参数)))
    throw Error('data.参数 需要对象。');
  const 参数 = { ...data.参数 };
  const times = 整理时长(data, 参数);
  if (data.提示词 != null) return { 正文: 文字(data.提示词, '完整提示词'), 参数 };

  const lines = [];
  for (const [key, label] of Object.entries(文字字段)) {
    const value = data[key];
    if (value == null) continue;
    const items = Array.isArray(value) ? value : [value];
    if (items.some(item => typeof item !== 'string' || !item.trim()))
      throw Error('请将 data.' + key + ' 的有效内容整理为文字、文字列表或完整 data.提示词。');
    if (items.length) lines.push(label + '：' + items.join('\n'));
  }
  // 附加字段可能含摄影选择、主体可见状态等，须由作者决定投喂哪些内容。
  const other = Object.keys(data).filter(key => !Object.hasOwn(文字字段, key)
    && !['提示词', '参数', 'duration_seconds', 'generation_plan', 'planned_references', 'reference_bindings'].includes(key)
    && data[key] != null && !(Array.isArray(data[key]) && data[key].length === 0));
  if (other.length) throw Error('请将这些镜头字段的实际选用内容整理进完整 data.提示词，制作用的附注可留在 data.参数：' + other.join('、'));
  文字(lines.join('\n'), '镜头可见画面或完整提示词');
  if (times.length) lines.push('时间：' + times.join('，'));
  return { 正文: lines.join('\n'), 参数 };
}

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

/** 统计整段与各细分段落的长度、目标(3600)及硬限(4000)超限明细。 */
export function 统计提示词分段预算(text, policy = {}) {
  const 目标上限 = policy.目标长度上限 ?? 3600;
  const 硬上限 = policy.本地长度上限 ?? 4000;
  const 正文UTF16 = text.length;
  const JSON字段UTF16 = JSON.stringify(text).length;
  const 计入总长 = Math.max(正文UTF16, JSON字段UTF16);
  const parts = 拆分提示词分段(text);
  const 段数 = parts.length;
  const 均分目标 = Math.max(1, Math.floor(目标上限 / 段数));
  const 均分硬限 = Math.max(1, Math.floor(硬上限 / 段数));
  const 分段明细 = parts.map((p, idx) => {
    const 字数 = p.内容.length;
    const JSON增量 = JSON.stringify(p.内容).length - 2;
    const 建议上限 = 段数 === 1 ? 目标上限 : 均分目标;
    const 均分上限 = 段数 === 1 ? 硬上限 : 均分硬限;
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
  const ok = 计入总长 <= 硬上限;
  const 达标 = 计入总长 <= 目标上限;
  return {
    状态: ok ? 'ready' : 'blocked',
    达标,
    长度: { 正文UTF16, JSON字段UTF16, 目标上限, 上限: 硬上限 },
    超出目标: Math.max(0, 计入总长 - 目标上限),
    超出上限: Math.max(0, 计入总长 - 硬上限),
    分段数: 段数,
    分段明细,
  };
}

export function 格式化分段超限明细(report, 前缀 = '正文') {
  const { 长度, 超出上限, 分段数, 分段明细 } = report;
  const lines = [
    `${前缀}超出本地上限 ${长度.上限} 字（正文 ${长度.正文UTF16} 字 / JSON字段 ${长度.JSON字段UTF16} 字，共超 ${超出上限} 字；每段推荐目标 ≤ ${长度.目标上限} 字）。`,
    `逐段明细（共 ${分段数} 段，单段均分目标 ≤ ${分段明细[0]?.建议上限 ?? 长度.目标上限} 字 / 均分硬线 ≤ ${分段明细[0]?.均分上限 ?? 长度.上限} 字）：`,
  ];
  for (const s of 分段明细) {
    const targetDelta = s.超出建议 > 0 ? `超目标 +${s.超出建议} 字` : `余 ${-s.超出建议} 字`;
    const hardDelta = s.超出均分硬限 > 0 ? `超均分线 +${s.超出均分硬限} 字` : `未超均分线`;
    lines.push(`- [${s.序号}] ${s.标题}：${s.字数} 字（目标 ${s.建议上限} 字，${targetDelta}；均分硬线 ${s.均分上限} 字，${hardDelta}）`);
  }
  return lines.join('\n');
}
