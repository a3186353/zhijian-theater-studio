import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkToonflowWriteGuard } from './Toonflow写前校验.mjs';
import {
  inspectToonflowNodeLifecycle,
  routeVideoShotPlatform,
  SHORT_SHOT_THRESHOLD_SEC,
} from './分集派生与核验.mjs';

const DEFAULT_CLI_JS = process.env.OIIOII_CLI_JS || String.raw`F:\oiioii-cli\npm\node_modules\@oiioii\cli\dist\cli.js`;
const DEFAULT_TARGET_WS_NAME = process.env.OIIOII_WORKSPACE_NAME || '';
const MAX_REFERENCES = 50;

// 兼容旧引用保留导出；具体剧目分集清单须通过 --episode / files 参数或项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 提供
export const DEFAULT_EPISODE_FILES = Object.freeze([]);

/** Walk up from `toonsDir` to load `配置/同步规则.json` -> `oiioiiDefaults` without hardcoding show metadata. */
export function loadProjectOiioiiDefaults(toonsDir) {
  if (!toonsDir) return {};
  let cur = path.resolve(toonsDir);
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(cur, '配置', '同步规则.json');
    if (fs.existsSync(candidate)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/u, ''));
      } catch (err) {
        throw new Error(`项目同步规则 JSON 解析失败 (${candidate}): ${err.message}`);
      }
      const defaults = parsed?.oiioiiDefaults;
      return defaults && typeof defaults === 'object' ? defaults : {};
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return {};
}

function deriveEpisodeTag(fileStr, idx) {
  const base = path.basename(fileStr, path.extname(fileStr));
  const mEp = base.match(/(?:^|[^A-Za-z0-9])(ep\d+)(?!\d)/iu);
  if (mEp) return mEp[1].toLowerCase();
  const mZh = base.match(/第\s*0*(\d+)\s*集/u);
  if (mZh) return `ep${Number(mZh[1])}`;
  const mNum = base.match(/^0*(\d{1,4})[\s_｜|-]/u);
  if (mNum) return `ep${Number(mNum[1])}`;
  return `ep${idx + 1}`;
}

export function resolveEpisodeFiles({ files, episode, defaults = {} } = {}) {
  const configured = Array.isArray(defaults?.episodeFiles) ? defaults.episodeFiles : [];

  const filterByToken = (pool, token) => {
    const norm = /^\d+$/u.test(token) ? `ep${Number(token)}` : token.toLowerCase();
    return pool.filter(item => {
      const epVal = String(item?.ep || '').toLowerCase();
      const fileVal = String(item?.file || '').toLowerCase();
      return epVal === norm || fileVal === token.toLowerCase() || path.basename(fileVal) === token.toLowerCase();
    });
  };

  if (files !== undefined && files !== null) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('缺少目标分集画布清单（files / --episode）：请至少提供 1 个分集画布，或在项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 中配置。');
    }
    if (!episode || (Array.isArray(episode) && episode.length === 0)) return files;
    const tokens = (Array.isArray(episode) ? episode : [episode])
      .flatMap(v => String(v || '').split(/[,，]/u))
      .map(s => s.trim())
      .filter(Boolean);
    const matched = tokens.flatMap(tk => filterByToken(files, tk));
    if (!matched.length) {
      throw new Error(`未在分集画布清单中匹配到 --episode "${tokens.join(',')}"。`);
    }
    return matched;
  }

  if (episode !== undefined && episode !== null && (!Array.isArray(episode) || episode.length > 0)) {
    const rawEntries = Array.isArray(episode) ? episode : [episode];
    const parsedList = [];
    for (const rawEntry of rawEntries) {
      const trimmed = String(rawEntry ?? '').trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        let jsonVal;
        try {
          jsonVal = JSON.parse(trimmed);
        } catch (err) {
          throw new Error(`--episode JSON 解析失败: ${err.message}`);
        }
        const arr = Array.isArray(jsonVal) ? jsonVal : [jsonVal];
        for (const item of arr) {
          if (!item?.file) throw new Error('--episode JSON 项缺少 file 字段。');
          parsedList.push({
            ep: String(item.ep || deriveEpisodeTag(item.file, parsedList.length)),
            title: String(item.title || item.ep || path.basename(item.file, '.json')),
            file: String(item.file),
          });
        }
        continue;
      }
      for (const token of trimmed.split(/[,，]/u).map(s => s.trim()).filter(Boolean)) {
        const kv = token.match(/^([A-Za-z0-9_-]+)\s*[:=]\s*(.+)$/u);
        if (kv && !(kv[1].length === 1 && /^[\\/]/.test(kv[2]))) {
          const ep = kv[1].trim();
          const file = kv[2].trim();
          parsedList.push({ ep, title: ep.toUpperCase(), file });
        } else if (/\.json$/iu.test(token)) {
          const ep = deriveEpisodeTag(token, parsedList.length);
          parsedList.push({ ep, title: path.basename(token, '.json'), file: token });
        } else {
          const hits = filterByToken(configured, token);
          if (!hits.length) {
            throw new Error(
              `未找到分集 "${token}" 的画布配置：请按 "--episode ep1:画布文件.json" 显式指定画布路径，或在项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 中配置。`,
            );
          }
          parsedList.push(...hits);
        }
      }
    }
    if (parsedList.length > 0) return parsedList;
  }

  if (configured.length > 0) return configured;

  throw new Error(
    '缺少目标分集画布清单（--episode / files）：请显式传入 --episode <ep:画布.json>（或 files 参数），或在项目 配置/同步规则.json 的 oiioiiDefaults.episodeFiles 中配置。',
  );
}

const MEDIA_PREFIX = {
  image: 'hogi://image/',
  audio: 'hogi://audio/',
  video: 'hogi://video/',
};

const TAG_LABEL = {
  image: '@图片',
  audio: '@音频',
  video: '@视频',
};

const EMPTY_STATUSES = new Set(['', 'empty', 'draft', 'idle', 'created', 'unsubmitted', 'blank']);
const NON_EMPTY_STATUSES = new Set([
  'queued', 'pending', 'running', 'processing', 'in_progress',
  'submitted', 'generating', 'completed', 'succeeded', 'success', 'failed', 'error',
  'generated_adopted', 'generated_pending_review',
]);

/**
 * Extract canonical segment ID from multi-part labels (e.g. "② 再点出片｜EP5-FIGHT-24S｜..." -> "EP5-FIGHT-24S").
 */
export function extractSegFromLabel(label) {
  const raw = String(label || '').trim();
  if (!raw) return '';
  const parts = raw.split(/[｜|]/u).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^(?:EP\d+|SC\d+|SEG\d+|PJ\d+|S\d+)[A-Za-z0-9_-]*$/iu.test(part)) {
      return part;
    }
  }
  for (const part of parts) {
    const m = part.match(/^((?:EP\d+|SC\d+|SEG\d+|PJ\d+|S\d+)[A-Za-z0-9_-]*)/iu);
    if (m) return m[1];
  }
  return parts[0] || raw;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Execute @oiioii/cli with retry on transient network, timeout, or log-lock errors. */
export function runOiioii(args, { cliJs = DEFAULT_CLI_JS, maxTries = 6, timeoutMs = 45000 } = {}) {
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      const stdout = execFileSync(process.execPath, [cliJs, ...args], {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        timeout: timeoutMs,
        windowsHide: true,
      });
      return JSON.parse(stdout);
    } catch (e) {
      const msg = [e?.stdout, e?.stderr, e?.message, e?.code].filter(Boolean).join('\n');
      if (attempt < maxTries && (
        /NETWORK_ERROR|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|HttpRequestTimeoutError|AbortError|timed?\s*out/iu.test(msg)
      )) {
        sleepMs(2500 * attempt);
        continue;
      }
      throw e;
    }
  }
  throw new Error('OiiOii CLI retry exhausted');
}

