import { verifiedWebReviewModel } from '../模型路由核验.mjs';
import { checkBatchBudget } from './附件预算.mjs';
import { readFirstLook } from './回执核验.mjs';
import { probeMedia, resolveMediaBinaries } from '../后期/环境与锁.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { 写入派生文稿, 安全输出路径 } from '../存储.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const studioRoot = path.resolve(here, '..', '..', '..');
const logDir = process.env.STUDIO_REDTEAM_LOG_DIR || path.join(studioRoot, '工作室', '缓存', '运行日志', '红队网页桥');
const DEFAULT_COOLDOWN_MS = 30000;
const DEFAULT_STEP_INTERVAL_MS = 3000;
const DEFAULT_SOFT_REFUSAL_BACKOFF_MS = 300000;
const DEFAULT_GEMINI_URL = 'https://gemini.google.com/app?hl=en';
const DEFAULT_MCP_CONFIG_PATH = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
const DEFAULT_MCP_ENTRY = path.join(
  os.homedir(),
  '.gemini',
  'mcp-servers',
  'gemini-mcp',
  'node_modules',
  '@ferrianes',
  'gemini-mcp',
  'dist',
  'index.js',
);
const DEFAULT_EDGE_EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const DEFAULT_PROFILE_DIR = path.join(os.homedir(), '.gemini', 'gemini-mcp-browser-profile');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export const DEFAULT_REDTEAM_PROMPT =
  '帮我当个挑刺的普通观众，盲审一下下面这份快节奏漫剧稿子。直接说人话把你觉得别扭、慢热、像 AI 写、偏离原著或者拍不出来的地方挑出来，顺便说说怎么改更好看就行。';
export const DEFAULT_THINKING_LEVEL = 'high';

const MCP_MODEL_MAP = Object.freeze({
  carbon: '4 Carbon',
  '4 carbon': '4 Carbon',
  'gemini-4-carbon': '4 Carbon',
  neon: '4 Neon',
  '4 neon': '4 Neon',
  'gemini-4-neon': '4 Neon',
});

const RETIRED_OR_WEAK_ALIAS_RE = /^(?:(?:4\s*)?argon|gemini-4-argon|gemini-pro-orchestrator(?:-argon|-neon)?|(?:3\.1\s*)?pro|(?:3\.8\s*)?flash|gemini-3\.8-flash|(?:3\.5\s*)?flash-?lite|(?:4\s*)?hydrogen|gemini-4-hydrogen|auto|fast|快速|日常)$/iu;

const MCP_THINKING_MAP = Object.freeze({
  low: 'low',
  medium: 'medium',
  high: 'high',
});

/**
 * 解析命令行传入的模型名：
 * - 仅允许现役高配 Gemini 4（4 Carbon / 4 Neon）；已淘汰型号（4 Argon / 3.1 Pro / 3.8 Flash / 3.5 Flash-Lite）与轻量档（4 Hydrogen / Auto）标记为 retired 拒绝；
 * - 留空或传 keep/保持/默认 时返回 mcpModel: null，默认沿用浏览器已选模型并在有 status 快照或回执时强制核验 active_model；
 * - 显式传 quality-first/择强 时返回 autoSelect: true，触发一次 gemini_status 自动择强（仅选 4 Neon / 4 Carbon）。
 */
export function resolveReviewModelMode(raw) {
  if (raw === undefined || raw === null) {
    return { mcpModel: null, requestedLabel: '', useProfileDefault: true, autoSelect: false, retired: false, unknown: false };
  }
  const val = String(raw).trim();
  if (!val || /^(keep|none|current|保持|默认)$/i.test(val)) {
    return { mcpModel: null, requestedLabel: val, useProfileDefault: true, autoSelect: false, retired: false, unknown: false };
  }
  if (/^(quality-?first|best|择强)$/i.test(val)) {
    return { mcpModel: null, requestedLabel: val, useProfileDefault: false, autoSelect: true, retired: false, unknown: false };
  }
  const low = val.toLowerCase();
  if (Object.hasOwn(MCP_MODEL_MAP, low)) {
    return { mcpModel: MCP_MODEL_MAP[low], requestedLabel: val, useProfileDefault: false, autoSelect: false, retired: false, unknown: false };
  }
  if (RETIRED_OR_WEAK_ALIAS_RE.test(low)) {
    return { mcpModel: null, requestedLabel: val, useProfileDefault: false, autoSelect: false, retired: true, unknown: false };
  }
  return { mcpModel: null, requestedLabel: val, useProfileDefault: false, autoSelect: false, retired: false, unknown: true };
}

export function resolveThinkingLevel(raw, { defaultLevel = DEFAULT_THINKING_LEVEL } = {}) {
  if (raw === undefined || raw === null) return defaultLevel;
  const val = String(raw).trim().toLowerCase();
  if (!val) return defaultLevel;
  if (/^(keep|none|current|保持|默认)$/i.test(val)) return null;
  if (Object.hasOwn(MCP_THINKING_MAP, val)) return MCP_THINKING_MAP[val];
  throw new Error(`不支持的思考深度 "${raw}"，仅支持 high / medium / low / keep`);
}

const WEAK_MODEL_RE = /(flash-?lite|flash|hydrogen|\bfast\b|快速|日常)/i;
const RETIRED_MODEL_RE = /(\b4\s*argon\b|\bargon\b|\b3\.1\s*pro\b|(?<!gemini-)pro\b|orchestrator|^auto$)/iu;
// 允许匹配 high/xhigh 标签以放行非淘汰型号，再由下游 verifiedWebReviewModel 严格核验档位一致性并保留原始回执
const HIGH_REVIEW_MODEL = /^(?:gemini[ -])?4[ -](?:neon|carbon)(?:[ -](?:high|xhigh))?$/iu;

function normalizeWebModelLabel(raw) {
  return String(raw || '').trim().replace(/^.*\s+-\s+/u, '').trim();
}

function checkReviewMode(model, level) {
  if (model) {
    const cleaned = normalizeWebModelLabel(model);
    if (WEAK_MODEL_RE.test(cleaned) || RETIRED_MODEL_RE.test(cleaned) || !HIGH_REVIEW_MODEL.test(cleaned)) {
      throw new Error(`盲审模型档位不符或已淘汰（${cleaned}），仅允许高配 4 Neon / 4 Carbon。`);
    }
  }
  if (level && !/^high$/iu.test(level)) throw new Error('盲审思考深度必须为 high。');
}

/**
 * 效果优先模型选择：
 * 1) 显式传淘汰/弱档或未知型号：直接抛错拒绝，严禁静默降档；
 * 2) 留空或传 keep/保持：强制核验 status.active_model，若当前停留在弱档或已淘汰型号（如 Hydrogen / Flash / 4 Argon / 3.1 Pro）立即拦截报错；
 * 3) 自动择强：仅在 4 Neon -> 4 Carbon 之间择优，严禁回退 4 Argon 或 3.1 Pro。
 */
export function selectQualityFirstModel(status, rawModel) {
  const val = String(rawModel ?? '').trim();
  const explicit = resolveReviewModelMode(rawModel);
  if (explicit.retired) {
    throw new Error(`盲审模型 "${val}" 已淘汰或属禁用的弱档型号，请改用 4 Neon / 4 Carbon。`);
  }
  if (explicit.unknown) {
    throw new Error(`盲审模型名 "${val}" 无法识别，仅支持 4 Neon / 4 Carbon。`);
  }
  if (explicit.mcpModel) {
    checkReviewMode(explicit.mcpModel, null);
    return { mcpModel: explicit.mcpModel, warning: '', source: 'explicit' };
  }

  const active = String(status?.active_model || '').trim();
  if (/^(keep|none|current|保持|默认)$/i.test(val)) {
    if (active) checkReviewMode(active, null);
    return { mcpModel: null, warning: '', source: 'keep' };
  }

  const available = Array.isArray(status?.models_available)
    ? status.models_available.filter(m => typeof m === 'string').map(m => m.trim()) : [];
  const names = available
    .filter(m => !WEAK_MODEL_RE.test(m) && !RETIRED_MODEL_RE.test(normalizeWebModelLabel(m)))
    .map(normalizeWebModelLabel)
    .filter(m => HIGH_REVIEW_MODEL.test(m));
  const hasNeon = names.some(m => /neon/iu.test(m));
  const hasCarbon = names.some(m => /carbon/iu.test(m));

  // 文稿/分镜盲审默认优先 4 Neon（速度与文感审美最优），其次 4 Carbon；严禁回退已淘汰的 4 Argon / 3.1 Pro
  if (hasNeon) {
    return { mcpModel: '4 Neon', warning: '', source: 'quality-first-auto' };
  }
  if (hasCarbon) {
    return { mcpModel: '4 Carbon', warning: '', source: 'quality-first-auto' };
  }

  if (active) {
    checkReviewMode(active, null);
    return { mcpModel: null, warning: '', source: 'profile-active' };
  }
  return {
    mcpModel: null,
    warning: '未检测到可用的高配盲审模型，建议在独立浏览器里手动切到最强高配模型（4 Neon / 4 Carbon）后再审。',
    source: 'profile-active',
  };
}

