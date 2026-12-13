import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHA, 文件摘要 } from './存储.mjs';

const TRANSIENT_DATA_KEYS = new Set(['selected', 'dragging', 'resizing', 'measured']);
export const MCP_GET_NODES_TEXT_LIMIT = 4000;
const MCP_GET_NODES_VALUE_LIMIT = 100;

/** 同一文件的别名、符号链接和硬链接都不能充当独立的内存快照。 */
export function assertIndependentSnapshot(diskPath, memoryPath) {
  if (!diskPath || !memoryPath || !fs.existsSync(diskPath) || !fs.existsSync(memoryPath)) return;
  const disk = fs.statSync(diskPath, { bigint: true });
  const memory = fs.statSync(memoryPath, { bigint: true });
  if (fs.realpathSync.native(diskPath) === fs.realpathSync.native(memoryPath)
    || (disk.ino !== 0n && disk.dev === memory.dev && disk.ino === memory.ino)) {
    throw new Error('内存画布必须是独立的 MCP 读回快照，不能使用磁盘画布自身或其链接。');
  }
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

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortDeep(value[key]);
    }
    return out;
  }
  return value;
}

function normalizeNode(node) {
  const rawNode = { ...(node || {}) };
  for (const k of TRANSIENT_DATA_KEYS) delete rawNode[k];
  const rawData = { ...(rawNode.data || {}) };
  for (const k of TRANSIENT_DATA_KEYS) delete rawData[k];
  if (rawNode.ports !== undefined && rawData.handles === undefined) {
    rawData.handles = rawNode.ports;
  }
  const hasNonEmptyDataOutputs = rawData.outputs && typeof rawData.outputs === 'object' && Object.keys(rawData.outputs).length > 0;
  if (rawNode.outputs !== undefined && !hasNonEmptyDataOutputs) {
    const topOutputs = rawNode.outputs;
    if (rawData.outputs === undefined || (topOutputs && typeof topOutputs === 'object' && Object.keys(topOutputs).length > 0)) {
      rawData.outputs = topOutputs;
    }
  }
  // 业务语义哈希剥离纯 UI 拖拽坐标 position，避免桌面端随手挪动节点查看连线就锁死写入
  return sortDeep({
    id: rawNode.id ?? '',
    type: rawNode.type ?? null,
    data: rawData,
  });
}

function normalizeEdge(edge) {
  return sortDeep({
    id: edge?.id ?? '',
    source: edge?.source ?? '',
    target: edge?.target ?? '',
    sourceHandle: edge?.sourceHandle ?? null,
    targetHandle: edge?.targetHandle ?? null,
  });
}