/** Parse an entry from Toonflow `data.referenceOrder.in` into `{ source, sourceHandle }`. */
export function parseReferenceOrderKey(entry) {
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    if (typeof entry.source === 'string' && entry.source) {
      return { source: entry.source, sourceHandle: typeof entry.sourceHandle === 'string' ? entry.sourceHandle : null };
    }
    throw new Error(`Invalid referenceOrder entry object: ${JSON.stringify(entry)}`);
  }
  if (typeof entry !== 'string' || !entry.trim()) {
    throw new Error(`Invalid referenceOrder entry: ${JSON.stringify(entry)}`);
  }
  let decoded = entry;
  try {
    decoded = decodeURIComponent(entry);
  } catch {
    decoded = entry;
  }
  if (decoded.startsWith('[')) {
    const parsed = JSON.parse(decoded);
    if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || !parsed[0]) {
      throw new Error(`Invalid referenceOrder tuple: ${entry}`);
    }
    return { source: parsed[0], sourceHandle: typeof parsed[1] === 'string' ? parsed[1] : null };
  }
  return { source: decoded, sourceHandle: null };
}

function inferMediaTypeFromOutputsOrNode(sourceNode, edge) {
  const outputs = sourceNode?.data?.outputs || {};
  const handle = edge?.sourceHandle;
  const direct = handle && outputs[handle] ? outputs[handle] : null;
  const candidate = direct || outputs.audio || outputs.image || outputs.video || outputs.text || null;

  const dataType = String(candidate?.dataType || '').toUpperCase();
  if (dataType === 'IMAGE') return { mediaType: 'image', output: candidate };
  if (dataType === 'AUDIO') return { mediaType: 'audio', output: candidate };
  if (dataType === 'VIDEO') return { mediaType: 'video', output: candidate };
  if (dataType === 'STRING') return { mediaType: 'text', output: candidate };

  const mime = String(candidate?.value?.mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return { mediaType: 'image', output: candidate };
  if (mime.startsWith('audio/')) return { mediaType: 'audio', output: candidate };
  if (mime.startsWith('video/')) return { mediaType: 'video', output: candidate };

  if (handle === 'audio' || sourceNode?.type === 'remote-audioNode') return { mediaType: 'audio', output: candidate };
  if (handle === 'video' || sourceNode?.type === 'remote-videoNode' || sourceNode?.type === 'remote-videoGenerationNode') {
    return { mediaType: 'video', output: candidate };
  }
  if (handle === 'image' || sourceNode?.type === 'remote-imageNode' || sourceNode?.type === 'remote-imageGenerationNode') {
    return { mediaType: 'image', output: candidate };
  }
  if (handle === 'text' || sourceNode?.type === 'remote-textNode') return { mediaType: 'text', output: candidate };

  return { mediaType: null, output: candidate };
}

/** Resolve source media type and relative path/text for one edge targeting a video node. */
export function resolveSourceOutput(sourceNode, edge, targetLabel = '') {
  if (!sourceNode) {
    throw new Error(`Missing source node ${edge?.source} for target ${targetLabel || edge?.target}`);
  }
  const { mediaType, output } = inferMediaTypeFromOutputsOrNode(sourceNode, edge);
  if (!mediaType) {
    throw new Error(
      `Unsupported source node output type for ${sourceNode.id} (${sourceNode.type}) -> ${targetLabel || edge?.target}`,
    );
  }
  if (mediaType === 'text') {
    const text = typeof output?.value === 'string'
      ? output.value
      : String(sourceNode.data?.text ?? sourceNode.data?.content ?? '');
    return {
      mediaType: 'text',
      rel: null,
      text,
      sourceId: sourceNode.id,
      sourceHandle: edge?.sourceHandle ?? 'text',
      sourceType: sourceNode.type,
      sourceLabel: sourceNode.data?.label || sourceNode.id,
    };
  }
  const rel = output?.value?.url;
  if (typeof rel !== 'string' || !rel.trim()) {
    throw new Error(
      `Missing ${mediaType} output URL on source ${sourceNode.id} (${sourceNode.data?.label || sourceNode.type}) -> ${targetLabel || edge?.target}`,
    );
  }
  return {
    mediaType,
    rel: rel.trim(),
    text: null,
    sourceId: sourceNode.id,
    sourceHandle: edge?.sourceHandle ?? mediaType,
    sourceType: sourceNode.type,
    sourceLabel: sourceNode.data?.label || sourceNode.id,
  };
}

/**
 * Order incoming edges of a video generation node by `data.referenceOrder.in`,
 * appending any connected edges not yet listed in `referenceOrder.in` in edge order.
 */
export function orderIncomingEdges(videoNode, allEdges) {
  const incoming = (allEdges || []).filter(e => e.target === videoNode.id && (!e.targetHandle || e.targetHandle === 'in'));
  const orderList = videoNode?.data?.referenceOrder?.in;
  if (!Array.isArray(orderList) || orderList.length === 0) return incoming;

  const remaining = incoming.map((edge, index) => ({ edge, index, used: false }));
  const ordered = [];
  for (const rawEntry of orderList) {
    const { source, sourceHandle } = parseReferenceOrderKey(rawEntry);
    const match = remaining.find(item => !item.used
      && item.edge.source === source
      && (sourceHandle === null || !item.edge.sourceHandle || item.edge.sourceHandle === sourceHandle));
    if (!match) {
      throw new Error(
        `referenceOrder.in entry (${source}, ${sourceHandle ?? '*'}) has no matching incoming edge on node ${videoNode.id} (${videoNode.data?.label || ''})`,
      );
    }
    match.used = true;
    ordered.push(match.edge);
  }
  for (const item of remaining) {
    if (!item.used) ordered.push(item.edge);
  }
  return ordered;
}

/** Assign independent 1-based `@图片i` / `@音频j` / `@视频k` tags per media type while keeping overall `{{ref k}}` slots. */
export function buildSlotMappings(resolvedSlots) {
  const counts = { image: 0, audio: 0, video: 0 };
  return resolvedSlots.map((slot, index) => {
    const slotNumber = index + 1;
    if (slot.mediaType === 'text') {
      return { ...slot, slotNumber, perTypeIndex: null, oiioiiTag: `参考 ${slotNumber}` };
    }
    const prefix = TAG_LABEL[slot.mediaType];
    if (!prefix) throw new Error(`Unsupported mediaType: ${slot.mediaType}`);
    counts[slot.mediaType] += 1;
    const perTypeIndex = counts[slot.mediaType];
    return {
      ...slot,
      slotNumber,
      perTypeIndex,
      oiioiiTag: `${prefix}${perTypeIndex}`,
    };
  });
}

/** Convert Toonflow `{{ref k}}` tags using per-media independent 1-based OiiOii tags. */
export function convertPromptTags(rawPrompt, slotMappings, nodeLabel = '') {
  return String(rawPrompt || '').replace(/\{\{ref\s+(\d+)\}\}/g, (_, numStr) => {
    const idx = Number(numStr);
    const slot = slotMappings[idx - 1];
    if (!slot) {
      throw new Error(
        `Prompt on node ${nodeLabel || '(unknown)'} references {{ref ${numStr}}}, but only ${slotMappings.length} incoming reference(s) exist`,
      );
    }
    return slot.oiioiiTag;
  });
}

export function isPlaceholderOiioiiUri(uri) {
  return typeof uri === 'string' && /^hogi:\/\/(?:image|audio|video)\/(?:pending_|dryrun_)/iu.test(uri.trim());
}

export function cacheHasValidUri(cache, rel, mediaType) {
  const prefix = MEDIA_PREFIX[mediaType];
  if (!prefix) return false;
  const value = cache?.[rel];
  return typeof value === 'string'
    && value.startsWith(prefix)
    && value.length > prefix.length
    && !isPlaceholderOiioiiUri(value);
}

function dryRunPlaceholderUri(rel, mediaType) {
  const slug = path.basename(rel).replace(/[^A-Za-z0-9._-]+/g, '_') || mediaType;
  return `${MEDIA_PREFIX[mediaType]}dryrun_${slug}`;
}

function referenceKey(ref) {
  if (ref?.kind === 'media') return `media:${ref.uri}`;
  if (ref?.kind === 'workspace_asset') return `asset:${ref.asset_type}:${ref.asset_id}`;
  return JSON.stringify(ref);
}

/** Detect whether a remote OiiOii canvas node has already been submitted or holds non-empty output. */
export function isNodeNonEmptyOrSubmitted(remoteAsset) {
  if (!remoteAsset || typeof remoteAsset !== 'object') {
    return { nonEmpty: false, reason: 'no_remote_asset' };
  }
  const rawStatus = remoteAsset.status ?? remoteAsset.state ?? remoteAsset.generation_status ?? remoteAsset.task_status;
  if (rawStatus !== undefined && rawStatus !== null) {
    const normalized = String(rawStatus).trim().toLowerCase();
    if (NON_EMPTY_STATUSES.has(normalized) || (normalized && !EMPTY_STATUSES.has(normalized))) {
      return { nonEmpty: true, reason: `status=${rawStatus}` };
    }
  }
  if (remoteAsset.is_empty === false) return { nonEmpty: true, reason: 'is_empty=false' };
  if (remoteAsset.has_result === true || remoteAsset.submitted === true) {
    return { nonEmpty: true, reason: 'submitted_or_has_result' };
  }
  for (const field of ['task_id', 'taskId', 'result_url', 'resultUrl', 'output_uri', 'outputUri']) {
    if (typeof remoteAsset[field] === 'string' && remoteAsset[field].trim()) {
      return { nonEmpty: true, reason: `${field}=${remoteAsset[field].trim()}` };
    }
  }
  if (typeof remoteAsset.uri === 'string') {
    const uri = remoteAsset.uri.trim();
    if (uri && !uri.startsWith('hogi://asset/')) {
      return { nonEmpty: true, reason: `uri=${uri}` };
    }
  }
  return { nonEmpty: false, reason: 'empty' };
}

/** Merge references preserving existing order, or replacing in full when `replace=true`. */
export function mergeNodeReferences(existingRefs = [], desiredRefs = [], { replace = false } = {}) {
  const sourceList = replace ? (desiredRefs || []) : [...(existingRefs || []), ...(desiredRefs || [])];
  const merged = [];
  const seen = new Set();
  for (const ref of sourceList) {
    const key = referenceKey(ref);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(ref);
    }
  }
  if (merged.length > MAX_REFERENCES) {
    throw new Error(`Merged references count (${merged.length}) exceeds limit (${MAX_REFERENCES})`);
  }
  return merged;
}