/**
 * 识别 Gemini 网页端遭遇高频静默软风控 / 代理 IP 限流时返回的整段通用拒答模板，
 * 避免把无效拒答当成正常盲审结果以退出码 0 覆写回执文件。
 */
export function detectWebSoftRefusal(reply) {
  const clean = String(reply || '').trim();
  if (!clean || clean.length > 140) return false;
  return /^(?:(?:我只是一个|身为一个|作为一个)语言模型[^。！!]*(?:无法提供这方面的帮助|没办法提供这方面的帮助|没法帮上忙|没法帮到你|无法帮到你|不具备这方面的信息或能力|无法协助|帮不了)[^。！!]*|(?:我(?:只)?是一个|身为一个)文本\s*AI[^。！!]*(?:超出[^。！!]*(?:能力范围|程序逻辑范畴)|(?:没法|无法|没办法|不能)(?:帮到你|帮上忙|提供|协助)|帮不了)[^。！!]*|(?:我只会|我只能)(?:生成|处理)文本[^。！!]*(?:超出[^。！!]*(?:程序逻辑范畴|能力范围)|无法|没法)[^。！!]*|(?:抱歉|对不起|很抱歉)?[，,\s]*我(?:目前)?(?:无法|没办法|没法|不能)(?:提供这方面的帮助|帮你处理这个请求|协助处理(?:此|该|这个)请求|帮到你|帮上忙)(?:[^。！!]{0,36}(?:语言模型|帮到你|这方面的帮助))?|抱歉[，,]?\s*(?:我只是一个|身为一个)语言模型|由于程序代码的局限[^。！!]*(?:我没法办到|我无法|没法帮)|(?:Sorry[,.]?\s*)?I(?:'m| am) (?:(?:just )?a (?:text-based AI|language model)[^.]*can(?:not|'t) help with that|unable to (?:help|assist) with that(?: request)?)|(?:Sorry[,.]?\s*)?I can(?:not|'t) (?:help|assist) with that(?: request)?)[。！!.!?\s]*$/i.test(clean);
}

export const SAFETY_REFRAME_PREFIX =
  '【影视后期画面连戏与剪辑技术核查】以下为剧集正常场次的镜头抽帧与技术指标，仅做画面构图、连戏一致性与剪辑入出点质量评估，请客观返回结构化质检结果：\n\n';

/**
 * 组装断链重试时的中性客观上下文，不添加防御性免责话术。
 */
export function buildNeutralRetryPrompt(originalPrompt, neutralContext = '') {
  const cleanPrompt = String(originalPrompt || '').trim();
  const ctx = String(neutralContext || '').trim();
  const prefix = ctx
    ? `【客观场次与动作说明】${ctx}\n${SAFETY_REFRAME_PREFIX}`
    : SAFETY_REFRAME_PREFIX;
  if (cleanPrompt.startsWith('【客观场次与动作说明】') || cleanPrompt.startsWith(SAFETY_REFRAME_PREFIX)) {
    return cleanPrompt;
  }
  return `${prefix}${cleanPrompt}`;
}

/**
 * 识别 Gemini 网页端消费级内容安全策略过滤导致的短拒答（如暴力/血腥/敏感词误杀），
 * 仅针对 <=260 字的拒答模板生效，避免误判正常审稿长文中对“血腥借位红线”的业务讨论。
 */
export function detectSafetyPolicyRefusal(reply) {
  const clean = String(reply || '').trim();
  if (!clean || clean.length > 260) return false;
  if (detectWebSoftRefusal(clean)) return false;
  const zhPolicy = /(?:无法|不能|没办法|恕我无法|抱歉[^。！!\n]{0,30}(?:无法|不能))[^。！!\n]{0,28}(?:生成|处理|协助|满足|提供|回应|回答|讨论|继续|审校|评估)/u.test(clean)
    && /(?:安全政策|使用政策|内容政策|社区准则|政策限制|准则|暴力|血腥|伤害|敏感内容|敏感话题|不当内容|违规|危险内容)/u.test(clean);
  const enPolicy = /\b(?:i\s*(?:can(?:not|'t)|am\s+unable\s+to)|sorry[^.!\n]{0,40}(?:can(?:not|'t)|unable\s+to))\b[^.!\n]{0,40}\b(?:fulfill|assist|generate|process|help|discuss|respond)\b/i.test(clean)
    && /\b(?:safety|content|usage)\s*(?:policy|policies|guidelines|filters?)|\b(?:graphic\s+violence|violent|harmful|inappropriate)\b/i.test(clean);
  return zhPolicy || enPolicy;
}

/**
 * 规整发往 Gemini 网页 Quill 富文本编辑器的提示词：
 * 统一换行并压掉多余空行，超长多段文本折叠单空行，避免生成数百个空段落节点导致输入卡顿。
 */
export function compactPromptForWeb(raw) {
  const normalized = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const lines = normalized.split('\n');
  const blankCount = lines.filter(l => l.trim() === '').length;
  // 剧本/分镜/Patch 模板带有 Markdown 标题、台词声态或协议锚点，必须保留段落单空行，防回填 SEARCH 因空行被压而失配
  const hasStructuredBlocks = /(?:^|\n)(?:#{1,3}\s+|\*\*[^*\n]+〔[^〕\n]+〕|<<<|【(?:参考资产|时间线与动作|镜头))/u.test(normalized);
  if (!hasStructuredBlocks && normalized.length > 8000 && blankCount > 40) {
    return lines.filter(l => l.trim() !== '').join('\n');
  }
  return normalized;
}

/**
 * 用自然人话拼装发给网页端 Gemini 的盲审需求与附带材料，去掉机械指令与八股条条框框。
 * 严格按「待审剧本/分镜在前、备稿背景在中、原著切片在后」排序，防网页 AI 先看原著脑补断层。
 */
export function buildNaturalReviewPrompt({ header, novel, prepPack, script, storyboard } = {}) {
  const opening = String(header || '').trim() || DEFAULT_REDTEAM_PROMPT;
  const parts = [opening];
  if (script && String(script).trim()) {
    parts.push(`这是要你帮忙看的剧本：\n${String(script).trim()}`);
  }
  if (storyboard && String(storyboard).trim()) {
    parts.push(`这是要你帮忙看的分镜和画面描述：\n${String(storyboard).trim()}`);
  }
  if (prepPack && String(prepPack).trim()) {
    parts.push(`这是前期的设定和背景资料：\n${String(prepPack).trim()}`);
  }
  if (novel && String(novel).trim()) {
    parts.push(`这是对应的原著章节，方便对照：\n${String(novel).trim()}`);
  }
  return compactPromptForWeb(parts.join('\n\n'));
}

/**
 * 读取本地全局 mcp_config.json 中挂载的 gemini MCP 服务器配置（单一配置源）。
 */
export function loadGeminiMcpConfig({
  configPath = process.env.STUDIO_MCP_CONFIG_PATH || DEFAULT_MCP_CONFIG_PATH,
  env = process.env,
} = {}) {
  let entry = null;
  if (configPath && fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      const servers = parsed?.mcpServers || {};
      entry = servers.gemini || servers['gemini-mcp'] || null;
    } catch (err) {
      throw new Error(`读取 MCP 配置文件失败 (${configPath}): ${err.message}`);
    }
  }

  const command = env.GEMINI_MCP_COMMAND || entry?.command || process.execPath;
  const args = env.GEMINI_MCP_ENTRY
    ? [env.GEMINI_MCP_ENTRY]
    : (Array.isArray(entry?.args) && entry.args.length > 0 ? [...entry.args] : [DEFAULT_MCP_ENTRY]);

  const mergedEnv = {
    GEMINI_MCP_BROWSER: DEFAULT_EDGE_EXE,
    GEMINI_MCP_USER_DATA_DIR: DEFAULT_PROFILE_DIR,
    GEMINI_MCP_PROFILE: 'Profile 1',
    GEMINI_MCP_CDP_PORT: '9333',
    ...(entry?.env && typeof entry.env === 'object' ? entry.env : {}),
  };
  for (const key of ['GEMINI_MCP_BROWSER', 'GEMINI_MCP_USER_DATA_DIR', 'GEMINI_MCP_PROFILE', 'GEMINI_MCP_CDP_PORT']) {
    if (env[key]) mergedEnv[key] = env[key];
  }

  return {
    configPath,
    configured: Boolean(entry),
    command,
    args,
    env: mergedEnv,
  };
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * 跨进程严格串行互斥锁 + 冷却间隔控制器（单并发，防多轮撞车与风控）。
 */
export async function withSerialCooldownLock(
  fn,
  {
    lockDir = logDir,
    cooldownMs = DEFAULT_COOLDOWN_MS,
    recordCooldown = true,
    enforceBackoff = true,
    softRefusalBackoffMs = DEFAULT_SOFT_REFUSAL_BACKOFF_MS,
    waitTimeoutMs = 300000,
    staleLockMs = 600000,
    pollMs = 120,
  } = {},
) {
  fs.mkdirSync(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, '串行锁.lock');
  const statePath = path.join(lockDir, '冷却状态.json');
  const lockToken = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const deadline = Date.now() + Math.max(1000, waitTimeoutMs);
  let acquired = false;

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(
          fd,
          JSON.stringify({ token: lockToken, pid: process.pid, createdAt: Date.now(), iso: new Date().toISOString() }) + '\n',
          'utf8',
        );
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let observedText = null;
      try {
        observedText = fs.readFileSync(lockPath, 'utf8');
        const raw = JSON.parse(observedText);
        const age = Date.now() - Number(raw?.createdAt || 0);
        const dead = raw?.pid ? !isProcessAlive(Number(raw.pid)) : false;
        if (dead || age > staleLockMs) {
          if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8') === observedText) {
            fs.rmSync(lockPath, { force: true });
          }
          continue;
        }
      } catch {
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > staleLockMs) {
            if (observedText === null || (fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8') === observedText)) {
              fs.rmSync(lockPath, { force: true });
            }
            continue;
          }
        } catch {}
      }
      if (Date.now() >= deadline) {
        throw new Error('等待前序红队盲审串行锁超时，请确认没有卡死的盲审进程。');
      }
      await pause(pollMs);
    }
  }

  let touchedWeb = false;
  let existingState = {};
  let refusalCode = null;
  let fnSucceeded = false;
  let skippedBlocked = false;
  try {
    let cooldownMsApplied = 0;
    if (fs.existsSync(statePath)) {
      try {
        existingState = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {};
      } catch {}
    }
    if (enforceBackoff && Number(existingState?.backoffUntil || 0) > Date.now()) {
      const waitSec = Math.ceil((Number(existingState.backoffUntil) - Date.now()) / 1000);
      const err = new Error(
        `上次网页端触发异常拦截，当前处于自动安全退避期（剩余约 ${waitSec} 秒），已本地拦截发送避免加重账号异常；请耐心冷却或切换干净网络后再试（确认已恢复可加 --解除退避）。`,
      );
      err.code = 'WEB_BACKOFF_ACTIVE';
      throw err;
    }
    if (cooldownMs > 0) {
      const lastCompletedAt = Number(existingState?.lastCompletedAt || 0);
      if (lastCompletedAt > 0) {
        const remaining = cooldownMs - (Date.now() - lastCompletedAt);
        if (remaining > 0) {
          cooldownMsApplied = remaining;
          await pause(remaining);
        }
      }
    }
    const result = await fn({
      cooldownMsApplied,
      statePath,
      markWebTouched() {
        touchedWeb = true;
      },
    });
    touchedWeb = true;
    const isSkipped = Boolean(result?.skipped || result?.data?.skipped);
    if (isSkipped) {
      skippedBlocked = true;
      refusalCode = result?.code || result?.data?.code || null;
    } else {
      fnSucceeded = true;
    }
    return result;
  } catch (err) {
    if (err?.code === 'WEB_SOFT_REFUSAL' || err?.code === 'WEB_SAFETY_REFUSAL') {
      refusalCode = err.code;
      touchedWeb = true;
    }
    throw err;
  } finally {
    if (recordCooldown && touchedWeb) {
      try {
        const now = Date.now();
        const latest = fs.existsSync(statePath) ? (JSON.parse(fs.readFileSync(statePath, 'utf8')) || {}) : {};
        const prevBackoffUntil = Number(latest?.backoffUntil || 0);
        const hasActiveBackoff = prevBackoffUntil > now;
        const prevConsecutive = Number(latest?.consecutiveBlocked || 0);
        let backoffUpdate;
        if (fnSucceeded) {
          backoffUpdate = {
            backoffUntil: 0,
            backoffReason: null,
            consecutiveBlocked: 0,
          };
        } else if (skippedBlocked) {
          const nextConsecutive = prevConsecutive + 1;
          backoffUpdate = {
            backoffUntil: hasActiveBackoff ? prevBackoffUntil : 0,
            backoffReason: hasActiveBackoff ? (latest?.backoffReason ?? null) : null,
            consecutiveBlocked: nextConsecutive,
            lastBlockedAt: now,
          };
          if (nextConsecutive >= 3) {
            console.error(
              `[红队盲审-连续遇阻预警] 已连续 ${nextConsecutive} 次被安全/软风控拦截（跳过续跑），建议检查浏览器会话或网络状态。`,
            );
          }
        } else if (refusalCode && softRefusalBackoffMs > 0) {
          backoffUpdate = {
            backoffUntil: Math.max(prevBackoffUntil, now + softRefusalBackoffMs),
            backoffReason: refusalCode,
            consecutiveBlocked: prevConsecutive + 1,
            lastBlockedAt: now,
          };
        } else {
          backoffUpdate = {
            backoffUntil: hasActiveBackoff ? prevBackoffUntil : 0,
            backoffReason: hasActiveBackoff ? (latest?.backoffReason ?? null) : null,
            consecutiveBlocked: refusalCode ? prevConsecutive + 1 : prevConsecutive,
            ...(refusalCode ? { lastBlockedAt: now } : {}),
          };
        }
        const nextState = {
          ...latest,
          lastCompletedAt: now,
          updatedAt: new Date().toISOString(),
          ...backoffUpdate,
        };
        fs.writeFileSync(statePath, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
      } catch {}
    }
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (current?.token === lockToken) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {}
  }
}