/** Compute deterministic SHA-256 hash over full persistent Toonflow nodes & edges (never truncates content). */
export function canonicalCanvasHash(canvas) {
  const nodes = (canvas?.nodes || []).map(n => normalizeNode(n)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const edges = (canvas?.edges || []).map(normalizeEdge);
  // 未由 referenceOrder.in 排定的引用按原边序补齐，须先记录实际槽位再按 ID 归一。
  const incoming = new Map();
  for (const edge of edges) {
    if (edge.targetHandle && edge.targetHandle !== 'in') continue;
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    incoming.get(edge.target).push(edge);
  }
  for (const node of nodes) {
    const refs = incoming.get(node.id);
    if (!refs || refs.length < 2) continue;
    let ordered;
    try {
      ordered = orderIncomingEdges(node, refs);
    } catch {
      // 旧画布可能有失效的显式引用，由分镜核验报错；写前比对仍保留原边序。
      ordered = refs;
    }
    ordered.forEach((edge, index) => { edge.referenceSlot = index + 1; });
  }
  edges.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const seenNodes = new Set();
  const duplicateNodeIds = [];
  for (const n of nodes) {
    if (seenNodes.has(n.id)) duplicateNodeIds.push(n.id);
    seenNodes.add(n.id);
  }
  const seenEdges = new Set();
  const duplicateEdgeIds = [];
  for (const e of edges) {
    if (seenEdges.has(e.id)) duplicateEdgeIds.push(e.id);
    seenEdges.add(e.id);
  }
  const payload = JSON.stringify({ nodes, edges });
  return {
    sha256: SHA(payload),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    duplicateNodeIds: [...new Set(duplicateNodeIds)],
    duplicateEdgeIds: [...new Set(duplicateEdgeIds)],
    nodesById: new Map(nodes.map(n => [n.id, n])),
    edgesById: new Map(edges.map(e => [e.id, e])),
  };
}

function diffGraphs(diskGraph, memGraph) {
  const 仅在磁盘节点 = [];
  const 仅在内存节点 = [];
  const 内容变更节点 = [];
  for (const [id, dNode] of diskGraph.nodesById.entries()) {
    const mNode = memGraph.nodesById.get(id);
    if (!mNode) 仅在磁盘节点.push(id);
    else if (SHA(JSON.stringify(dNode)) !== SHA(JSON.stringify(mNode))) 内容变更节点.push(id);
  }
  for (const id of memGraph.nodesById.keys()) {
    if (!diskGraph.nodesById.has(id)) 仅在内存节点.push(id);
  }
  const 仅在磁盘连线 = [];
  const 仅在内存连线 = [];
  const 内容变更连线 = [];
  for (const [id, dEdge] of diskGraph.edgesById.entries()) {
    const mEdge = memGraph.edgesById.get(id);
    if (!mEdge) 仅在磁盘连线.push(id);
    else if (SHA(JSON.stringify(dEdge)) !== SHA(JSON.stringify(mEdge))) 内容变更连线.push(id);
  }
  for (const id of memGraph.edgesById.keys()) {
    if (!diskGraph.edgesById.has(id)) 仅在内存连线.push(id);
  }
  return {
    仅在磁盘节点,
    仅在内存节点,
    内容变更节点,
    仅在磁盘连线,
    仅在内存连线,
    内容变更连线,
  };
}

function hasTruncation(value) {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

function collectUnresolvedTruncations(memoryCanvas) {
  const hits = [];
  if (memoryCanvas?.hasMore) {
    hits.push('memoryCanvas.hasMore=true');
  }
  if (hasTruncation(memoryCanvas?.truncated)) hits.push('memoryCanvas.truncated');
  for (const edge of memoryCanvas?.edges || []) {
    if (hasTruncation(edge?.truncated)) hits.push(`edge:${edge.id || 'unknown'}:truncated`);
  }
  for (const node of memoryCanvas?.nodes || []) {
    if (!node?.truncated) continue;
    if (Array.isArray(node.truncated)) {
      for (const t of node.truncated) {
        const p = Array.isArray(t?.path) ? t.path.join('.') : String(t?.path || 'unknown');
        hits.push(`${node.id || 'unknown'}:${p}`);
      }
    } else if (typeof node.truncated === 'object') {
      const keys = Object.keys(node.truncated);
      if (keys.length > 0) hits.push(`${node.id || 'unknown'}:${keys.join(',')}`);
    } else {
      hits.push(`${node.id || 'unknown'}:truncated`);
    }
  }
  return hits;
}

function captureDiskBaseline(diskPath) {
  return diskPath && fs.lstatSync(diskPath, { throwIfNoEntry: false })?.isFile()
    ? 文件摘要(diskPath).sha256 : null;
}

function diskBaselineError(diskPath, diskFileSha256, expectedDiskSha256) {
  if (!diskFileSha256) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '找不到磁盘画布文件',
      提示: `写前拦截：磁盘画布不存在（${diskPath || '未提供'}），请先核对路径后再写入。`,
    };
  }
  if (expectedDiskSha256 != null && diskFileSha256 !== expectedDiskSha256) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '磁盘文件已被外部修改',
      提示: '写前拦截：磁盘 JSON 文件哈希与先前会话基线不一致，请先确认最新磁盘内容后再执行写入。',
      expectedDiskSha256,
      diskFileSha256,
    };
  }
  return null;
}

