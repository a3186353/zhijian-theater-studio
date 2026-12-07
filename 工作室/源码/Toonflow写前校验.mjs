import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHA, 文件摘要, 读JSON } from './存储.mjs';

const TRANSIENT_DATA_KEYS = new Set(['selected', 'dragging', 'resizing', 'measured']);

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
  if (rawNode.outputs !== undefined && rawData.outputs === undefined) {
    rawData.outputs = rawNode.outputs;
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

/** Compute deterministic SHA-256 hash over persistent Toonflow nodes & edges (disk or MCP memory). */
export function canonicalCanvasHash(canvas) {
  const nodes = (canvas?.nodes || []).map(normalizeNode).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const edges = (canvas?.edges || []).map(normalizeEdge).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const payload = JSON.stringify({ nodes, edges });
  return {
    sha256: SHA(payload),
    nodeCount: nodes.length,
    edgeCount: edges.length,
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

/**
 * Toonflow MCP pre-write guard:
 * Reads disk JSON hash + canonical graph hash and compares with Toonflow in-memory state.
 * Blocks and prompts before any MCP write if any divergence is detected.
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
  const diskJson = 读JSON(diskPath);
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

  const diskGraph = canonicalCanvasHash(diskJson);
  const memGraph = canonicalCanvasHash(memoryCanvas);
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

/**
 * Live MCP helper: fetches paginated node IDs (`findCanvasNodes`), batches `<= 20` IDs to `getCanvasNodes`
 * with `type/position/ports/data/outputs`, fetches `getCanvasEdges`, reads disk JSON,
 * and runs `checkToonflowWriteGuard` before returning permission to mutate canvas.
 */
export async function guardToonflowMcpWrite({ diskPath, mcpCall, target, expectedDiskSha256 = null }) {
  const nodeIds = [];
  let findCursor = null;
  do {
    const res = await mcpCall('tools/call', {
      name: 'findCanvasNodes',
      arguments: { target, args: { ...(findCursor ? { cursor: findCursor } : {}) } },
    });
    const parsed = parseMcpToolResponse(res, 'findCanvasNodes');
    for (const item of (parsed.nodes || [])) {
      if (item?.id) nodeIds.push(item.id);
    }
    findCursor = parsed.hasMore ? parsed.nextCursor : null;
  } while (findCursor);

  const nodes = [];
  for (let i = 0; i < nodeIds.length; i += 20) {
    const chunk = nodeIds.slice(i, i + 20);
    const res = await mcpCall('tools/call', {
      name: 'getCanvasNodes',
      arguments: {
        target,
        args: { nodeIds: chunk, fields: ['type', 'position', 'ports', 'data', 'outputs'], textLimit: 20000 },
      },
    });
    const parsed = parseMcpToolResponse(res, 'getCanvasNodes');
    nodes.push(...(parsed.nodes || []));
  }

  const edges = [];
  let edgeCursor = null;
  do {
    const res = await mcpCall('tools/call', {
      name: 'getCanvasEdges',
      arguments: { target, args: { ...(edgeCursor ? { cursor: edgeCursor } : {}) } },
    });
    const parsed = parseMcpToolResponse(res, 'getCanvasEdges');
    edges.push(...(parsed.edges || []));
    edgeCursor = parsed.hasMore ? parsed.nextCursor : null;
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