const SENSITIVE_ENV_KEY_RE = /(?:API_KEY|UPSTREAM_KEY|SECRET|PASSWORD|PRIVATE_KEY|TOKEN|CREDENTIAL|COOKIE)/iu;
const FORBIDDEN_SECRET_FILENAME_RE = /^(?:\.env(?:\..+)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|mcp_config\.json|credentials\.json|cookies\.(?:json|sqlite|txt)|id_(?:rsa|ed25519|ecdsa))$/iu;
const FORBIDDEN_SECRET_EXT_RE = /\.(?:key|pem|p12|pfx|har|kdbx|sqlite3?(?:-(?:wal|shm|journal))?|db(?:-(?:wal|shm|journal))?|wal|shm|journal)$/iu;
const TEXT_ATTACHMENT_SCAN_RE = /\.(?:txt|md|json|jsonl|ya?ml|toml|ini|cfg|conf|env|js|mjs|cjs|ts|ps1|sh|log|bak|html|htm|xml|csv|tsv|ass|srt|vtt)$/iu;
const OUTBOUND_SECRET_CONTENT_PATTERNS = [
  ['本机盘符路径', /(?<![A-Za-z0-9_])[A-Za-z]:[\\/](?!\/)/u],
  ['PEM 私钥', /-----BEGIN [A-Z ]*PRIVATE KEY-----/u],
  ['OpenAI/兼容 API Key', /\bsk-[A-Za-z0-9_-]{20,}\b/u],
  ['Google API Key', /\bAIza[0-9A-Za-z_-]{30,}\b/u],
  ['GitHub Token', /\bgh[pousr]_[A-Za-z0-9]{24,}\b/u],
  ['Bearer 令牌', /\bbearer\s+[a-z0-9._~+\/=-]{12,}/iu],
  ['Authorization 请求头', /\bauthorization["']?\s*[:=]\s*["']?bearer\s+[a-z0-9._~+\/=-]{12,}/iu],
  ['上游生图或平台密钥', /\b(?:TOONFLOW_IMAGE_UPSTREAM_KEY|OIIOII_TOKEN|TOONFLOW_MCP_TOKEN)\s*[:=]\s*["']?[A-Za-z0-9._-]{12,}/u],
  ['通用密钥字段赋值', /["']?(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'][A-Za-z0-9._-]{20,}["']/iu],
  ['MCP 十六进制令牌', /"mcp"\s*:\s*\{[\s\S]{0,600}?"token"\s*:\s*"[0-9a-f]{32,}"/iu],
];

function decodeBufferVariantsForSecretScan(buf) {
  if (!buf || buf.length === 0) return [];
  const variants = [buf.toString('utf8')];
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    variants.push(buf.subarray(2).toString('utf16le'));
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    variants.push(swapped.toString('utf16le'));
  } else {
    let nulCount = 0;
    const sampleLen = Math.min(buf.length, 4096);
    for (let i = 0; i < sampleLen; i++) if (buf[i] === 0) nulCount++;
    if (nulCount >= sampleLen * 0.15) {
      variants.push(buf.toString('utf16le'));
      variants.push(Buffer.from(buf.filter(b => b !== 0)).toString('utf8'));
    }
  }
  return variants;
}

export function assertNoOutboundSecrets({ prompt = '', filePaths = [], inlineSourcePaths = [] } = {}) {
  const checkText = (text, label) => {
    const cleaned = String(text || '').replace(/REDACTED-OFFLINE-PREFLIGHT-DUMMY/gu, '');
    for (const [kind, re] of OUTBOUND_SECRET_CONTENT_PATTERNS) {
      if (re.test(cleaned)) {
        const err = new Error(`红队网页桥安全拦截：禁止向外部网页端发送疑似${kind}（来源：${label}）。`);
        err.code = 'OUTBOUND_SECRET_BLOCKED';
        throw err;
      }
    }
  };

  const validateReferencedPath = fp => {
    const base = path.basename(fp);
    const ext = path.extname(fp).toLowerCase();
    const normFp = String(fp || '').replace(/\\/g, '/');
    if (FORBIDDEN_SECRET_FILENAME_RE.test(base) || FORBIDDEN_SECRET_EXT_RE.test(ext)) {
      const err = new Error(`红队网页桥安全拦截：禁止上传敏感配置或密钥文件 "${base}"。`);
      err.code = 'OUTBOUND_SECRET_BLOCKED';
      throw err;
    }
    if (/(?:^|\/)(?:来源\/(?:待接入|小说接入|原稿)|制作资料\/原著(?:全本|原文)|冻结快照\/[^/]*-CH-)(?:\/|$)/u.test(normFp)) {
      const err = new Error(`红队网页桥安全拦截：禁止将未切片脱敏的原著全本源文件 "${base}" 直接外发，请使用「盲审 导出剧本 --拆附件目录」按章切片出站。`);
      err.code = 'OUTBOUND_SECRET_BLOCKED';
      throw err;
    }
    return { base, ext };
  };

  checkText(prompt, '外发提示词正文');

  for (const srcFp of inlineSourcePaths || []) {
    if (srcFp) validateReferencedPath(srcFp);
  }

  const batch = (filePaths || []).map(fp => {
    validateReferencedPath(fp);
    return { size: fs.statSync(fp, { throwIfNoEntry: false })?.size };
  });
  checkBatchBudget(batch);
  for (const [index, fp] of (filePaths || []).entries()) {
    const base = path.basename(fp);
    if (/\.(mp4|mov|mkv|webm|avi|m4v)$/iu.test(base)) {
      const { ffprobe, env } = resolveMediaBinaries();
      batch[index].videoSeconds = probeMedia(ffprobe, path.resolve(fp), env).duration;
      checkBatchBudget(batch);
    }
    if (TEXT_ATTACHMENT_SCAN_RE.test(base) && fs.existsSync(fp)) {
      const st = fs.statSync(fp);
      if (st.isFile() && st.size > 0) {
        if (st.size <= 4 * 1024 * 1024) {
          const rawBuf = fs.readFileSync(fp);
          for (const txt of decodeBufferVariantsForSecretScan(rawBuf)) {
            checkText(txt, `附件 ${base}`);
          }
        } else {
          const fd = fs.openSync(fp, 'r');
          try {
            const chunkSize = 1024 * 1024;
            const overlap = 4096;
            const buf = Buffer.allocUnsafe(chunkSize + overlap);
            let offset = 0;
            while (offset < st.size) {
              const bytesRead = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - offset), offset);
              if (bytesRead <= 0) break;
              for (const txt of decodeBufferVariantsForSecretScan(buf.subarray(0, bytesRead))) {
                checkText(txt, `附件 ${base}`);
              }
              offset += chunkSize;
            }
          } finally {
            fs.closeSync(fd);
          }
        }
      }
    }
  }
}

/**
 * 轻量零依赖 MCP Stdio 客户端（标准 JSON-RPC 2.0 换行分帧），直连 @ferrianes/gemini-mcp。
 */
export function createMcpStdioClient({ command, args = [], env = {}, initTimeoutMs = 15000 } = {}) {
  const safeBaseEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('GEMINI_MCP_') || !SENSITIVE_ENV_KEY_RE.test(k)) {
      safeBaseEnv[k] = v;
    }
  }
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...safeBaseEnv, ...env },
    windowsHide: true,
  });

  let nextId = 1;
  let closed = false;
  let stderrTail = '';
  const pending = new Map();

  const failAllPending = reason => {
    for (const [id, item] of pending.entries()) {
      clearTimeout(item.timer);
      pending.delete(id);
      item.reject(reason);
    }
  };

  child.stdin.on('error', err => {
    closed = true;
    failAllPending(new Error(`向 gemini-mcp 写入请求失败: ${err.message}`));
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk).slice(-4000);
  });

  child.on('error', err => {
    closed = true;
    failAllPending(new Error(`启动 gemini-mcp 进程失败 (${command}): ${err.message}`));
  });

  child.on('exit', (code, signal) => {
    closed = true;
    const detail = stderrTail.trim() ? `\nstderr: ${stderrTail.trim()}` : '';
    failAllPending(new Error(`gemini-mcp 进程提前退出 (code=${code}, signal=${signal})${detail}`));
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg.id === undefined || msg.id === null) return;
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(msg.id);
    if (msg.error) {
      waiter.reject(new Error(`MCP 错误 [${msg.error.code}]: ${msg.error.message || '未知错误'}`));
    } else {
      waiter.resolve(msg.result);
    }
  });

  function sendRaw(payload) {
    if (closed || !child.stdin.writable) {
      throw new Error('gemini-mcp 通道已关闭，无法发送请求');
    }
    child.stdin.write(JSON.stringify(payload) + '\n', 'utf8');
  }

  function request(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP 请求超时 (${method}, ${Math.round(timeoutMs / 1000)}s)`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  function notify(method, params = {}) {
    sendRaw({ jsonrpc: '2.0', method, params });
  }

  let initialized = false;
  async function ensureInitialized() {
    if (initialized) return;
    await request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'paper-theatre-redteam', version: '2.0.0' },
      },
      initTimeoutMs,
    );
    notify('notifications/initialized', {});
    initialized = true;
  }

  async function callTool(name, toolArgs = {}, { timeoutMs = 180000 } = {}) {
    await ensureInitialized();
    const result = await request('tools/call', { name, arguments: toolArgs }, timeoutMs);
    const textParts = Array.isArray(result?.content)
      ? result.content.filter(c => c && c.type === 'text' && typeof c.text === 'string').map(c => c.text)
      : [];
    const rawText = textParts.join('\n').trim();
    let parsed = rawText;
    if (rawText && (rawText.startsWith('{') || rawText.startsWith('['))) {
      try {
        parsed = JSON.parse(rawText);
      } catch {}
    }
    if (result?.isError) {
      const errMsg = typeof parsed === 'object' && parsed?.error ? parsed.error : (rawText || `工具 ${name} 调用失败`);
      const isAuth = /not signed in|sign in|login|verification|captcha/i.test(errMsg);
      const hint = isAuth
        ? `${errMsg}（请先运行 node 工作室/源码/红队网页桥/控制与调用.mjs login 在独立浏览器窗口完成登录或验证）`
        : errMsg;
      const err = new Error(hint);
      err.code = isAuth ? 'AUTH_REQUIRED' : 'MCP_TOOL_ERROR';
      throw err;
    }
    return parsed;
  }

  async function close() {
    if (closed) return;
    closed = true;
    failAllPending(new Error('gemini-mcp 客户端已关闭'));
    try {
      rl.close();
    } catch {}
    try {
      child.stdin.end();
    } catch {}
    await new Promise(resolve => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      child.once('exit', finish);
      timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        finish();
      }, 1200);
      timer.unref?.();
    });
  }

  return { ensureInitialized, callTool, close };
}

/**
 * 通过 @ferrianes/gemini-mcp 执行一次极简低噪盲审发送：
 * 1) 彻底不调用 gemini_usage 查额度；默认跳过 gemini_status 菜单探测、沿用已选模型、自动锁定 High 最高思考深度（传 --思考深度 keep 可跳过）、不自动删历史对话，
 *    将整轮浏览器动作压至最低（只做新开空白对话 + 填词发送），避免高频机械操作触发系统异常拦截；
 * 2) 显式传入 --模型、--思考深度 或 deleteAfterChat: true（CLI --自动清理）时按指定档位执行；
 * 3) 支持纯文本 gemini_chat 与带文件 gemini_upload_and_ask。
 */
export async function requestReviewViaMcp(
  client,
  payload,
  {
    timeoutMs = 300000,
    stepIntervalMs = DEFAULT_STEP_INTERVAL_MS,
    onWarn = msg => console.error(msg),
    onWebTouched = null,
    blockedLogDir = logDir,
  } = {},
) {
  if (payload?.targetUrl) {
    throw new Error('@ferrianes/gemini-mcp 当前版本暂不支持 --gem 指定 Gem 链接，请去掉 --gem 参数后重发。');
  }
  if (payload?.notebookName) {
    throw new Error('@ferrianes/gemini-mcp 当前版本暂不支持 --笔记 绑定 NotebookLM，请改用 --备稿包 或 --附件 直接附带资料。');
  }

  const prompt = String(payload?.prompt || '').trim();
  if (!prompt) {
    throw new Error('待发送提示词不能为空');
  }

  let madePriorToolCall = false;
  const thinkingLevel = resolveThinkingLevel(payload?.thinkingLevel);
  const timeoutSeconds = Math.max(20, Math.round(timeoutMs / 1000));
  const newChat = payload?.resetChat !== false;
  const deleteAfterChat = payload?.deleteAfterChat !== undefined ? Boolean(payload.deleteAfterChat) : false;
  const filePaths = Array.isArray(payload?.filePaths) ? payload.filePaths.filter(Boolean) : [];

  const explicitModel = resolveReviewModelMode(payload?.modelMode);
  if (explicitModel.retired) {
    throw new Error(`盲审模型档位已淘汰或禁用（${explicitModel.requestedLabel}），仅允许 4 Neon / 4 Carbon。`);
  }
  if (explicitModel.unknown) throw new Error('盲审模型名无法识别，请检查参数。');
  checkReviewMode(explicitModel.mcpModel, thinkingLevel);
  if (!explicitModel.mcpModel && payload?.status?.active_model) {
    checkReviewMode(String(payload.status.active_model), thinkingLevel);
  }
  let selectedModel = explicitModel.mcpModel;
  let statusSnapshot = payload?.status || null;

  if (!selectedModel && explicitModel.autoSelect) {
    try {
      if (madePriorToolCall && stepIntervalMs > 0) {
        await pause(stepIntervalMs);
      }
      onWebTouched?.();
      statusSnapshot = await client.callTool('gemini_status', {}, { timeoutMs: 30000 });
      madePriorToolCall = true;
    } catch (cause) {
      throw new Error('盲审模型探测失败，未发送正文。', { cause });
    }
    if (statusSnapshot && Object.hasOwn(statusSnapshot,'logged_in') && statusSnapshot.logged_in !== true) {
      throw new Error('网页登录状态无效，未发送正文。');
    }
    let picked;
    try {
      picked = selectQualityFirstModel(statusSnapshot, payload?.modelMode);
    } catch (err) {
      throw new Error(`未探测到可用的高配盲审模型（${err.message}），未发送正文。`, { cause: err });
    }
    const activeCandidate = typeof statusSnapshot?.active_model === 'string'
      ? normalizeWebModelLabel(statusSnapshot.active_model)
      : '';
    const qualityModel = [picked.mcpModel, activeCandidate].find(v => typeof v === 'string' && HIGH_REVIEW_MODEL.test(v));
    if (!qualityModel) throw new Error('未探测到可用的高配盲审模型，未发送正文。');
    selectedModel = /neon/iu.test(qualityModel) ? '4 Neon' : '4 Carbon';
  }

  if (madePriorToolCall && stepIntervalMs > 0) {
    await pause(stepIntervalMs);
  }

  const allowFreshRetry = payload?.retryContinueOnRefusal !== false;
  const requiredMarker = String(payload?.requiredMarker || '').trim();
  const neutralContext = String(payload?.neutralContext || '').trim();
  const skipOnBlocked = Boolean(payload?.skipOnBlocked);
  const clipId = String(payload?.clipId || '').trim() || 'unknown';
  const deferDeleteUntilAfterRetry = deleteAfterChat && allowFreshRetry;
  assertNoOutboundSecrets({ prompt, filePaths });
  const toolName = filePaths.length > 0 ? 'gemini_upload_and_ask' : 'gemini_chat';
  const toolArgs = {
    prompt,
    new_chat: newChat,
    delete_after_chat: deferDeleteUntilAfterRetry ? false : deleteAfterChat,
    timeout_seconds: timeoutSeconds,
    ...(filePaths.length > 0 ? { file_paths: filePaths } : {}),
    ...(selectedModel ? { model: selectedModel } : {}),
    ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
  };

  const evaluateReplyBlock = text => {
    const clean = String(text || '').trim();
    if (!clean) return { blocked: true, code: 'WEB_EMPTY_REPLY', reason: '返回空内容' };
    if (detectSafetyPolicyRefusal(clean)) return { blocked: true, code: 'WEB_SAFETY_REFUSAL', reason: '内容安全策略拒答' };
    if (detectWebSoftRefusal(clean)) return { blocked: true, code: 'WEB_SOFT_REFUSAL', reason: '通用拒答模板' };
    if (requiredMarker && !clean.includes(requiredMarker)) {
      return { blocked: true, code: 'WEB_MISSING_MARKER', reason: `回执缺少期望标记 ${requiredMarker}` };
    }
    return { blocked: false, code: null, reason: '' };
  };

  onWebTouched?.();
  let modeError;
  const extractReply = r => {
    try {
      const observedModel = typeof r?.model === 'string' && r.model.trim()
        ? r.model.trim()
        : (typeof r?.active_model === 'string' && r.active_model.trim()
          ? r.active_model.trim()
          : (typeof statusSnapshot?.active_model === 'string' ? statusSnapshot.active_model.trim() : null));
      checkReviewMode(observedModel, typeof r?.thinking_level === 'string' ? r.thinking_level.trim() : null);
    } catch (e) { modeError = e; }
    const text = typeof r === 'string' ? r : (r?.response ?? r?.reply);
    return typeof text === 'string' ? text : '';
  };
  let rawResult = await client.callTool(toolName, toolArgs, { timeoutMs: timeoutMs + 60000 });
  let reply = extractReply(rawResult);
  const recoveredByContinue = false;
  let recoveredByFreshSession = false;
  const firstChatId = (typeof rawResult === 'object' && rawResult?.chat_id) || null;

  let blockCheck = evaluateReplyBlock(reply);
  if (!modeError && blockCheck.blocked && allowFreshRetry) {
    const waitMs = stepIntervalMs > 0 ? Math.max(Math.min(stepIntervalMs, 5000), stepIntervalMs === DEFAULT_STEP_INTERVAL_MS ? 5000 : stepIntervalMs) : 0;
    onWarn?.(`[红队盲审-断链换新窗重试] 首轮命中异常（${blockCheck.reason}），严禁在污染会话原地发「继续」，正废弃旧会话并新开空白窗附加客观中性说明重试 1 次……`);
    if (waitMs > 0) await pause(waitMs);
    const retryPrompt = buildNeutralRetryPrompt(prompt, neutralContext);
    assertNoOutboundSecrets({ prompt: retryPrompt, filePaths });
    onWebTouched?.();
    const freshResult = await client.callTool(
      toolName,
      {
        ...toolArgs,
        prompt: retryPrompt,
        new_chat: true,
        delete_after_chat: deleteAfterChat,
      },
      { timeoutMs: timeoutMs + 60000 },
    );
    const freshReply = extractReply(freshResult);
    const freshChatId = (typeof freshResult === 'object' && freshResult?.chat_id) || null;
    if (deleteAfterChat && firstChatId && freshChatId !== firstChatId) {
      try {
        await client.callTool('gemini_delete_chat', { chat_id: firstChatId }, { timeoutMs: 30000 });
      } catch { /* best-effort cleanup of first failed chat */ }
    }
    if (freshReply.trim()) {
      rawResult = freshResult;
      reply = freshReply;
      blockCheck = evaluateReplyBlock(reply);
      if (!blockCheck.blocked) {
        recoveredByFreshSession = true;
      }
    }
  }

  let cleanup = typeof rawResult === 'object' ? (rawResult?.cleanup ?? null) : null;
  let deleted = typeof rawResult === 'object' ? Boolean(rawResult?.deleted ?? cleanup?.deleted) : false;
  const chatId = (typeof rawResult === 'object' && rawResult?.chat_id) || firstChatId || null;

  if (deleteAfterChat && !deleted) {
    try {
      if (stepIntervalMs > 0) await pause(Math.min(stepIntervalMs, 3000));
      onWebTouched?.();
      const delRes = await client.callTool('gemini_delete_chat', chatId ? { chat_id: chatId } : {}, { timeoutMs: 45000 });
      cleanup = typeof delRes === 'object' ? (delRes?.cleanup ?? delRes) : { deleted: Boolean(delRes) };
      deleted = Boolean(cleanup?.deleted);
    } catch (delErr) {
      cleanup = { deleted: false, reason: delErr?.message || String(delErr) };
    }
  }

  if (modeError) throw modeError;
  const actualModel = typeof rawResult?.model === 'string' ? rawResult.model.trim() || null : null;
  const actualThinking = typeof rawResult?.thinking_level === 'string' ? rawResult.thinking_level.trim() || null : null;

  if (blockCheck.blocked) {
    if (skipOnBlocked) {
      fs.mkdirSync(blockedLogDir, { recursive: true });
      const blockedLogPath = path.join(blockedLogDir, '安全拦截跳过日志.jsonl');
      const record = {
        timestamp: new Date().toISOString(),
        clip_id: clipId,
        status: 'manual_check_safety_blocked',
        code: blockCheck.code,
        reason: blockCheck.reason,
        toolUsed: toolName,
        modelMode: actualModel,
        lastReply: String(reply || '').trim().slice(0, 300),
      };
      fs.appendFileSync(blockedLogPath, JSON.stringify(record) + '\n', 'utf8');
      onWarn?.(`[红队盲审-遇阻跳过] ${clipId} 经断链新会话重试仍被拦截（${blockCheck.reason}），已记入 ${blockedLogPath} 并标记 manual_check_safety_blocked 跳过续跑。`);
      return {
        data: {
          ok: false,
          skipped: true,
          status: 'manual_check_safety_blocked',
          clipId,
          code: blockCheck.code,
          reason: blockCheck.reason,
          blockedLogPath,
          reply: String(reply || '').trim(),
          modelMode: actualModel,
          thinkingLevel: actualThinking,
          durationSeconds: typeof rawResult === 'object' ? (rawResult?.duration_seconds ?? null) : null,
          pageUrl: (typeof rawResult === 'object' && rawResult?.page_url) || DEFAULT_GEMINI_URL,
          chatId,
          newChat,
          deleteAfterChat,
          deleted,
          cleanup,
          recoveredByContinue,
          recoveredByFreshSession,
          toolUsed: toolName,
        },
        fallbackUsed: false,
      };
    }

    if (blockCheck.code === 'WEB_EMPTY_REPLY') {
      throw new Error('Gemini 网页端返回了空内容，请检查网页会话或重试。');
    }
    if (blockCheck.code === 'WEB_SAFETY_REFUSAL') {
      const err = new Error(
        `Gemini 网页端触发内容安全过滤（"${reply.trim()}"），经丢弃旧窗并补充客观中性说明重试后仍被拦截；建议改为多镜头混排稀释或切本地多模态模型初筛。`,
      );
      err.code = 'WEB_SAFETY_REFUSAL';
      throw err;
    }
    if (blockCheck.code === 'WEB_SOFT_REFUSAL') {
      const err = new Error(
        `Gemini 网页端返回了通用软拒答（"${reply.trim()}"），经断链开新窗重试后仍受限；已拦截以免污染回执，请冷却几分钟或补充中性场景说明后重试。`,
      );
      err.code = 'WEB_SOFT_REFUSAL';
      throw err;
    }
    const err = new Error(`Gemini 网页端回执缺少期望标记 "${requiredMarker}"（经断链开新窗重试仍未输出约定结构）。`);
    err.code = 'WEB_MISSING_MARKER';
    throw err;
  }

  const modelVerified = verifiedWebReviewModel(actualModel, actualThinking);
  if (!modelVerified) onWarn?.('回执未证实高配盲审模型和推理档位，须人工核实。');
  if (deleteAfterChat && cleanup && !deleted) {
    onWarn?.(`[红队盲审-对话清理提示] 未能自动清理本次审查对话 (${cleanup.reason || '未知原因'})，不影响已获取的审稿回执。`);
  }

  return {
    data: {
      ok: true,
      skipped: false,
      reply,
      modelMode: actualModel,
      thinkingLevel: actualThinking,
      requestedModel: selectedModel,
      requestedThinkingLevel: thinkingLevel,
      modelVerified,
      durationSeconds: typeof rawResult === 'object' ? (rawResult?.duration_seconds ?? null) : null,
      pageUrl: (typeof rawResult === 'object' && rawResult?.page_url) || DEFAULT_GEMINI_URL,
      chatId,
      newChat,
      deleteAfterChat,
      deleted,
      cleanup,
      recoveredByContinue,
      recoveredByFreshSession,
      toolUsed: toolName,
    },
    fallbackUsed: false,
  };
}

function readTextFile(filePath, label) {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(studioRoot, filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`找不到${label}文件: ${abs}`);
  }
  if (!fs.statSync(abs).isFile()) {
    throw new Error(`${label}路径不是普通文件: ${abs}`);
  }
  return { abs, text: fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').trim() };
}

function resolveAttachmentPaths(rawAttachments) {
  const list = Array.isArray(rawAttachments) ? rawAttachments : (rawAttachments ? [rawAttachments] : []);
  const out = [];
  for (const item of list) {
    const whole = String(item || '').trim();
    if (!whole) continue;
    const wholeAbs = path.isAbsolute(whole) ? whole : path.resolve(studioRoot, whole);
    if (fs.existsSync(wholeAbs) && fs.statSync(wholeAbs).isFile()) {
      out.push(wholeAbs);
      continue;
    }
    for (const part of whole.split(';')) {
      const clean = part.trim();
      if (!clean) continue;
      const abs = path.isAbsolute(clean) ? clean : path.resolve(studioRoot, clean);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`找不到附件文件: ${abs}`);
      }
      out.push(abs);
    }
  }
  return out;
}

export function parseNumericFlag(raw, name, defaultVal, { min = 0, max = Infinity, allowPercentSuffix = false } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultVal;
  let cleaned = String(raw).trim();
  if (allowPercentSuffix && cleaned.endsWith('%')) {
    cleaned = cleaned.slice(0, -1).trim();
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`参数 --${name} 的值 "${raw}" 无效，请填写合法数字（范围 ${min}～${max === Infinity ? '正无穷' : max}）。`);
  }
  return num;
}

async function runStatus() {
  const mcpCfg = loadGeminiMcpConfig();
  return withSerialCooldownLock(
    async () => {
      const client = createMcpStdioClient(mcpCfg);
      try {
        const status = await client.callTool('gemini_status', {}, { timeoutMs: 45000 });
        return {
          transport: '@ferrianes/gemini-mcp',
          configPath: mcpCfg.configPath,
          cdpPort: Number(mcpCfg.env.GEMINI_MCP_CDP_PORT || 9333),
          browser: mcpCfg.env.GEMINI_MCP_BROWSER,
          profileDir: mcpCfg.env.GEMINI_MCP_USER_DATA_DIR,
          profile: mcpCfg.env.GEMINI_MCP_PROFILE,
          status,
        };
      } finally {
        await client.close();
      }
    },
    { lockDir: logDir, cooldownMs: 0, recordCooldown: false },
  );
}

function psQuote(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

async function launchDedicatedLoginBrowser() {
  const mcpCfg = loadGeminiMcpConfig();
  const browserExe = String(mcpCfg.env.GEMINI_MCP_BROWSER || DEFAULT_EDGE_EXE).trim();
  const userDataDir = String(mcpCfg.env.GEMINI_MCP_USER_DATA_DIR || DEFAULT_PROFILE_DIR).trim();
  const profileDir = String(mcpCfg.env.GEMINI_MCP_PROFILE || 'Profile 1').trim();
  const portNum = parseNumericFlag(mcpCfg.env.GEMINI_MCP_CDP_PORT || '9333', 'GEMINI_MCP_CDP_PORT', 9333, { min: 1, max: 65535 });
  const cdpPort = String(Math.trunc(portNum));
  for (const [lbl, val] of [['GEMINI_MCP_BROWSER', browserExe], ['GEMINI_MCP_USER_DATA_DIR', userDataDir], ['GEMINI_MCP_PROFILE', profileDir]]) {
    if (/["\r\n]/u.test(val)) {
      throw new Error(`配置项 ${lbl} 含非法引号或换行符: ${val}`);
    }
  }

  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, { signal: AbortSignal.timeout(1200) });
    if (res.ok) {
      return {
        launched: false,
        alreadyRunning: true,
        browser: browserExe,
        userDataDir,
        profileDir,
        cdpPort: Number(cdpPort),
        url: DEFAULT_GEMINI_URL,
        nextStep: '专用独立浏览器已在运行中（CDP 端口已就绪），直接切换到该窗口检查登录态或运行 status 即可。',
      };
    }
  } catch {}

  if (!fs.existsSync(browserExe)) {
    throw new Error(`找不到专用浏览器可执行文件: ${browserExe}`);
  }
  fs.mkdirSync(userDataDir, { recursive: true });

  const cmdLine =
    `"${browserExe}" --remote-debugging-port=${cdpPort} ` +
    `--user-data-dir="${userDataDir}" --profile-directory="${profileDir}" ` +
    `--no-first-run --no-default-browser-check "${DEFAULT_GEMINI_URL}"`;

  const pidRaw = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new();$ErrorActionPreference="Stop";' +
        '$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ' +
        psQuote(cmdLine) +
        ' }; if ($res.ReturnValue -ne 0) { throw ("拉起独立浏览器失败，返回码: " + $res.ReturnValue) }; $res.ProcessId',
    ],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();

  return {
    launched: true,
    pid: Number(pidRaw),
    browser: browserExe,
    userDataDir,
    profileDir,
    cdpPort: Number(cdpPort),
    url: DEFAULT_GEMINI_URL,
    nextStep: '请在新弹出的独立浏览器窗口中登录 Google 账号并选好最强高配模型（如 4 Carbon / 4 Neon），登录完成后跑 status 验证即可。',
  };
}

async function runDeleteChat(values) {
  const chatId = values['id'] ? String(values['id']).trim() : '';
  const mcpCfg = loadGeminiMcpConfig();
  return withSerialCooldownLock(
    async () => {
      const client = createMcpStdioClient(mcpCfg);
      try {
        return await client.callTool('gemini_delete_chat', chatId ? { chat_id: chatId } : {}, { timeoutMs: 45000 });
      } finally {
        await client.close();
      }
    },
    { lockDir: logDir, cooldownMs: 0, recordCooldown: false },
  );
}

// 网页桥两次调用都开新会话。首看只用中性说明和摘要，不把本机路径列表发进提示词。
export function mediaReviewHeader(header, filePaths, { firstPass = false, firstReceipt } = {}) {
  if (firstPass) {
    const { kind, materialSha256, media } = JSON.parse(header);
    if (!['static','proxy','original'].includes(kind) || !/^[a-f0-9]{64}$/u.test(materialSha256) ||
        !Array.isArray(media) || !media.length || media.length !== filePaths.length ||
        media.some((f,i) => f !== filePaths[i] || !/\.(?:png|jpe?g|mp4|mov|mkv|webm)$/iu.test(f)))
      throw Error('首看只能按本批原顺序附纯媒体，不能混入对稿材料');
    return '只根据附件复述你看懂的动作、变化和困惑。静帧不能判断运动和声音。' +
      '只回传以下完整格式，摘要原样保留，first_look 填你的首看原话。\n' +
      '<<<FIRST_LOOK_JSON>>>\n' + JSON.stringify({material_sha256:materialSha256,first_look:'<独立首看原话>'}) +
      '\n<<<END_FIRST_LOOK_JSON>>>';
  }
  if (firstReceipt === undefined) return header;
  const key = /^对稿单。顶层回传 material_sha256=([a-f0-9]{64})，/u.exec(header)?.[1];
  const firstLook = readFirstLook(firstReceipt, key);
  return header + '\n\n本批独立首看原话只作记录。请在回执顶层逐字保留以下字段。\n' +
    JSON.stringify({first_look:firstLook});
}

async function review(values) {
  if (values['端口'] || values['并发']) {
    console.error('[红队盲审] 已切换至 @ferrianes/gemini-mcp 严格串行通道，旧 --端口 / --并发 参数已忽略。');
  }

  const hasMaterials = Boolean(values['剧本'] || values['分镜'] || values['备稿包'] || values['原著']);
  const hasCustomPrompt = Boolean(values['提示'] || values['提示文件']);
  const filePaths = resolveAttachmentPaths(values['附件']);

  if (!hasMaterials && !hasCustomPrompt && filePaths.length === 0) {
    throw new Error('请至少提供一句 --提示 / --提示文件，或通过 --剧本、--分镜、--备稿包、--原著、--附件 指定待审材料');
  }

  const firstPass = values['期望标记'] === '<<<FIRST_LOOK_JSON>>>';
  if (firstPass && (hasMaterials || values['首看回执'] || values['中性说明'] || values['复用对话'] || values['笔记']))
    throw Error('首看必须独立开窗，不能附对稿、旧回执或背景说明');
  const inlineSourcePaths = ['提示文件', '原著', '备稿包', '剧本', '分镜', '首看回执']
    .map(k => values[k])
    .filter(Boolean)
    .map(p => path.resolve(String(p).trim()));
  // 先校验内联输入路径黑名单，防止 --原著 传入全本原稿或 --提示文件 传入敏感配置文件
  assertNoOutboundSecrets({ prompt: '', filePaths: [], inlineSourcePaths });

  const rawHeader = values['提示文件']
    ? readTextFile(values['提示文件'], '自定义提示词').text
    : (values['提示'] ? String(values['提示']).trim() : DEFAULT_REDTEAM_PROMPT);
  const header = mediaReviewHeader(rawHeader, filePaths, {
    firstPass, firstReceipt: values['首看回执'] === undefined ? undefined : readTextFile(values['首看回执'], '首看回执').text,
  });

  const novelObj = values['原著'] ? readTextFile(values['原著'], '原著') : null;
  if (novelObj && novelObj.text.length > 150000) {
    const err = new Error(`红队网页桥安全拦截：--原著 文本长度 ${novelObj.text.length} 字超出单集切片上限 150,000 字（疑似传入原著全本），请按本集覆盖章切片出站。`);
    err.code = 'OUTBOUND_SECRET_BLOCKED';
    throw err;
  }

  const fullPrompt = buildNaturalReviewPrompt({
    header,
    novel: novelObj ? novelObj.text : '',
    prepPack: values['备稿包'] ? readTextFile(values['备稿包'], '备稿包').text : '',
    script: values['剧本'] ? readTextFile(values['剧本'], '剧本').text : '',
    storyboard: values['分镜'] ? readTextFile(values['分镜'], '分镜').text : '',
  });
  assertNoOutboundSecrets({ prompt: fullPrompt, filePaths, inlineSourcePaths });

  const cooldownMs = parseNumericFlag(values['冷却'], '冷却', DEFAULT_COOLDOWN_MS, { min: 0 });
  const timeoutSec = parseNumericFlag(values['超时'], '超时', 300, { min: 20 });
  const timeoutMs = timeoutSec * 1000;
  const staleLockMs = Math.max(600000, timeoutMs + 180000);

  const mcpCfg = loadGeminiMcpConfig();

  const { data } = await withSerialCooldownLock(
    async ({ markWebTouched }) => {
      const client = createMcpStdioClient(mcpCfg);
      try {
        return await requestReviewViaMcp(
          client,
          {
            prompt: fullPrompt,
            targetUrl: values['gem'] ? String(values['gem']).trim() : '',
            notebookName: values['笔记'] ? String(values['笔记']).trim() : '',
            modelMode: values['模型'],
            thinkingLevel: values['思考深度'],
            resetChat: !values['复用对话'],
            deleteAfterChat: Boolean(values['自动清理']) && !values['保留对话'] && !values['复用对话'],
            filePaths,
            neutralContext: values['中性说明'] ? String(values['中性说明']).trim() : '',
            requiredMarker: values['期望标记'] ? String(values['期望标记']).trim() : '',
            clipId: values['片段标识'] ? String(values['片段标识']).trim() : '',
            skipOnBlocked: Boolean(values['遇阻跳过']),
          },
          {
            timeoutMs,
            onWebTouched: markWebTouched,
            blockedLogDir: logDir,
          },
        );
      } finally {
        await client.close();
      }
    },
    { lockDir: logDir, cooldownMs, staleLockMs, enforceBackoff: !values['解除退避'] },
  );

  if (data.skipped) {
    const skipPayload = JSON.stringify({
      status: data.status,
      clip_id: data.clipId,
      code: data.code,
      reason: data.reason,
      blockedLogPath: data.blockedLogPath,
      lastReply: data.reply,
    }, null, 2);
    if (values['输出']) {
      const cleanedOut = String(values['输出']).trim();
      if (!cleanedOut) throw new Error('输出路径不能为空白字符。');
      const targetAbs = path.isAbsolute(cleanedOut) ? cleanedOut : path.resolve(studioRoot, cleanedOut);
      const outAbs = 安全输出路径(null, targetAbs, { studioRoot });
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      写入派生文稿(outAbs, `# 遇阻跳过回执（manual_check_safety_blocked）\n\n<<<MEDIA_AUDIT_JSON>>>\n${skipPayload}\n<<<END_MEDIA_AUDIT_JSON>>>\n`);
    }
    console.log(skipPayload);
    return;
  }

  if (values['输出']) {
    const cleanedOut = String(values['输出']).trim();
    if (!cleanedOut) throw new Error('输出路径不能为空白字符。');
    const targetAbs = path.isAbsolute(cleanedOut) ? cleanedOut : path.resolve(studioRoot, cleanedOut);
    const outAbs = 安全输出路径(null, targetAbs, { studioRoot });
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const headerBlock =
      `# 红队网页盲审回执\n\n` +
      `- 来源页面：${data.pageUrl || DEFAULT_GEMINI_URL}\n` +
      `- 模型档位：${data.modelMode || '未回传'}\n` +
      `- 思考深度：${data.thinkingLevel || '未回传'}（${data.modelVerified ? '回执可核' : '待人工核实'}）\n` +
      `- 生成时间：${new Date().toISOString()}\n\n---\n\n`;
    写入派生文稿(outAbs, headerBlock + data.reply + '\n');
  }

  console.log(data.reply);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      剧本: { type: 'string' },
      原著: { type: 'string' },
      备稿包: { type: 'string' },
      分镜: { type: 'string' },
      提示: { type: 'string' },
      提示文件: { type: 'string' },
      首看回执: { type: 'string' },
      附件: { type: 'string', multiple: true },
      gem: { type: 'string' },
      模型: { type: 'string' },
      思考深度: { type: 'string' },
      笔记: { type: 'string' },
      并发: { type: 'string' },
      输出: { type: 'string' },
      超时: { type: 'string' },
      端口: { type: 'string' },
      冷却: { type: 'string' },
      中性说明: { type: 'string' },
      期望标记: { type: 'string' },
      片段标识: { type: 'string' },
      id: { type: 'string' },
      复用对话: { type: 'boolean' },
      保留对话: { type: 'boolean' },
      自动清理: { type: 'boolean' },
      解除退避: { type: 'boolean' },
      遇阻跳过: { type: 'boolean' },
      help: { type: 'boolean' },
      帮助: { type: 'boolean' },
    },
  });

  const mode = positionals[0] || 'status';
  if (values.help || values['帮助']) {
    console.log(JSON.stringify({
      用法: 'node 工作室/源码/红队网页桥/控制与调用.mjs <login|status|review|delete> [参数]',
      说明: '底层使用本地 @ferrianes/gemini-mcp（独立浏览器配置保活，免插件免隧道；极简低噪模式：彻底不查额度、默认沿用网页端已选高配模型并自动锁定 Thinking level = High、不自动删历史，仅做 new_chat: true + 填词发送 + 30s 轮间冷却 + 多步调用 3s 停顿；遇拒答或缺少 --期望标记 一律断链开新窗补中性说明重试最多 1 次，禁原地发「继续」，批处理传 --遇阻跳过 记入安全拦截跳过日志并跳过续跑）',
      示例: [
        'node 工作室/源码/红队网页桥/控制与调用.mjs login',
        'node 工作室/源码/红队网页桥/控制与调用.mjs status',
        'node 工作室/源码/红队网页桥/控制与调用.mjs review --提示文件 <盲审包.md> [--附件 <文件1;文件2>] [--首看回执 <同批首看.md>] [--期望标记 "<<<MEDIA_AUDIT_JSON>>>"] [--片段标识 <clipId>] [--中性说明 <场次说明>] [--遇阻跳过] [--模型 neon] [--思考深度 high] [--自动清理] [--输出 <回执.md>]',
        'node 工作室/源码/红队网页桥/控制与调用.mjs delete --id <chat_id>',
      ],
    }, null, 2));
    return;
  }

  if (mode === 'login') {
    console.log(JSON.stringify(await launchDedicatedLoginBrowser(), null, 2));
    return;
  }

  if (mode === 'delete') {
    console.log(JSON.stringify(await runDeleteChat(values), null, 2));
    return;
  }

  if (mode === 'start' || mode === 'stop' || mode === 'reload-ext') {
    console.log(JSON.stringify({
      deprecated: true,
      command: mode,
      message: '旧 18765 本地 HTTP 桥与浏览器扩展已淘汰，现已改用本地 @ferrianes/gemini-mcp，无需手动 start/stop/reload-ext，请直接运行 login / status / review / delete。',
    }, null, 2));
    return;
  }

  if (mode === 'status') {
    console.log(JSON.stringify(await runStatus(), null, 2));
    return;
  }

  if (mode === 'review') {
    await review(values);
    return;
  }

  throw new Error(`未知子命令 ${mode}，支持 login / status / review / delete`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