/** 解析和摘要必须来自同一份原始字节，解析后再确认磁盘没有变动。 */
export function checkToonflowWriteGuard({ diskPath, memoryCanvas, expectedDiskSha256 = null } = {}) {
  if (!diskPath || !fs.lstatSync(diskPath, { throwIfNoEntry: false })?.isFile()) {
    return diskBaselineError(diskPath, null, expectedDiskSha256);
  }
  const bytes = fs.readFileSync(diskPath);
  const diskFileSha256 = SHA(bytes);
  const conflict = diskBaselineError(diskPath, diskFileSha256, expectedDiskSha256);
  if (conflict) return conflict;
  let diskJson;
  try {
    diskJson = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''));
  } catch (err) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '磁盘画布 JSON 语法损坏',
      提示: `写前拦截：磁盘画布 JSON 解析失败（${err?.message || String(err)}），请修复后再写入。`,
      diskFileSha256,
    };
  }
  if (captureDiskBaseline(diskPath) !== diskFileSha256) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '读取期间磁盘画布发生变化',
      提示: '写前拦截：读取画布期间磁盘文件被修改，请重新读取确认后再写入。',
      diskFileSha256,
    };
  }
  if (!Array.isArray(diskJson?.nodes) || !Array.isArray(diskJson?.edges)) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '磁盘画布结构不完整',
      提示: '写前拦截：磁盘 JSON 必须同时包含 nodes 和 edges 数组。',
      diskFileSha256,
    };
  }
  if (!memoryCanvas || !Array.isArray(memoryCanvas.nodes) || !Array.isArray(memoryCanvas.edges)) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '缺少完整的 Toonflow 内存读回状态',
      提示: '写前拦截：写入前必须先通过 MCP 完整读回内存画布 nodes 与 edges，并与磁盘 JSON 哈希比对。',
      diskFileSha256,
    };
  }

  for (const [field, rows] of [['totalNodes', memoryCanvas.nodes], ['totalEdges', memoryCanvas.edges]]) {
    if (Object.hasOwn(memoryCanvas, field) && memoryCanvas[field] !== rows.length) {
      return { 状态: 'blocked', 允许写入: false, 结论: '内存画布 ' + field + ' 与回读数量不符', diskFileSha256 };
    }
  }
  if ((Object.hasOwn(memoryCanvas, 'hasMore') && typeof memoryCanvas.hasMore !== 'boolean')
      || (memoryCanvas.nextCursor != null && memoryCanvas.nextCursor !== '')) {
    return { 状态: 'blocked', 允许写入: false, 结论: '内存画布分页标记无效或仍有待取页面', diskFileSha256 };
  }
  const unresolvedTruncations = collectUnresolvedTruncations(memoryCanvas);
  if (unresolvedTruncations.length > 0) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: 'Toonflow 内存读回存在被截断字段且无法完整补读',
      提示: `写前拦截：检测到未补齐的截断字段（${unresolvedTruncations.slice(0, 8).join('、')}），禁止以截断文本冒充全量哈希放行写入。`,
      diskFileSha256,
      截断字段: unresolvedTruncations,
    };
  }

  const diskGraph = canonicalCanvasHash(diskJson);
  const memGraph = canonicalCanvasHash(memoryCanvas);
  if (diskGraph.duplicateNodeIds.length || memGraph.duplicateNodeIds.length || diskGraph.duplicateEdgeIds.length || memGraph.duplicateEdgeIds.length) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: (diskGraph.duplicateNodeIds.length || memGraph.duplicateNodeIds.length) ? '画布存在重复节点 ID' : '画布存在重复连线 ID',
      提示: `写前拦截：检测到重复 ID（磁盘节点: ${diskGraph.duplicateNodeIds.join(',') || '无'}，内存节点: ${memGraph.duplicateNodeIds.join(',') || '无'}；磁盘连线: ${diskGraph.duplicateEdgeIds.join(',') || '无'}，内存连线: ${memGraph.duplicateEdgeIds.join(',') || '无'}），请先排重。`,
      diskFileSha256,
    };
  }
  if (diskGraph.sha256 !== memGraph.sha256) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '磁盘 JSON 与 Toonflow 内存画布不一致',
      提示: '写前拦截：磁盘 JSON 哈希与 Toonflow 内存画布哈希不一致！请先提示用户确认：是在桌面端保存内存画布，还是重载磁盘 JSON 后再继续写入，严禁直接覆盖。',
      diskFileSha256,
      diskGraphHash: diskGraph.sha256,
      memoryGraphHash: memGraph.sha256,
      差异: diffGraphs(diskGraph, memGraph),
    };
  }

  return {
    状态: 'checked',
    允许写入: true,
    结论: '磁盘 JSON 与 Toonflow 内存画布哈希一致',
    diskFileSha256,
    diskGraphHash: diskGraph.sha256,
    memoryGraphHash: memGraph.sha256,
    节点数: diskGraph.nodeCount,
    连线数: diskGraph.edgeCount,
  };
}

/**
 * Live MCP helper: fetches paginated nodes & edges from Toonflow MCP, reads disk JSON,
 * and runs `checkToonflowWriteGuard` before returning permission to mutate canvas.
 */
