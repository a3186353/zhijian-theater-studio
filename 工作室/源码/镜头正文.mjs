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
