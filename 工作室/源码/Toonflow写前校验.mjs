import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHA, 文件摘要, 读JSON } from './存储.mjs';

const TRANSIENT_DATA_KEYS = new Set(['selected', 'dragging', 'resizing', 'measured']);
export const MCP_GET_NODES_TEXT_LIMIT = 4000;
const MCP_GET_NODES_VALUE_LIMIT = 100;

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
  return sortDeep({
    id: rawNode.id ?? '',
    type: rawNode.type ?? null,
    position: rawNode.position ? { x: rawNode.position.x, y: rawNode.position.y } : undefined,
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
  const edges = (canvas?.edges || []).map(normalizeEdge).sort((a, b) => String(a.id).localeCompare(String(b.id)));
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

function collectUnresolvedTruncations(memoryCanvas) {
  const hits = [];
  if (memoryCanvas?.hasMore) {
    hits.push('memoryCanvas.hasMore=true');
  }
  if (memoryCanvas?.truncated) {
    const topCount = Array.isArray(memoryCanvas.truncated) ? memoryCanvas.truncated.length : 1;
    if (topCount > 0) hits.push('memoryCanvas.truncated');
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

/**
 * Toonflow MCP pre-write guard:
 * Reads disk JSON hash + full canonical graph hash and compares with Toonflow in-memory state.
 * Blocks and prompts before any MCP write if any divergence or unresolved field truncation is detected.
 */
export function checkToonflowWriteGuard({ diskPath, memoryCanvas, expectedDiskSha256 = null } = {}) {
  if (!diskPath || !fs.existsSync(diskPath)) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '找不到磁盘画布文件',
      提示: `写前拦截：磁盘画布不存在（${diskPath || '未提供'}），请先核对路径后再写入。`,
    };
  }
  const { sha256: diskFileSha256 } = 文件摘要(diskPath);
  let diskJson;
  try {
    diskJson = 读JSON(diskPath);
  } catch (err) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '磁盘画布 JSON 语法损坏',
      提示: `写前拦截：磁盘画布 JSON 解析失败（${err?.message || String(err)}），请修复后再写入。`,
      diskFileSha256,
    };
  }
  if (文件摘要(diskPath).sha256 !== diskFileSha256) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '读取期间磁盘画布发生变化',
      提示: '写前拦截：读取画布期间磁盘文件被修改，请重新读取确认后再写入。',
      diskFileSha256,
    };
  }
  if (expectedDiskSha256 && diskFileSha256 !== expectedDiskSha256) {
    return {
      状态: 'blocked',
      允许写入: false,
      结论: '磁盘文件已被外部修改',
      提示: '写前拦截：磁盘 JSON 文件哈希与先前会话基线不一致，请先确认最新磁盘内容后再执行写入。',
      expectedDiskSha256,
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

async function hydrateTruncatedNodeFields({ node, mcpCall, target, maxPages = 200 }) {
  if (!node?.truncated) return { ok: true };
  if (!Array.isArray(node.truncated)) {
    return { ok: false, reason: `节点 ${node?.id || 'unknown'} 返回无法解析的截断标记` };
  }
  const clone = structuredClone(node);
  for (const item of clone.truncated) {
    const segs = mapTruncatedPathSegments(item?.path);
    const total = Number(item?.total);
    let nextOffset = Number(item?.nextOffset);
    if (!segs || !Number.isFinite(nextOffset) || nextOffset < 0) {
      return { ok: false, reason: `节点 ${clone.id} 截断项缺少可续读 path/nextOffset` };
    }
    let current = getValueAtNodePath(clone, segs);
    const isStringField = typeof current === 'string' || current === undefined;
    const isArrayField = Array.isArray(current);
    if (!isStringField && !isArrayField) {
      return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 类型不支持分段拼接` };
    }
    if (current === undefined) current = '';
    let guardSteps = 0;
    while (Number.isFinite(nextOffset) && (!Number.isFinite(total) || nextOffset < total)) {
      if (++guardSteps > maxPages) {
        return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 分段补读超过安全页数上限 (${maxPages})` };
      }
      const queryArgs = isArrayField
        ? { nodeIds: [clone.id], path: segs, valueOffset: nextOffset, valueLimit: MCP_GET_NODES_VALUE_LIMIT }
        : { nodeIds: [clone.id], path: segs, textOffset: nextOffset, textLimit: MCP_GET_NODES_TEXT_LIMIT };
      const res = await mcpCall('tools/call', {
        name: 'getCanvasNodes',
        arguments: { target, args: queryArgs },
      });
      const parsed = parseMcpToolResponse(res, 'getCanvasNodes');
      const hitNode = (parsed.nodes || []).find(n => n?.id === clone.id) || parsed.nodes?.[0];
      if (!hitNode) {
        return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 分段补读未返回节点数据` };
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
      const moreEntry = Array.isArray(hitNode.truncated)
        ? hitNode.truncated.find(t => Array.isArray(t?.path) && t.path.join('\0') === segs.join('\0')) || hitNode.truncated[0]
        : null;
      if (moreEntry && Number.isFinite(Number(moreEntry.nextOffset))) {
        if (Number(moreEntry.nextOffset) <= nextOffset) {
          return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 续读游标未前进 (${nextOffset})` };
        }
        nextOffset = Number(moreEntry.nextOffset);
      } else {
        const curLen = isArrayField ? current.length : current.length;
        if (Number.isFinite(total) && curLen < total) {
          nextOffset = curLen;
        } else {
          break;
        }
      }
    }
    const finalLen = isArrayField ? current.length : current.length;
    if (Number.isFinite(total) && finalLen < total) {
      return { ok: false, reason: `节点 ${clone.id} 路径 ${segs.join('.')} 补读后长度 ${finalLen} < total ${total}` };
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
  const nodeIds = [];
  const seenFindCursors = new Set();
  let findCursor = null;
  let findPageCount = 0;
  do {
    if (++findPageCount > MAX_PAGES) {
      throw new Error(`Toonflow MCP findCanvasNodes 分页超过安全上限 (${MAX_PAGES} 页)，疑似游标死循环`);
    }
    const res = await mcpCall('tools/call', {
      name: 'findCanvasNodes',
      arguments: { target, args: { ...(findCursor ? { cursor: findCursor } : {}) } },
    });
    const parsed = parseMcpToolResponse(res, 'findCanvasNodes');
    for (const item of (parsed.nodes || [])) {
      if (item?.id) nodeIds.push(item.id);
    }
    const next = parsed.hasMore ? parsed.nextCursor : null;
    if (next && seenFindCursors.has(next)) {
      throw new Error(`Toonflow MCP findCanvasNodes 返回重复游标 "${next}"，已阻断死循环`);
    }
    if (next) seenFindCursors.add(next);
    findCursor = next;
  } while (findCursor);

  const rawNodes = [];
  for (let i = 0; i < nodeIds.length; i += 20) {
    const chunk = nodeIds.slice(i, i + 20);
    const seenNodeCursors = new Set();
    let nodeCursor = null;
    let nodePageCount = 0;
    do {
      if (++nodePageCount > MAX_PAGES) {
        throw new Error(`Toonflow MCP getCanvasNodes 分页超过安全上限 (${MAX_PAGES} 页)，疑似游标死循环`);
      }
      const res = await mcpCall('tools/call', {
        name: 'getCanvasNodes',
        arguments: {
          target,
          args: {
            nodeIds: chunk,
            fields: ['type', 'position', 'ports', 'data', 'outputs'],
            textLimit: MCP_GET_NODES_TEXT_LIMIT,
            ...(nodeCursor ? { cursor: nodeCursor } : {}),
          },
        },
      });
      const parsed = parseMcpToolResponse(res, 'getCanvasNodes');
      rawNodes.push(...(parsed.nodes || []));
      const next = parsed.hasMore ? parsed.nextCursor : null;
      if (next && seenNodeCursors.has(next)) {
        throw new Error(`Toonflow MCP getCanvasNodes 返回重复游标 "${next}"，已阻断死循环`);
      }
      if (next) seenNodeCursors.add(next);
      nodeCursor = next;
    } while (nodeCursor);
  }

  const nodes = [];
  for (const rawNode of rawNodes) {
    if (rawNode?.truncated) {
      const hydrated = await hydrateTruncatedNodeFields({ node: rawNode, mcpCall, target, maxPages: MAX_PAGES });
      if (!hydrated.ok) {
        return {
          状态: 'blocked',
          允许写入: false,
          结论: 'Toonflow 内存节点字段被截断且无法补读',
          提示: `写前拦截：${hydrated.reason}。为防长文本尾部差异漏检，已拒绝写入。`,
        };
      }
      nodes.push(hydrated.node);
    } else {
      nodes.push(rawNode);
    }
  }

  const edges = [];
  const seenEdgeCursors = new Set();
  let edgeCursor = null;
  let edgePageCount = 0;
  do {
    if (++edgePageCount > MAX_PAGES) {
      throw new Error(`Toonflow MCP getCanvasEdges 分页超过安全上限 (${MAX_PAGES} 页)，疑似游标死循环`);
    }
    const res = await mcpCall('tools/call', {
      name: 'getCanvasEdges',
      arguments: { target, args: { ...(edgeCursor ? { cursor: edgeCursor } : {}) } },
    });
    const parsed = parseMcpToolResponse(res, 'getCanvasEdges');
    edges.push(...(parsed.edges || []));
    const next = parsed.hasMore ? parsed.nextCursor : null;
    if (next && seenEdgeCursors.has(next)) {
      throw new Error(`Toonflow MCP getCanvasEdges 返回重复游标 "${next}"，已阻断死循环`);
    }
    if (next) seenEdgeCursors.add(next);
    edgeCursor = next;
  } while (edgeCursor);

  return checkToonflowWriteGuard({ diskPath, memoryCanvas: { nodes, edges }, expectedDiskSha256 });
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
  if (!diskPath || !memoryPath) {
    console.error('用法: node 工作室/源码/Toonflow写前校验.mjs --磁盘 <画布.json> --内存 <MCP读回.json> [--基线 <磁盘SHA256>]');
    process.exit(2);
  }
  let memoryCanvas = null;
  try {
    memoryCanvas = JSON.parse(fs.readFileSync(memoryPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`读取内存画布 JSON 失败: ${memoryPath} (${err.message})`);
    process.exit(2);
  }
  const res = checkToonflowWriteGuard({ diskPath, memoryCanvas, expectedDiskSha256: expected });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.允许写入 ? 0 : 1);
}