function parseMcpToolResponse(res, toolName) {
  const rawText = typeof res?.content?.[0]?.text === 'string' ? res.content[0].text : null;
  if (res?.isError) {
    throw new Error(`Toonflow MCP ${toolName} 报错: ${rawText || JSON.stringify(res)}`);
  }
  if (rawText !== null) {
    try {
      return JSON.parse(rawText);
    } catch (err) {
      throw new Error(`Toonflow MCP ${toolName} 返回非 JSON 文本: ${rawText.slice(0, 120)}`);
    }
  }
  return res || {};
}

function mapTruncatedPathSegments(pathVal) {
  if (Array.isArray(pathVal) && pathVal.length > 0) {
    return pathVal.map(s => String(s));
  }
  if (typeof pathVal === 'string' && pathVal.trim()) {
    return pathVal.trim().split('.').filter(Boolean);
  }
  return null;
}

function getValueAtNodePath(node, segs) {
  let cur = node;
  for (let i = 0; i < segs.length; i++) {
    if (cur == null || typeof cur !== 'object') return undefined;
    const key = segs[i];
    if (i === 0 && key === 'ports' && !Object.hasOwn(cur, 'ports') && cur.data && Object.hasOwn(cur.data, 'handles')) {
      cur = cur.data.handles;
    } else {
      cur = cur[key];
    }
  }
  return cur;
}

function setValueAtNodePath(node, segs, nextVal) {
  let cur = node;
  for (let i = 0; i < segs.length - 1; i++) {
    const key = segs[i];
    if (i === 0 && key === 'ports' && !Object.hasOwn(cur, 'ports') && cur.data && Object.hasOwn(cur.data, 'handles')) {
      cur = cur.data;
      segs = ['handles', ...segs.slice(1)];
      i = -1;
      continue;
    }
    if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  const lastKey = segs[segs.length - 1];
  if (segs.length === 1 && lastKey === 'ports' && !Object.hasOwn(cur, 'ports') && cur.data && Object.hasOwn(cur.data, 'handles')) {
    cur.data.handles = nextVal;
  } else {
    cur[lastKey] = nextVal;
  }
}

async function hydrateTruncatedNodeFields({ node, readPage, maxPages = 200 }) {
  if (!node?.truncated) return { ok: true };
  if (!Array.isArray(node.truncated)) {
    return { ok: false, reason: `节点 ${node?.id || 'unknown'} 返回无法解析的截断标记` };
  }
  const clone = structuredClone(node);
  for (const item of clone.truncated) {
    const segs = mapTruncatedPathSegments(item?.path);
    const total = Number(item?.total);
    let nextOffset = Number(item?.nextOffset);
    if (!segs?.length || !Number.isSafeInteger(nextOffset) || nextOffset < 0) {
      return { ok: false, reason: `节点 ${clone.id} 截断项缺少可续读 path/nextOffset` };
    }
    let current = getValueAtNodePath(clone, segs);
    const isStringField = typeof current === 'string' || current === undefined;
    const isArrayField = Array.isArray(current);
    if (!isStringField && !isArrayField) {
      return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 类型不支持分段拼接` };
    }
    if (current === undefined) current = '';
    if (nextOffset !== current.length) {
      return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 截断游标与已读长度不符` };
    }
    let guardSteps = 0;
    while (Number.isFinite(nextOffset) && (!Number.isFinite(total) || nextOffset < total)) {
      if (++guardSteps > maxPages) {
        return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 分段补读超过安全页数上限 (${maxPages})` };
      }
      const queryArgs = isArrayField
        ? { nodeIds: [clone.id], path: segs, valueOffset: nextOffset, valueLimit: MCP_GET_NODES_VALUE_LIMIT }
        : { nodeIds: [clone.id], path: segs, textOffset: nextOffset, textLimit: MCP_GET_NODES_TEXT_LIMIT };
      const { page: parsed, error } = await readPage('getCanvasNodes', queryArgs);
      if (error) return { ok: false, reason: error };
      const hitNode = Array.isArray(parsed?.nodes) && parsed.nodes.length === 1 ? parsed.nodes[0] : null;
      const samePath = value => JSON.stringify(mapTruncatedPathSegments(value)) === JSON.stringify(segs);
      if (hitNode?.id !== clone.id || (hitNode.path !== undefined && !samePath(hitNode.path))
        || parsed.hasMore || hasTruncation(parsed.truncated)) {
        return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 分段补读不完整或返回了错误的节点、路径` };
      }
      const chunk = Object.hasOwn(hitNode, 'value') ? hitNode.value : getValueAtNodePath(hitNode, segs);
      if (isArrayField) {
        if (!Array.isArray(chunk) || chunk.length === 0) {
          return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 数组补读在 offset=${nextOffset} 中断` };
        }
        current = [...current, ...chunk];
      } else {
        if (typeof chunk !== 'string' || chunk.length === 0) {
          return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 文本补读在 offset=${nextOffset} 中断` };
        }
        current = current + chunk;
      }
      if (hasTruncation(hitNode.truncated)) {
        const more = Array.isArray(hitNode.truncated) && hitNode.truncated.length === 1 ? hitNode.truncated[0] : null;
        if (!more || !samePath(more.path) || Number(more.nextOffset) !== current.length
          || (Number.isFinite(total) && (current.length >= total || (more.total != null && Number(more.total) !== total)))) {
          return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 续读游标或总长度不一致` };
        }
      } else if (!Number.isFinite(total) || current.length >= total) {
        break;
      }
      nextOffset = current.length;
    }
    if (Number.isFinite(total) && current.length !== total) {
      return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 补读后长度 ${current.length} 与 total ${total} 不符` };
    }
    setValueAtNodePath(clone, segs, current);
  }
  delete clone.truncated;
  return { ok: true, node: clone };
}