/** Merge generation_config preserving existing non-empty settings unless `replace=true`. */
export function mergeGenerationConfig(existingConfig = {}, desiredConfig = {}, { replace = false } = {}) {
  const merged = replace ? {} : { ...(existingConfig || {}) };
  for (const [k, v] of Object.entries(desiredConfig || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (replace || merged[k] === undefined || merged[k] === null || merged[k] === '') {
      merged[k] = v;
    }
  }
  if (merged.model_version && !merged.mcp_method_name && desiredConfig?.mcp_method_name) {
    merged.mcp_method_name = desiredConfig.mcp_method_name;
  }
  return merged;
}

function resolvePromptAgainstMergedReferences(rawPrompt, slotMappings, mergedReferences, nodeLabel) {
  const perTypePosition = new Map();
  const counts = { image: 0, audio: 0, video: 0 };
  for (const ref of mergedReferences) {
    const type = ref.kind === 'workspace_asset' ? 'image' : ref.media_type;
    if (!TAG_LABEL[type]) continue;
    counts[type] += 1;
    perTypePosition.set(referenceKey(ref), `${TAG_LABEL[type]}${counts[type]}`);
  }
  const adjustedSlots = slotMappings.map(slot => {
    if (slot.mediaType === 'text' || !slot.uri) return slot;
    const mappedTag = perTypePosition.get(`media:${slot.uri}`);
    return mappedTag ? { ...slot, oiioiiTag: mappedTag } : slot;
  });
  return convertPromptTags(rawPrompt, adjustedSlots, nodeLabel);
}

function shallowEqualRefs(a = [], b = []) {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => referenceKey(item) === referenceKey(b[idx]));
}

function shallowEqualConfig(a = {}, b = {}) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    if ((a?.[k] ?? undefined) !== (b?.[k] ?? undefined)) return false;
  }
  return true;
}

