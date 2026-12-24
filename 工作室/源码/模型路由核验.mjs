import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const NEON = 'gemini-4-neon', CARBON = 'gemini-4-carbon', HYDROGEN = 'gemini-4-hydrogen';
const GPT63 = 'gpt-6.3';
const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5';
const auto = ['gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon'];
const textOnly = ['重点集文稿盲审', '核心对白比稿', '规则冲突裁决', '同章小样'];
const creative = ['编剧', '分镜', '视觉设计', '声画剪辑', '剧本盲审', '分镜质检', '成片初筛', '成片终审'];
const daily = ['排期', '查账'];
const tasks = new Set([...creative, ...daily, ...textOnly, '机械校验', '架构统筹', '设定主库修改', '参数小改', '非创作答疑']);
const levels = new Map([
  [NEON, ['high', 'xhigh']], [CARBON, ['medium', 'high']], [HYDROGEN, ['low', 'medium']],
  [GPT63, ['high', 'xhigh', 'max']], [OPUS, ['high']], [SONNET, ['high']], ...auto.map(id => [id, ['auto']]),
]);
export const SUPPORTED_MODEL_HOSTS = Object.freeze(['agy', 'antigravity', 'local', 'web', 'doubao', 'codex', 'workbench']);

// 仅核实返回值字段间的一致性。不用 requestedModel 或目录可见性替代实际型号。
function actual(modelMode, thinkingLevel) {
  if (typeof modelMode !== 'string' || typeof thinkingLevel !== 'string') return {};
  const level = thinkingLevel.trim().toLowerCase();
  const raw = modelMode.trim().toLowerCase();
  const label = /^(?:gemini[ -])?4[ -](neon|carbon|hydrogen)(?:[ -](low|medium|high|xhigh))?$/u.exec(raw);
  const gptLabel = label ? null : /^gpt[ -]?6\.3(?:[ -]astra)?(?:[ -](low|medium|high|xhigh|max))?$/u.exec(raw);
  const suffix = label ? label[2] : gptLabel ? gptLabel[1] : /-(low|medium|high|xhigh|max)$/u.exec(raw)?.[1];
  if (suffix && suffix !== level) return {};
  const id = label ? 'gemini-4-' + label[1] : gptLabel ? GPT63 : suffix ? raw.slice(0, -suffix.length - 1) : raw;
  return levels.get(id)?.includes(level) ? { id, level } : {};
}

export function verifiedWebReviewModel(modelMode, thinkingLevel) {
  const { id, level } = actual(modelMode, thinkingLevel);
  return (id === NEON || id === CARBON) && level === 'high';
}

// 输入仅为单次任务元数据，不取原文、附件或凭据，也不发起调用。
export function auditModelRoute(route, expectedTask) {
  const errors = [];
  const fail = message => errors.push('模型路由：' + message);
  const r = route ?? {};
  const { task, host, inputs } = r;
  const { id, level } = actual(r.modelMode, r.thinkingLevel);
  if (!tasks.has(task) || (expectedTask && expectedTask !== task)) fail('任务类型缺失、未知或不符');
  if (!id || (Object.hasOwn(r, 'modelVerified') && r.modelVerified !== true)) fail('实际模型和档位缺失、不支持或不一致');
  if (!SUPPORTED_MODEL_HOSTS.includes(host)) fail('缺少可核实的宿主');
  const validInputs = Array.isArray(inputs) && inputs.length > 0 &&
    inputs.every(type => ['text','image','audio','video'].includes(type));
  if (!validInputs) fail('须逐类列明 text、image、audio 或 video 输入');
  if (host === 'agy' && (!id || r.requestedModel !== (level === 'auto' ? id : id + '-' + level))) {
    fail('agy 请求型号、档位后缀与实际回执不符');
  }
  const final = task === '成片终审';
  const isAntigravitySubagent = host === 'antigravity' && r.subagent !== false;
  if (isAntigravitySubagent && !['pro','inherit','flash','flash_lite'].includes(r.Model)) fail('子代理 Model 枚举无效');
  const highRequired = creative.includes(task) || textOnly.includes(task);
  if (isAntigravitySubagent && highRequired && !['pro','inherit'].includes(r.Model)) fail('高配任务的子代理请求不得降档');
  const hasFallbackReason = typeof r.fallbackReason === 'string' && r.fallbackReason.trim();
  if (Object.hasOwn(r, 'subagent') && typeof r.subagent !== 'boolean') fail('子代理标记必须为布尔值');
  if (isAntigravitySubagent || final || r.subagent === true) {
    if (r.EnableWriteTools !== false || r.EnableSubagentTools !== false) fail('子代理必须禁写和禁止再派');
  }
  if (host === 'web') {
    if (r.authorized !== true) fail('网页通道缺少明确授权');
    if (!['剧本盲审','分镜质检','成片初筛','查账',...textOnly].includes(task)) fail('任务不允许迁至网页');
    if (textOnly.includes(task) && !hasFallbackReason) fail('异构文稿转网页缺少降级原因');
    if (!verifiedWebReviewModel(r.modelMode, r.thinkingLevel)) fail('网页回执未证实高配审查');
  }
  if (final && (id !== NEON || !['high', 'xhigh'].includes(level) || host === 'web' || r.local !== true ||
    r.independent !== true || r.subagent !== true || r.EnableMCPTools !== false ||
    !validInputs || !inputs.includes('audio') || !inputs.includes('video'))) {
    fail('成片终审须为独立本地只读子代理、无 MCP、实际 Neon high/xhigh，输入含音频和视频');
  }
  const claude = id === OPUS || id === SONNET;
  const isGpt63 = id === GPT63;
  if (isGpt63 && host !== 'codex') fail('GPT 6.3 仅支持独立 Codex 宿主');
  if ((claude || isGpt63 || (host === 'web' && textOnly.includes(task))) && validInputs &&
      inputs.some(type => type === 'audio' || type === 'video')) fail('异构图文审校不允许音视频');
  if (claude) {
    if (!textOnly.includes(task) || r.rounds !== 1) fail('异构文本任务仅限白名单且只准一轮');
    if (id === SONNET && (r.fallbackFrom !== OPUS || !hasFallbackReason)) {
      fail('替补回执缺少原型号与降级原因');
    }
  } else if (highRequired && (![NEON, CARBON, GPT63].includes(id) || !['high', 'xhigh', 'max'].includes(level))) {
    fail('创作、剪辑与审片不得降档');
  }
  if (auto.includes(id) && !daily.includes(task)) fail('自动调度仅限排期或查账');
  if (id === HYDROGEN && task !== '机械校验') fail('Hydrogen 仅限机械校验');
  if (level === 'medium' && !['机械校验','架构统筹','参数小改','非创作答疑',...daily].includes(task)) fail('中档不得用于此任务');
  return { status: errors.length ? 'blocked' : 'prechecked', errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    result = auditModelRoute(JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/u, '')));
  } catch {
    result = { status: 'blocked', errors: ['模型路由：标准输入须为单个 JSON 回执'] };
  }
  console.log(JSON.stringify(result));
  if (result.errors.length) process.exitCode = 1;
}