/**
 * Live MCP helper: fetches paginated node IDs (`findCanvasNodes`), batches `<= 20` IDs to `getCanvasNodes`
 * with `type/position/ports/data/outputs` (respecting MCP `textLimit <= 4000` and continuing any `truncated`
 * paths until 100% hydrated, or blocking immediately if unresolvable), fetches `getCanvasEdges`, reads disk JSON,
 * and runs full-content `checkToonflowWriteGuard`.
 */
export async function guardToonflowMcpWrite({ diskPath, mcpCall, target, expectedDiskSha256 = null }) {
  const MAX_PAGES = 200;
  const baseline = captureDiskBaseline(diskPath);
  const conflict = diskBaselineError(diskPath, baseline, expectedDiskSha256);
  if (conflict) return conflict;

  const blocked = (name, reason) => ({
    状态: 'blocked', 允许写入: false, 结论: 'Toonflow 内存画布读回不完整',
    提示: `写前拦截：${name} ${reason}。`, diskFileSha256: baseline,
  });

  // 旧 MCP 可不返回修订号，但已声明的画布和修订号须贯穿所有分页、分批及字段补读。
  let canvasId = target?.canvasId;
  let revision;
  async function readPage(name, args) {
    const res = await mcpCall('tools/call', { name, arguments: { target, args } });
    const page = parseMcpToolResponse(res, name);
    canvasId ??= page?.canvasId;
    revision ??= page?.revision;
    if ((page?.canvasId != null && page.canvasId !== canvasId)
      || (page?.revision != null && page.revision !== revision)) {
      return { error: '读回期间画布 ID 或修订号发生变化' };
    }
    return { page };
  }

  // 三个接口遵守同一分页协议。不能把缺页、缺字段或未补齐的截断当作空数组。
  async function readPages(name, key, args = {}) {
    const items = [];
    const seen = new Set();
    let cursor = null;
    let total;
    for (let i = 0; i < MAX_PAGES; i++) {
      const { page, error } = await readPage(name, { ...args, ...(cursor !== null ? { cursor } : {}) });
      if (error) return blocked(name, error);
      if (!Array.isArray(page?.[key])) return blocked(name, `缺少 ${key} 数组`);
      if (hasTruncation(page.truncated)) return blocked(name, '存在未处理的分页截断');
      if (page.hasMore !== undefined && typeof page.hasMore !== 'boolean') {
        return blocked(name, 'hasMore 标记无效');
      }
      // getCanvasNodes 是 ID 子集，不能拿整张画布的 totalNodes 与一批比较。
      const declared = name === 'findCanvasNodes' ? page.totalNodes
        : name === 'getCanvasEdges' ? page.totalEdges : undefined;
      if (declared != null) {
        if (!Number.isSafeInteger(declared) || declared < 0 || (total != null && total !== declared)) {
          return blocked(name, '分页声明的总数无效或不一致');
        }
        total = declared;
      }
      items.push(...page[key]);
      if (!page.hasMore) {
        if (page.nextCursor != null && page.nextCursor !== '') return blocked(name, '终页仍有后续游标');
        if (total != null && total !== items.length) return blocked(name, '读回数量与声明总数不符');
        return { items };
      }
      const next = page.nextCursor;
      if (!(typeof next === 'string' && next.trim()) && !(Number.isSafeInteger(next) && next > 0)) {
        return blocked(name, 'hasMore=true 但缺少有效的 nextCursor');
      }
      if (seen.has(next)) throw new Error(`Toonflow MCP ${name} 返回重复游标 "${next}"，已阻断死循环`);
      seen.add(next);
      cursor = next;
    }
    throw new Error(`Toonflow MCP ${name} 分页超过安全上限 (${MAX_PAGES} 页)，疑似游标死循环`);
  }

  const found = await readPages('findCanvasNodes', 'nodes');
  if (!found.items) return found;
  const nodeIds = found.items.map(n => n?.id);
  if (nodeIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(nodeIds).size !== nodeIds.length) {
    return blocked('findCanvasNodes', '节点 ID 缺失或重复');
  }

  const nodes = [];
  for (let i = 0; i < nodeIds.length; i += 20) {
    const chunk = nodeIds.slice(i, i + 20);
    const pending = new Set(chunk);
    const batch = await readPages('getCanvasNodes', 'nodes', {
      nodeIds: chunk, fields: ['type', 'position', 'ports', 'data', 'outputs'], textLimit: MCP_GET_NODES_TEXT_LIMIT,
    });
    if (!batch.items) return batch;
    for (const node of batch.items) {
      if (!pending.delete(node?.id)) return blocked('getCanvasNodes', '返回重复或非本批的节点 ID');
      if (!node.truncated) {
        nodes.push(node);
        continue;
      }
      const hydrated = await hydrateTruncatedNodeFields({ node, readPage, maxPages: MAX_PAGES });
      if (!hydrated.ok) {
        return {
          状态: 'blocked',
          允许写入: false,
          结论: 'Toonflow 内存节点字段被截断且无法补读',
          提示: `写前拦截：${hydrated.reason}。为防长文本尾部差异漏检，已拒绝写入。`,
        };
      }
      nodes.push(hydrated.node);
    }
    if (pending.size) return blocked('getCanvasNodes', `本批缺少 ${pending.size} 个节点`);
  }

  const links = await readPages('getCanvasEdges', 'edges');
  if (!links.items) return links;
  return checkToonflowWriteGuard({
    diskPath, memoryCanvas: { nodes, edges: links.items }, expectedDiskSha256: baseline,
  });
}