function parseJsonArraySafe(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function canonicalizePromptForCompare(prompt, refs = []) {
  const imgs = [];
  const auds = [];
  const vids = [];
  for (const r of refs) {
    const uri = String(r?.uri || r || '');
    if (uri.startsWith('hogi://image/')) imgs.push(`[Image:${uri.slice('hogi://'.length)}]`);
    else if (uri.startsWith('hogi://audio/')) auds.push(`[Audio:${uri.slice('hogi://'.length)}]`);
    else if (uri.startsWith('hogi://video/')) vids.push(`[Video:${uri.slice('hogi://'.length)}]`);
  }
  return String(prompt ?? '')
    .replace(/@图片(\d+)/gu, (_, n) => imgs[Number(n) - 1] ?? `@图片${n}`)
    .replace(/@音频(\d+)/gu, (_, n) => auds[Number(n) - 1] ?? `@音频${n}`)
    .replace(/@视频(\d+)/gu, (_, n) => vids[Number(n) - 1] ?? `@视频${n}`);
}

function extractExistingNodeState(existingNode) {
  const md = existingNode?.metadata && typeof existingNode.metadata === 'object' ? existingNode.metadata : null;
  let existingRefs = Array.isArray(existingNode?.references) ? existingNode.references : null;
  if (!existingRefs && md) {
    const imgs = parseJsonArraySafe(md['agentGen.referenceImages']).map(uri => ({ kind: 'media', media_type: 'image', uri }));
    const auds = parseJsonArraySafe(md['agentGen.referenceAudios']).map(uri => ({ kind: 'media', media_type: 'audio', uri }));
    const vids = parseJsonArraySafe(md['agentGen.referenceVideos']).map(uri => ({ kind: 'media', media_type: 'video', uri }));
    existingRefs = [...imgs, ...auds, ...vids];
  }

  let existingConfig = existingNode?.generation_config && typeof existingNode.generation_config === 'object'
    ? existingNode.generation_config
    : null;
  if ((!existingConfig || Object.keys(existingConfig).length === 0) && md) {
    const cfg = {};
    if (md['agentGen.mcpMethodName']) cfg.mcp_method_name = String(md['agentGen.mcpMethodName']);
    if (md['agentGen.modelVersion']) cfg.model_version = String(md['agentGen.modelVersion']);
    if (md['agentGen.ratio']) cfg.ratio = String(md['agentGen.ratio']);
    if (md['agentGen.resolution']) cfg.resolution = String(md['agentGen.resolution']);
    if (md['agentGen.duration'] !== undefined && md['agentGen.duration'] !== null && md['agentGen.duration'] !== '') {
      const d = Number(md['agentGen.duration']);
      cfg.duration = Number.isFinite(d) ? d : md['agentGen.duration'];
    }
    if (md['agentGen.quality']) cfg.quality = String(md['agentGen.quality']);
    existingConfig = cfg;
  }

  const existingPrompt = typeof existingNode?.prompt === 'string'
    ? existingNode.prompt
    : (typeof md?.['agentGen.prompt'] === 'string' ? md['agentGen.prompt'] : '');

  return {
    existingRefs: existingRefs || [],
    existingConfig: existingConfig || {},
    existingPrompt,
  };
}

/** Build a safe in-place node update payload that preserves existing media bindings, config, and prompt unless empty (or `replaceEmpty=true`). */
export function buildSafeNodeUpdate(existingNode, plannedNode, { syncPrompt = false, replaceEmpty = false } = {}) {
  const assetId = existingNode?.assetId || existingNode?.asset_id || existingNode?.id || plannedNode?.existingAssetId;
  if (!assetId) {
    return { action: 'skip_unmapped', reason: 'missing_existing_asset_id', client_id: plannedNode?.client_id };
  }
  const state = isNodeNonEmptyOrSubmitted(existingNode);
  if (state.nonEmpty) {
    return {
      action: 'skip_non_empty',
      assetId,
      client_id: plannedNode?.client_id,
      reason: state.reason,
    };
  }

  const { existingRefs, existingConfig, existingPrompt } = extractExistingNodeState(existingNode);

  const mergedReferences = mergeNodeReferences(existingRefs, plannedNode.references, { replace: replaceEmpty });
  const mergedConfig = mergeGenerationConfig(existingConfig, plannedNode.generation_config, { replace: replaceEmpty });

  const shouldSetPrompt = (!existingPrompt.trim() || syncPrompt || replaceEmpty) && typeof plannedNode.rawPrompt === 'string';
  const nextPrompt = shouldSetPrompt
    ? resolvePromptAgainstMergedReferences(plannedNode.rawPrompt, plannedNode.slotMappings, mergedReferences, plannedNode.title)
    : existingPrompt;

  const refsChanged = !shallowEqualRefs(existingRefs, mergedReferences);
  const configChanged = !shallowEqualConfig(existingConfig, mergedConfig);
  const promptChanged = shouldSetPrompt
    && canonicalizePromptForCompare(nextPrompt, mergedReferences) !== canonicalizePromptForCompare(existingPrompt, existingRefs);

  if (!refsChanged && !configChanged && !promptChanged) {
    return { action: 'noop', assetId, client_id: plannedNode.client_id, reason: 'already_up_to_date' };
  }

  const payload = {};
  if (promptChanged) payload.prompt = nextPrompt;
  if (configChanged) payload.generation_config = mergedConfig;
  if (refsChanged || promptChanged) payload.references = mergedReferences;

  const cliArgs = ['workspace', 'canvas', 'node', 'update', assetId];
  if (payload.prompt !== undefined) cliArgs.push('--prompt', payload.prompt);
  if (configChanged) {
    if ((replaceEmpty || !existingConfig.mcp_method_name) && mergedConfig.model_version) {
      cliArgs.push('--model', mergedConfig.model_version);
    }
    if ((replaceEmpty || !existingConfig.ratio) && mergedConfig.ratio) cliArgs.push('--ratio', String(mergedConfig.ratio));
    if ((replaceEmpty || !existingConfig.resolution) && mergedConfig.resolution) cliArgs.push('--resolution', String(mergedConfig.resolution));
    if ((replaceEmpty || existingConfig.duration === undefined || existingConfig.duration === null || existingConfig.duration === '')
      && mergedConfig.duration !== undefined) {
      cliArgs.push('--duration', String(mergedConfig.duration));
    }
    if ((replaceEmpty || !existingConfig.quality) && mergedConfig.quality) cliArgs.push('--quality', String(mergedConfig.quality));
  }
  if (payload.references) {
    if (payload.references.length > 0) {
      cliArgs.push('--reference', ...payload.references.map(r => (r.kind === 'media' ? r.uri : r.asset_id)));
    } else if (existingRefs.length > 0) {
      cliArgs.push('--clear-references');
    }
  }
  cliArgs.push('--json');

  return {
    action: 'update',
    assetId,
    client_id: plannedNode.client_id,
    payload,
    cliArgs,
    preservedExistingReferencesCount: existingRefs.length,
    totalMergedReferencesCount: mergedReferences.length,
  };
}

function loadCache(cachePath) {
  if (cachePath && fs.existsSync(cachePath)) {
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }
  return {};
}

function loadDraftsResult(resultPath) {
  if (resultPath && fs.existsSync(resultPath)) {
    return JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  }
  return null;
}

function buildExistingAssetLookup(remoteAssets, existingResult) {
  const byAssetId = new Map();
  const byClientId = new Map();
  const byToonflowNodeId = new Map();
  const byTitle = new Map();

  const assetsList = Array.isArray(remoteAssets)
    ? remoteAssets
    : Array.isArray(remoteAssets?.assets)
      ? remoteAssets.assets
      : Array.isArray(remoteAssets?.data?.assets)
        ? remoteAssets.data.assets
        : [];

  for (const asset of assetsList) {
    const id = asset.assetId || asset.asset_id || asset.id;
    if (id) byAssetId.set(id, asset);
    const cid = asset.client_id || asset.metadata?.['openApi.compositionClientId'];
    if (cid) byClientId.set(cid, asset);
    const ttl = asset.title || asset.metadata?.title;
    if (ttl) byTitle.set(ttl, asset);
  }

  for (const entry of existingResult?.mapping || []) {
    if (!entry.oiioiiAssetId) continue;
    const matched = byAssetId.get(entry.oiioiiAssetId) || { assetId: entry.oiioiiAssetId, title: entry.title };
    if (entry.toonflowNodeId) byToonflowNodeId.set(entry.toonflowNodeId, matched);
    if (entry.client_id) byClientId.set(entry.client_id, matched);
  }

  return { byAssetId, byClientId, byToonflowNodeId, byTitle };
}

function matchExistingAsset(plannedNode, lookup) {
  if (plannedNode.toonflowNodeId && lookup.byToonflowNodeId.has(plannedNode.toonflowNodeId)) {
    return lookup.byToonflowNodeId.get(plannedNode.toonflowNodeId);
  }
  const byCid = lookup.byClientId.get(plannedNode.client_id);
  if (byCid && (!byCid.toonflowNodeId || !plannedNode.toonflowNodeId || byCid.toonflowNodeId === plannedNode.toonflowNodeId)) {
    return byCid;
  }
  const byTitle = lookup.byTitle.get(plannedNode.title);
  if (byTitle) {
    const titleCidPrefix = String(byTitle.client_id || byTitle.metadata?.['openApi.compositionClientId'] || '').split('_n')[0].toLowerCase();
    const plannedEpLower = String(plannedNode.ep || '').toLowerCase();
    const sameEpOrUnknown = !titleCidPrefix || !plannedEpLower || titleCidPrefix === plannedEpLower;
    if (sameEpOrUnknown && (!byTitle.toonflowNodeId || !plannedNode.toonflowNodeId || byTitle.toonflowNodeId === plannedNode.toonflowNodeId)) {
      return byTitle;
    }
  }
  return null;
}

/** Scan Toonflow canvases and collect ordered media slots, prompt mappings, and unique media files. */
export function collectCompositionPlan({
  toonsDir,
  files = undefined,
  episode = undefined,
  cache = {},
  dryRun = false,
  maxDurationSeconds = null,
  existingResult = null,
} = {}) {
  if (!toonsDir) throw new Error('collectCompositionPlan requires toonsDir');
  const oiioiiDefaults = loadProjectOiioiiDefaults(toonsDir);
  const resolvedFiles = resolveEpisodeFiles({ files, episode, defaults: oiioiiDefaults });
  const uniqueMedia = new Map();
  const episodes = [];

  const existingCidByNodeId = new Map();
  const existingCidByEpTitle = new Map();
  const maxExistingIdxByEp = new Map();
  for (const m of (existingResult?.mapping || [])) {
    if (m?.toonflowNodeId && m?.client_id) existingCidByNodeId.set(m.toonflowNodeId, m.client_id);
    const mEpKey = String(m?.ep || String(m?.client_id || '').split('_n')[0] || '').toLowerCase();
    if (m?.title && m?.client_id && mEpKey) existingCidByEpTitle.set(`${mEpKey}::${m.title}`, m.client_id);
    const cidMatch = String(m?.client_id || '').match(/^([a-z0-9]+)_n(\d+)$/iu);
    if (cidMatch) {
      const epKey = cidMatch[1].toLowerCase();
      const nIdx = Number(cidMatch[2]);
      if (nIdx > (maxExistingIdxByEp.get(epKey) || 0)) maxExistingIdxByEp.set(epKey, nIdx);
    }
  }

  for (const epInfo of resolvedFiles) {
    const canvasPath = path.join(toonsDir, epInfo.file);
    if (!fs.existsSync(canvasPath)) continue;
    const canvas = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    const nodeById = new Map((canvas.nodes || []).map(n => [n.id, n]));
    const vgs = (canvas.nodes || []).filter(n => {
      if (n.type !== 'remote-videoGenerationNode') return false;
      const dur = Number(n.data?.duration);
      const targetChannel = n.data?.targetChannel;
      const allowShort = Boolean(n.data?.allowShortSeedance || n.data?.allowShortInToonflow);
      const life = inspectToonflowNodeLifecycle(n);
      if (life.inFlight || life.hasGenerated) return false;
      if (maxDurationSeconds !== null && maxDurationSeconds !== undefined) {
        if (targetChannel && targetChannel !== 'oiioii') return false;
        if (allowShort) return false;
        return dur > 0 && dur <= Number(maxDurationSeconds);
      }
      return routeVideoShotPlatform({
        duration: dur,
        targetChannel,
        allowShortInToonflow: allowShort,
        enableOiioii: true,
        shortThresholdSec: SHORT_SHOT_THRESHOLD_SEC,
      }) === 'oiioii';
    });
    const epNodes = [];
    const epLower = String(epInfo.ep || '').toLowerCase();
    let nextAllocIdx = (maxExistingIdxByEp.get(epLower) || 0);
    const usedCids = new Set();
    vgs.forEach((n, idx) => {
      const rawTitle = String(n.data?.label || '').slice(0, 95);
      let cid = existingCidByNodeId.get(n.id) || (rawTitle ? existingCidByEpTitle.get(`${epLower}::${rawTitle}`) : null) || null;
      if (!cid || usedCids.has(cid)) {
        if (maxExistingIdxByEp.has(epLower)) {
          nextAllocIdx += 1;
          cid = `${epInfo.ep}_n${nextAllocIdx}`;
        } else {
          cid = `${epInfo.ep}_n${idx + 1}`;
        }
      }
      usedCids.add(cid);
      const safeTitle = String(n.data?.label || cid).slice(0, 95);
      const orderedEdges = orderIncomingEdges(n, canvas.edges || []);
      const resolvedSlots = orderedEdges.map(edge => {
        const src = nodeById.get(edge.source);
        const slot = resolveSourceOutput(src, edge, safeTitle);
        if (slot.mediaType !== 'text') {
          const abs = path.resolve(toonsDir, slot.rel);
          const stat = fs.statSync(abs);
          if (!stat.isFile() || stat.size <= 0) {
            throw new Error(`Referenced ${slot.mediaType} file is missing or empty: ${abs}`);
          }
          if (!uniqueMedia.has(slot.rel)) {
            uniqueMedia.set(slot.rel, {
              rel: slot.rel,
              abs,
              mediaType: slot.mediaType,
              bytes: stat.size,
              mb: (stat.size / (1024 * 1024)).toFixed(2),
            });
          } else if (uniqueMedia.get(slot.rel).mediaType !== slot.mediaType) {
            throw new Error(`Conflicting mediaType for ${slot.rel}`);
          }
        }
        return slot;
      });
      const slotMappings = buildSlotMappings(resolvedSlots);
      const rawPrompt = String(n.data?.prompt || '');
      const oiioiiPrompt = convertPromptTags(rawPrompt, slotMappings, safeTitle);
      const rawResolution = String(n.data?.resolution || '1080p').trim();
      if (/^480p$/i.test(rawResolution)) {
        throw new Error(`Forbidden 480p resolution on ${epInfo.file} node ${n.id} (${safeTitle}): 480p draft previews are banned.`);
      }
      const defaultIsMagi2 = /^1080p$/iu.test(rawResolution);
      epNodes.push({
        client_id: cid,
        ep: epInfo.ep.toUpperCase(),
        toonflowCanvas: epInfo.file,
        toonflowNodeId: n.id,
        title: safeTitle,
        duration: Number(n.data?.duration),
        ratio: String(n.data?.ratio || '16:9'),
        resolution: rawResolution,
        mcpMethodName: String(n.data?.mcpMethodName || (defaultIsMagi2 ? 'generate_video_magi2' : 'generate_video_seedance25')),
        modelVersion: String(n.data?.modelVersion || (defaultIsMagi2 ? 'magi-2' : 'seedance2.5')),
        rawPrompt,
        oiioiiPrompt,
        slotMappings,
      });
    });
    episodes.push({ ...epInfo, nodes: epNodes });
  }

  const mediaList = [...uniqueMedia.values()];
  const pendingUploads = mediaList.filter(item => !cacheHasValidUri(cache, item.rel, item.mediaType));

  const resolvedUris = new Map();
  for (const item of mediaList) {
    if (cacheHasValidUri(cache, item.rel, item.mediaType)) {
      resolvedUris.set(item.rel, { uri: cache[item.rel], cached: true });
    } else if (dryRun) {
      resolvedUris.set(item.rel, { uri: dryRunPlaceholderUri(item.rel, item.mediaType), cached: false });
    }
  }

  const nodes = [];
  const groups = [];
  const mapping = [];
  for (const ep of episodes) {
    const members = [];
    for (const node of ep.nodes) {
      const slotMappingsWithUri = node.slotMappings.map(slot => {
        if (slot.mediaType === 'text') return slot;
        const entry = resolvedUris.get(slot.rel);
        return {
          ...slot,
          uri: entry?.uri ?? null,
          cached: entry?.cached ?? false,
        };
      });
      const references = slotMappingsWithUri
        .filter(slot => slot.mediaType !== 'text')
        .map(slot => {
          if (!slot.uri) throw new Error(`Missing uploaded URI for ${slot.mediaType} ${slot.rel}`);
          return { kind: 'media', media_type: slot.mediaType, uri: slot.uri };
        });

      nodes.push({
        client_id: node.client_id,
        type: 'video',
        title: node.title,
        prompt: node.oiioiiPrompt,
        rawPrompt: node.rawPrompt,
        slotMappings: slotMappingsWithUri,
        toonflowNodeId: node.toonflowNodeId,
        generation_config: {
          mcp_method_name: node.mcpMethodName || 'generate_video_seedance25',
          model_version: node.modelVersion || 'seedance2.5',
          ratio: node.ratio,
          duration: node.duration,
          resolution: node.resolution,
        },
        references,
      });
      members.push({ client_node_id: node.client_id });
      mapping.push({
        seg: extractSegFromLabel(node.title) || node.client_id,
        client_id: node.client_id,
        ep: node.ep,
        status: 'empty',
        toonflowCanvas: node.toonflowCanvas,
        toonflowNodeId: node.toonflowNodeId,
        title: node.title,
        duration: node.duration,
        resolution: node.resolution,
        model: node.modelVersion,
        refCount: references.length,
        imageRefCount: references.filter(r => r.media_type === 'image').length,
        audioRefCount: references.filter(r => r.media_type === 'audio').length,
        videoRefCount: references.filter(r => r.media_type === 'video').length,
        refUris: references.map(r => r.uri),
        refLocalPaths: slotMappingsWithUri.filter(s => s.mediaType !== 'text').map(s => s.rel),
        slotTags: slotMappingsWithUri.map(s => ({
          ref: `{{ref ${s.slotNumber}}}`,
          tag: s.oiioiiTag,
          mediaType: s.mediaType,
          rel: s.rel,
        })),
      });
    }
    if (members.length > 0) {
      groups.push({ client_id: `grp_${ep.ep}`, title: ep.title, members });
    }
  }

  return { mediaList, pendingUploads, nodes, groups, mapping };
}

/**
 * Remove OiiOii-routed `remote-videoGenerationNode` duplicates from Toonflow canvases ONLY when
 * explicit MCP `memoryCanvases` write-guard passes AND never touching in-flight (`running`/`queued`/`processing`/`pending`)
 * or already-generated nodes.
 */
export function stripMigratedVgNodes({ toonsDir, mapping = [], memoryCanvases = null, verifyOnly = false } = {}) {
  const byCanvas = new Map();
  for (const entry of mapping) {
    if (!entry?.toonflowCanvas) continue;
    if (!byCanvas.has(entry.toonflowCanvas)) byCanvas.set(entry.toonflowCanvas, []);
    byCanvas.get(entry.toonflowCanvas).push(entry);
  }
  let strippedCount = 0;
  let skippedInFlightCount = 0;
  const canvasesTouched = [];
  for (const [relCanvas, entries] of byCanvas) {
    const absCanvas = path.join(toonsDir, relCanvas);
    if (!fs.existsSync(absCanvas)) continue;
    const cv = JSON.parse(fs.readFileSync(absCanvas, 'utf8'));
    const targetIds = new Set(entries.map(e => e.toonflowNodeId).filter(Boolean));
    const targetSegs = new Set(entries.map(e => extractSegFromLabel(e.seg || e.title || '')).filter(Boolean));
    const removedIds = new Set();
    const nextNodes = [];
    const slotAdditions = [];
    const existingLabels = new Set((cv.nodes || []).map(n => String(n.data?.label || '')));

    for (const n of cv.nodes || []) {
      const seg = extractSegFromLabel(n.data?.label || '');
      const life = inspectToonflowNodeLifecycle(n);
      if (n.type === 'remote-videoGenerationNode' && (targetIds.has(n.id) || targetSegs.has(seg))) {
        if (life.inFlight) {
          skippedInFlightCount++;
          nextNodes.push(n);
          continue;
        }
        if (!life.hasGenerated) {
          removedIds.add(n.id);
          strippedCount++;
          const matched = entries.find(e => e.toonflowNodeId === n.id) || entries.find(e => extractSegFromLabel(e.seg || e.title || '') === seg);
          const slotPrefix = `回片槽位｜${seg}`;
          if (![...existingLabels].some(l => l.startsWith(slotPrefix))) {
            const aidTag = matched?.oiioiiAssetId ? `（OiiOii ${matched.oiioiiAssetId.slice(0, 8)}）` : '';
            const slotLabel = `${slotPrefix}${slotPrefix.includes(aidTag) ? '' : aidTag}`;
            existingLabels.add(slotLabel);
            slotAdditions.push({
              id: `slot-${n.id.slice(0, 8)}`,
              type: 'remote-textNode',
              initialized: false,
              position: n.position || { x: 1120, y: 0 },
              data: {
                label: slotLabel,
                handles: [
                  { id: 'in', type: 'target', dataType: ['VIDEO', 'IMAGE', 'STRING', 'FILE'], label: '视频、图片、文本、文件输入' },
                  { id: 'text', type: 'source', dataType: 'STRING', label: '文本输出' },
                ],
                outputs: {},
                model: '["Toonflow","deepseek-v4.1-flash"]',
              },
            });
          }
          continue;
        }
      }
      nextNodes.push(n);
    }

    if (removedIds.size > 0) {
      const memSnapshot = memoryCanvases && typeof memoryCanvases === 'object'
        ? (memoryCanvases[relCanvas] ?? (Array.isArray(memoryCanvases.nodes) ? memoryCanvases : null))
        : null;
      if (!memSnapshot) {
        throw new Error(
          `Toonflow 写前校验阻断 (${relCanvas})：回写画布前必须提供 MCP 内存画布快照并通过 Toonflow写前校验！`,
        );
      }
      const guard = checkToonflowWriteGuard({ diskPath: absCanvas, memoryCanvas: memSnapshot });
      if (!guard.允许写入) {
        throw new Error(`Toonflow 写前校验阻断 (${relCanvas})：${guard.结论}`);
      }
      if (!verifyOnly) {
        cv.nodes = [...nextNodes, ...slotAdditions];
        cv.edges = (cv.edges || []).filter(e => !removedIds.has(e.target) && !removedIds.has(e.source));
        fs.writeFileSync(absCanvas, JSON.stringify(cv, null, 2) + '\n', 'utf8');
      }
      canvasesTouched.push(relCanvas);
    }
  }
  return { strippedCount, skippedInFlightCount, canvasesTouched };
}

/** Run the full dry-run, guarded create, or safe in-place update pipeline. */
export function runBuildPipeline({
  toonsDir,
  files = undefined,
  episode = undefined,
  cachePath,
  resultPath,
  compositionPath,
  existingAssetsFile = null,
  workspaceId: explicitWorkspaceId = null,
  targetWsName = undefined,
  search = undefined,
  idempotencyKey = undefined,
  maxDurationSeconds = null,
  stripToonflowVg = false,
  memoryCanvases = null,
  dryRun = false,
  updateExisting = false,
  syncPrompt = false,
  replaceEmpty = false,
  oiioii = runOiioii,
} = {}) {
  if (!toonsDir) throw new Error('runBuildPipeline requires toonsDir');
  const oiioiiDefaults = loadProjectOiioiiDefaults(toonsDir);
  const resolvedFiles = resolveEpisodeFiles({ files, episode, defaults: oiioiiDefaults });
  const resolvedTargetWsName = String(targetWsName ?? (DEFAULT_TARGET_WS_NAME || oiioiiDefaults.targetWsName || '')).trim();
  const resolvedSearch = String(search ?? (process.env.OIIOII_SEARCH || oiioiiDefaults.search || '')).trim();
  const resolvedIdempotencyKey = String(idempotencyKey ?? (process.env.OIIOII_IDEMPOTENCY_KEY || oiioiiDefaults.idempotencyKey || '')).trim();

  const resolvedEntryDir = path.join(toonsDir, 'OiiOii短段手点入口');
  const actualCachePath = cachePath || path.join(resolvedEntryDir, 'oiioii_upload_cache.json');
  const actualResultPath = resultPath || path.join(resolvedEntryDir, 'oiioii_drafts_result.json');
  const actualCompositionPath = compositionPath || path.join(resolvedEntryDir, 'oiioii_composition.json');

  const cache = loadCache(actualCachePath);
  const existingResult = loadDraftsResult(actualResultPath);

  if (dryRun) {
    const plan = collectCompositionPlan({ toonsDir, files: resolvedFiles, cache, dryRun: true, maxDurationSeconds, existingResult });
    const existingAssets = existingAssetsFile
      ? JSON.parse(fs.readFileSync(existingAssetsFile, 'utf8'))
      : null;
    const assetLookup = buildExistingAssetLookup(existingAssets, existingResult);
    const updatePreview = updateExisting
      ? plan.nodes.map(node => buildSafeNodeUpdate(matchExistingAsset(node, assetLookup), node, { syncPrompt, replaceEmpty }))
      : null;

    return {
      dryRun: true,
      mode: updateExisting ? 'update-existing' : 'create-check',
      pointsSpent: 0,
      existingWorkspaceId: explicitWorkspaceId || existingResult?.workspaceId || null,
      existingNodesRecorded: existingResult?.mapping?.length || 0,
      mediaSummary: {
        totalUnique: plan.mediaList.length,
        imagesTotal: plan.mediaList.filter(m => m.mediaType === 'image').length,
        imagesCached: plan.mediaList.filter(m => m.mediaType === 'image' && cacheHasValidUri(cache, m.rel, 'image')).length,
        audiosTotal: plan.mediaList.filter(m => m.mediaType === 'audio').length,
        audiosCached: plan.mediaList.filter(m => m.mediaType === 'audio' && cacheHasValidUri(cache, m.rel, 'audio')).length,
        videosTotal: plan.mediaList.filter(m => m.mediaType === 'video').length,
        pendingZeroCostUploads: plan.pendingUploads.map(m => ({ mediaType: m.mediaType, rel: m.rel, mb: m.mb })),
      },
      nodesCount: plan.nodes.length,
      groupsCount: plan.groups.length,
      mapping: plan.mapping,
      ...(updatePreview ? { updatePreview } : {}),
    };
  }

  let workspaceId = explicitWorkspaceId || existingResult?.workspaceId || null;
  const shouldStripToonflowVg = Boolean(stripToonflowVg);
  if (shouldStripToonflowVg) {
    // 前置写前哈希校验：若缺少内存画布或哈希不一致，在任何远端调用之前立即阻断，防止远端已建而本地未落账
    const earlyPlan = collectCompositionPlan({ toonsDir, files: resolvedFiles, cache, dryRun: true, maxDurationSeconds, existingResult });
    stripMigratedVgNodes({ toonsDir, mapping: earlyPlan.mapping, memoryCanvases, verifyOnly: true });
  }

  if (!workspaceId) {
    if (!resolvedSearch) {
      throw new Error(
        '缺少 OiiOii 工作区搜索关键词（--search）：请显式传入 --search <关键词>（或提供 --workspace-id），或在项目 配置/同步规则.json 的 oiioiiDefaults.search 中配置。',
      );
    }
    if (!resolvedTargetWsName) {
      throw new Error(
        '缺少目标 OiiOii 工作区名称（--target-ws-name）：请显式传入 --target-ws-name <名称>（或提供 --workspace-id），或在项目 配置/同步规则.json 的 oiioiiDefaults.targetWsName 中配置。',
      );
    }
  }
  if (!updateExisting && !resolvedIdempotencyKey) {
    throw new Error(
      '缺少幂等键（--idempotency-key）：创建 OiiOii 画布须显式传入 --idempotency-key <key>，或在项目 配置/同步规则.json 的 oiioiiDefaults.idempotencyKey 中配置。',
    );
  }

  const ptsBefore = oiioii(['points', 'balance', '--json']);

  if (!workspaceId) {
    const wsList = oiioii(['workspaces', 'list', '--limit', '20', '--search', resolvedSearch, '--json']);
    const ws = (wsList.data?.workspaces || []).find(w => w.name === resolvedTargetWsName);
    if (ws) workspaceId = ws.workspace_id;
  }

  let remoteAssets = [];
  if (workspaceId) {
    const assetsRes = oiioii(['workspace', 'assets', 'list', workspaceId, '--json']);
    remoteAssets = assetsRes.data?.assets || [];
  }

  const hasExistingWorkspace = Boolean(workspaceId) && (remoteAssets.length > 0 || (existingResult?.nodesCreatedCount || 0) > 0);
  if (!updateExisting && hasExistingWorkspace) {
    throw new Error(
      `Overwrite guard: workspace ${workspaceId} already exists (${remoteAssets.length || existingResult?.nodesCreatedCount} asset(s)). `
      + 'Refusing to recreate or overwrite existing workspace. Use --dry-run to inspect or --update-existing to safely update empty nodes in place.',
    );
  }
  if (updateExisting && !workspaceId) {
    throw new Error('Cannot run --update-existing: no existing workspace ID found via --workspace-id, drafts result, or remote search.');
  }

  const preScan = collectCompositionPlan({ toonsDir, files: resolvedFiles, cache, dryRun: true, maxDurationSeconds, existingResult });
  if (preScan.nodes.length === 0 && hasExistingWorkspace) {
    const durDesc = maxDurationSeconds !== null && maxDurationSeconds !== undefined ? `<=${maxDurationSeconds}s` : `<${SHORT_SHOT_THRESHOLD_SEC}s`;
    throw new Error(
      `Deduplication lock: 0 local ${durDesc} VG nodes found while OiiOii workspace ${workspaceId} already exists. `
      + 'Refusing to rebuild or overwrite OiiOii drafts from empty Toonflow scan.',
    );
  }

  for (const item of preScan.pendingUploads) {
    const expectedPrefix = MEDIA_PREFIX[item.mediaType];
    const res = oiioii(['upload', 'resource', item.abs, '--json']);
    if (!res.ok || !res.data?.file_uri || !String(res.data.file_uri).startsWith(expectedPrefix)) {
      throw new Error(`Upload failed or unexpected URI scheme for ${item.mediaType} ${item.rel}: ${JSON.stringify(res)}`);
    }
    cache[item.rel] = res.data.file_uri;
    fs.mkdirSync(path.dirname(actualCachePath), { recursive: true });
    fs.writeFileSync(actualCachePath, JSON.stringify(cache, null, 2) + '\n', 'utf8');
    sleepMs(350);
  }

  const plan = collectCompositionPlan({ toonsDir, files: resolvedFiles, cache, dryRun: false, maxDurationSeconds, existingResult });

  if (updateExisting) {
    const assetLookup = buildExistingAssetLookup(remoteAssets, existingResult);
    const updateResults = [];
    const safeStripMapping = [];
    for (let i = 0; i < plan.nodes.length; i++) {
      const node = plan.nodes[i];
      const existing = matchExistingAsset(node, assetLookup);
      const decision = buildSafeNodeUpdate(existing, node, { syncPrompt, replaceEmpty });
      if (decision.action === 'update') {
        const res = oiioii([...decision.cliArgs, '--workspace-id', workspaceId]);
        if (!res.ok) {
          throw new Error(`Node update failed for ${decision.assetId} (${node.client_id}): ${JSON.stringify(res)}`);
        }
      }
      if (plan.mapping[i]) {
        plan.mapping[i].oiioiiAssetId = existing?.assetId || existing?.asset_id || decision.assetId || null;
        if (decision.action !== 'skip_unmapped' && plan.mapping[i].oiioiiAssetId) {
          safeStripMapping.push(plan.mapping[i]);
        }
      }
      updateResults.push(decision);
    }
    const stripReport = shouldStripToonflowVg
      ? stripMigratedVgNodes({ toonsDir, mapping: safeStripMapping, memoryCanvases })
      : { strippedCount: 0, skippedInFlightCount: 0, canvasesTouched: [] };
    const ptsAfter = oiioii(['points', 'balance', '--json']);

    // Persist updated local composition & drafts_result manifests when nodes were updated in place
    const appliedDecisions = updateResults.filter(d => d.action === 'update');
    if (appliedDecisions.length > 0) {
      const decisionByClient = new Map(appliedDecisions.map(d => [d.client_id, d]));
      if (fs.existsSync(actualCompositionPath)) {
        const curComp = JSON.parse(fs.readFileSync(actualCompositionPath, 'utf8'));
        const compNodeByClient = new Map((curComp.nodes || []).map(n => [n.client_id, n]));
        for (const pNode of plan.nodes) {
          const dec = decisionByClient.get(pNode.client_id);
          if (!dec) continue;
          const existingCompNode = compNodeByClient.get(pNode.client_id);
          if (existingCompNode) {
            if (dec.payload?.prompt !== undefined) existingCompNode.prompt = dec.payload.prompt;
            if (dec.payload?.generation_config) existingCompNode.generation_config = dec.payload.generation_config;
            if (dec.payload?.references) existingCompNode.references = dec.payload.references;
          }
        }
        fs.writeFileSync(actualCompositionPath, JSON.stringify(curComp, null, 2) + '\n', 'utf8');
      }
      if (existingResult && fs.existsSync(actualResultPath)) {
        const uriToRel = new Map();
        for (const [relKey, uriVal] of Object.entries(cache || {})) {
          if (typeof uriVal === 'string' && uriVal) uriToRel.set(uriVal, relKey);
        }
        const draftByClient = new Map((existingResult.mapping || []).map(m => [m.client_id, m]));
        for (let i = 0; i < plan.nodes.length; i++) {
          const pNode = plan.nodes[i];
          const pMapping = plan.mapping[i];
          for (const sm of pNode.slotMappings || []) {
            if (sm?.uri && sm?.rel) uriToRel.set(sm.uri, sm.rel);
          }
          const dec = decisionByClient.get(pNode.client_id);
          const dEntry = draftByClient.get(pNode.client_id);
          if (!dec || !dEntry) continue;
          if (dec.payload?.generation_config?.duration !== undefined) {
            dEntry.duration = dec.payload.generation_config.duration;
          }
          if (dec.payload?.generation_config?.resolution !== undefined) {
            dEntry.resolution = dec.payload.generation_config.resolution;
          }
          if (dec.payload?.references) {
            const refs = dec.payload.references;
            dEntry.refUris = refs.map(r => r.uri);
            dEntry.refCount = dEntry.refUris.length;
            dEntry.imageRefCount = refs.filter(r => r.media_type === 'image' || String(r.uri || '').startsWith('hogi://image/')).length;
            dEntry.audioRefCount = refs.filter(r => r.media_type === 'audio' || String(r.uri || '').startsWith('hogi://audio/')).length;
            dEntry.videoRefCount = refs.filter(r => r.media_type === 'video' || String(r.uri || '').startsWith('hogi://video/')).length;
            if (Array.isArray(dEntry.refLocalPaths)) {
              const mappedRels = dEntry.refUris.map(u => uriToRel.get(u) || '').filter(Boolean);
              if (mappedRels.length === dEntry.refUris.length) dEntry.refLocalPaths = mappedRels;
            }
            if (pMapping?.slotTags) dEntry.slotTags = pMapping.slotTags;
          }
        }
        existingResult.pointsBefore = ptsBefore.data.points;
        existingResult.pointsAfter = ptsAfter.data.points;
        fs.writeFileSync(actualResultPath, JSON.stringify(existingResult, null, 2) + '\n', 'utf8');
      }
    }

    return {
      dryRun: false,
      mode: 'update-existing',
      workspaceId,
      pointsBefore: ptsBefore.data.points,
      pointsAfter: ptsAfter.data.points,
      pointsSpent: ptsBefore.data.points - ptsAfter.data.points,
      strippedFromToonflow: stripReport,
      updateResults,
    };
  }

  if (!workspaceId) {
    const created = oiioii(['workspace', 'create', '--name', resolvedTargetWsName, '--language', 'zh', '--json']);
    if (!created.ok) throw new Error(`Workspace create failed: ${JSON.stringify(created)}`);
    workspaceId = created.data.workspace_id;
  }

  const compositionNodes = plan.nodes.map(({ rawPrompt, slotMappings, toonflowNodeId, ...rest }) => rest);
  fs.mkdirSync(path.dirname(actualCompositionPath), { recursive: true });
  fs.writeFileSync(actualCompositionPath, JSON.stringify({ nodes: compositionNodes, groups: plan.groups }, null, 2) + '\n', 'utf8');

  const compRes = oiioii([
    'workspace', 'canvas', 'create', workspaceId,
    '--input', actualCompositionPath,
    '--idempotency-key', resolvedIdempotencyKey,
    '--json',
  ]);
  if (!compRes.ok) throw new Error(`Canvas create failed: ${JSON.stringify(compRes)}`);

  const openRes = oiioii(['workspace', 'open', workspaceId, '--no-browser', '--json']);
  const assetsRes = oiioii(['workspace', 'assets', 'list', workspaceId, '--json']);
  const ptsAfter = oiioii(['points', 'balance', '--json']);

  const assetByClient = new Map();
  for (const n of (compRes.data?.nodes || [])) {
    assetByClient.set(n.client_id, n.asset_id);
  }
  for (const m of plan.mapping) {
    m.oiioiiAssetId = assetByClient.get(m.client_id) || null;
    m.oiioiiAssetUri = m.oiioiiAssetId ? `hogi://asset/${m.oiioiiAssetId}` : null;
  }

  const stripReport = shouldStripToonflowVg
    ? stripMigratedVgNodes({ toonsDir, mapping: plan.mapping, memoryCanvases })
    : { strippedCount: 0, skippedInFlightCount: 0, canvasesTouched: [] };

  const finalResult = {
    workspaceId,
    workspaceName: resolvedTargetWsName || existingResult?.workspaceName || '',
    workspaceUrl: openRes.data?.url || `https://oiioii.ai/space/${workspaceId}`,
    pointsBefore: ptsBefore.data.points,
    pointsAfter: ptsAfter.data.points,
    pointsSpent: ptsBefore.data.points - ptsAfter.data.points,
    groupsCreated: compRes.data?.groups || [],
    nodesCreatedCount: compRes.data?.nodes?.length || 0,
    workspaceAssetsCount: assetsRes.data?.count || 0,
    strippedFromToonflow: stripReport,
    mapping: plan.mapping,
  };
  fs.mkdirSync(path.dirname(actualResultPath), { recursive: true });
  fs.writeFileSync(actualResultPath, JSON.stringify(finalResult, null, 2) + '\n', 'utf8');
  return finalResult;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      'dry-run': { type: 'boolean', default: false },
      'update-existing': { type: 'boolean', default: false },
      'sync-prompt': { type: 'boolean', default: false },
      'replace-empty': { type: 'boolean', default: false },
      'workspace-id': { type: 'string' },
      'target-ws-name': { type: 'string' },
      search: { type: 'string' },
      episode: { type: 'string', multiple: true },
      'idempotency-key': { type: 'string' },
      'max-duration': { type: 'string' },
      'strip-toonflow-vg': { type: 'boolean', default: false },
      'keep-toonflow-vg': { type: 'boolean', default: false },
      'memory-canvases': { type: 'string' },
      'toons-dir': { type: 'string' },
      cache: { type: 'string' },
      result: { type: 'string' },
      composition: { type: 'string' },
      'existing-assets-file': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values['toons-dir']) {
    if (!values.help && !values['toons-dir']) {
      console.error('缺少必需参数 --toons-dir <工作区目录>。');
    }
    console.log(
      'Usage: node 工作室/源码/build_oiioii_workspace.mjs --toons-dir <dir> [--episode <ep:file>] [--search <keyword>] [--target-ws-name <name>] [--idempotency-key <key>] [--dry-run] [--update-existing] [--sync-prompt] [--strip-toonflow-vg --memory-canvases <file>] [--keep-toonflow-vg] [--max-duration <sec>] [--workspace-id <id>] [--cache <file>] [--result <file>] [--composition <file>] [--existing-assets-file <file>]',
    );
    process.exit(values.help ? 0 : 1);
  }
  try {
    const out = runBuildPipeline({
      dryRun: values['dry-run'],
      updateExisting: values['update-existing'],
      syncPrompt: values['sync-prompt'],
      replaceEmpty: values['replace-empty'],
      stripToonflowVg: Boolean(values['strip-toonflow-vg']) && !values['keep-toonflow-vg'],
      memoryCanvases: values['memory-canvases']
        ? JSON.parse(fs.readFileSync(path.resolve(values['memory-canvases']), 'utf8'))
        : null,
      maxDurationSeconds: values['max-duration'] ? Number(values['max-duration']) : null,
      workspaceId: values['workspace-id'] || null,
      targetWsName: values['target-ws-name'],
      search: values.search,
      episode: values.episode,
      idempotencyKey: values['idempotency-key'],
      toonsDir: path.resolve(values['toons-dir']),
      cachePath: values.cache,
      resultPath: values.result,
      compositionPath: values.composition,
      existingAssetsFile: values['existing-assets-file'] || null,
    });
    console.log(JSON.stringify(out, null, 2));
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}