function readCliArg(argv, name) {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : null;
}

/**
 * CLI: node 工作室/源码/Toonflow写前校验.mjs --磁盘 <画布.json> --内存 <MCP读回.json> [--基线 <磁盘SHA256>]
 * `--内存` 为 getCanvasNodes 与 getCanvasEdges 读回结果合并的 { nodes, edges }。退出码 0=允许写入，1=拦截，2=参数错误。
 */
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const diskPath = readCliArg(argv, '--磁盘');
  const memoryPath = readCliArg(argv, '--内存');
  const expected = readCliArg(argv, '--基线');
  if (!diskPath || !memoryPath || (argv.includes('--基线') && !expected)) {
    console.error('用法: node 工作室/源码/Toonflow写前校验.mjs --磁盘 <画布.json> --内存 <MCP读回.json> [--基线 <磁盘SHA256>]');
    process.exit(2);
  }
  let baseline;
  try {
    assertIndependentSnapshot(diskPath, memoryPath);
    baseline = captureDiskBaseline(diskPath);
    const conflict = diskBaselineError(diskPath, baseline, expected);
    if (conflict) {
      console.log(JSON.stringify(conflict, null, 2));
      process.exit(1);
    }
  } catch (err) {
    console.log(JSON.stringify({ 状态: 'blocked', 允许写入: false, 结论: err.message }));
    process.exit(1);
  }
  let memoryCanvas = null;
  try {
    memoryCanvas = JSON.parse(fs.readFileSync(memoryPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`读取内存画布 JSON 失败: ${memoryPath} (${err.message})`);
    process.exit(2);
  }
  const res = checkToonflowWriteGuard({ diskPath, memoryCanvas, expectedDiskSha256: baseline });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.允许写入 ? 0 : 1);
}
