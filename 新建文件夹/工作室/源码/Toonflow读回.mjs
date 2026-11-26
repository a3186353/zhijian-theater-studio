import path from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { 本地路径, 文件摘要, 读JSON, SHA, 文字 } from './存储.mjs';
import { 镜头输入 } from './镜头.mjs';
import { 识别媒体文件 } from './交付/媒体头.mjs';
import { 图签表达式, 核正文图签 } from './交付/正文图签.mjs';

const fields = ['ports', 'data', 'outputs'];
const configKeys = ['model', 'mode', 'duration', 'ratio', 'resolution', 'generateAudio', 'other'];
const sha256 = /^[a-f0-9]{64}$/u;
const imageTag = /^(<span style="display: inline-block;">)?<span class="imageReference(?: previewable)?" data-reference-id="([^"]+)" data-value="([^"]+)">(?:<img src="[^"]*" alt="" draggable="false">)?[^<]*<\/span>(<\/span>)?$/u;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const string = x => typeof x === 'string' && x.length > 0;
const edgeKey = e => encodeURIComponent(JSON.stringify([e.source, e.sourceHandle]));
const edgeView = ({ id, source, target, sourceHandle, targetHandle }) => ({ id, source, target, sourceHandle, targetHandle });
const fullEdge = e => object(e) && ['id', 'source', 'target', 'sourceHandle', 'targetHandle'].every(k => string(e[k]));
const port = (node, id, type) => node.ports.find(p => p?.id === id && p.type === type);
const accepts = (p, type) => (Array.isArray(p?.dataType) ? p.dataType : String(p?.dataType ?? '').split(','))
  .some(value => typeof value === 'string' && value.trim() === type);
const stop = (结论, 原因, details = {}) => ({ 状态: 'blocked', 结论, 原因, ...details });
const pending = (原因, details) => stop('待读回', 原因, details);
const differs = (原因, details) => stop('不符', 原因, details);
const awaiting = (原因, details) => stop('待素材', 原因, details);
const projectPath = (a, b) => string(a) && path.isAbsolute(a) && path.relative(a, b) === '';

// 留原请求与回执，只有连续到末页才能用“没有命中”作为证据。
function 收齐页(pages, key, connection, argsOK) {
  if (!Array.isArray(pages) || !pages.length) return null;
  const rows = [], cursors = new Set();
  let next = null, original;
  for (const [i, page] of pages.entries()) {
    if (!object(page?.args) || !object(page.target) || !object(page.result)) return null;
    const { target, args, result } = page;
    const { cursor = null, ...query } = args;
    if (target.connectionId !== connection.id || !projectPath(target.directory, connection.state.directory)
        || target.canvasId !== connection.state.canvasId || result.canvasId !== connection.state.canvasId
        || (query.canvasId !== undefined && query.canvasId !== connection.state.canvasId)
        || !argsOK(query) || cursor !== next || (i > 0 && !same(query, original))) return null;
    original ??= query;
    if (!Array.isArray(result[key]) || (result.truncated && !same(result.truncated, []))
        || typeof result.hasMore !== 'boolean') return null;
    rows.push(...result[key]);
    if (!result.hasMore) return i === pages.length - 1 && result.nextCursor === null ? { rows, query } : null;
    next = result.nextCursor;
    if (!string(next) || cursors.has(next)) return null;
    cursors.add(next);
  }
  return null;
}

function 节点正文(data, slotKeys) {
  if (!Array.isArray(data.promptModel) || typeof data.prompt !== 'string') return null;
  if (!data.promptModel.length) return { 正文: data.prompt, 图签问题: [] };
  const lines = [], 图签问题 = [];
  for (const [i, line] of data.promptModel.entries()) {
    if (!Array.isArray(line)) return null;
    const parts = [];
    for (const piece of line) {
      if (piece?.type === 'Write' && typeof piece.text === 'string') { parts.push(piece.text); continue; }
      const match = piece?.type === 'Custom' && typeof piece.html === 'string' && imageTag.exec(piece.html);
      if (!match || Boolean(match[1]) !== Boolean(match[4])) return null;
      const [, , key, mark] = match;
      const slot = slotKeys.indexOf(key) + 1;
      if (!slot || mark !== '{{ref ' + slot + '}}')
        图签问题.push({ 图签: mark, 来源: '节点原生图签', 行: i + 1, 槽位: slot || null,
          引用键: key, 原因: slot ? '保存图签编号与实际引用键的槽位不符' : '原生图签引用键没有实际入槽' });
      parts.push(slot ? '{{ref ' + slot + '}}' : mark);
    }
    lines.push(parts.join(''));
  }
  return { 正文: lines.join('\n'), 图签问题 };
}

function 核采用交接(ctx, basis, version, expected, prompt, config) {
  const parts = path.relative(ctx.dir, basis).split(path.sep);
  if (parts.length !== 5 || parts[0] !== '冻结快照' || parts[4] !== 'asset.json') return null;
  const [, id, frozenVersion, manifest] = parts;
  let shot, media;
  try {
    shot = 镜头输入(ctx, { 资产编号: id, 版本号: frozenVersion });
    if (!projectPath(shot.冻结正文路径, basis) || shot.清单SHA256 !== manifest)
      return stop('待核交接', '画布与请求一致，未核冻结稿。交接文件与登记的采用快照不符。');
    media = shot.参考.map(ref => [ref, (ref.媒体头 ?? 识别媒体文件(ref.来源绝对路径)).类别]);
  } catch { return stop('待核交接', '画布与请求一致，未核冻结稿。无法读取当前采用的 SHOT 与已选附件。'); }
  if (version !== shot.版本号)
    return differs('交接声明版本与当前采用的 SHOT 版本不符。', { 声明版本: version, 采用版本: shot.版本号 });
  const slots = expected.filter(ref => ref.类型 !== 'STRING');
  if (slots.length !== media.length) return differs('实际媒体槽数与当前采用的 SHOT 不符。');
  const types = { 图片: 'IMAGE', 视频: 'VIDEO', 音频: 'AUDIO' };
  const counts = new Map(), labels = new Map();
  for (const [i, [ref, kind]] of media.entries()) {
    const slot = slots[i];
    if (slot.类型 !== types[kind] || slot.版本 !== ref.资产编号 + '@' + ref.版本号
        || slot.职责 !== ref.职责 || slot.SHA256 !== ref.SHA256)
      return differs('交接槽的采用版本、职责、顺序或附件指纹与当前 SHOT 不符。', { 图签: slot.图签 });
    const count = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, count);
    const label = ref.输入标签 ?? '@' + kind + count;
    if (labels.has(label)) return pending('当前采用的 SHOT 有重复交付标签。', { 图签: label });
    labels.set(label, slot.图签);
  }
  const norm = s => s.replaceAll('\r\n', '\n').trim();
  if (norm(shot.正文).replace(图签表达式, mark => labels.get(mark) ?? mark) !== norm(prompt))
    return differs('节点正文与采用 SHOT 的同版正文不符。');
  const 参数差异 = [], 缺项 = [];
  for (const [字段, key] of [['目标时长秒', 'duration'], ['画幅比例', 'ratio']]) {
    const frozen = shot.参数[字段], saved = config[key];
    if (frozen === undefined || (key === 'ratio' && !(typeof frozen === 'string' && frozen.trim()))) 缺项.push(字段);
    else if (saved !== frozen && !(key === 'duration' && saved === String(frozen)))
      参数差异.push({ 字段, 冻结稿: frozen, 画布与请求: saved });
  }
  if (参数差异.length)
    return differs('画布与请求的' + 参数差异.map(d => d.字段).join('、') + '与采用冻结稿不符。', { 镜头: id, 参数差异 });
  if (缺项.length) return stop('待核交接', '采用冻结稿缺少可核的' + 缺项.join('、') + '。');
  if (slots.length !== expected.length) return stop('待核交接', '上游文字的采用依据仍待核。');
  return { 镜头: id, 版本: shot.版本号 };
}

function 读取画布(workspace, canvas) {
  try {
    const file = 本地路径(workspace, canvas), before = 文件摘要(file).sha256;
    const saved = 读JSON(file);
    if (文件摘要(file).sha256 === before && saved.toonflowCanvas === true
        && Array.isArray(saved.nodes) && saved.nodes.every(n => object(n) && string(n.id))
        && Array.isArray(saved.edges) && saved.edges.every(object)) return { file, saved, before };
  } catch { /* 暂无可证的同版保存文件。 */ }
  return null;
}

export function 核对Toonflow读回(ctx, { 交接: plan, 读回: readback }) {
  if (!object(plan) || !object(readback) || !Array.isArray(plan.引用) || !object(plan.参数)
      || configKeys.some(key => !Object.hasOwn(plan.参数, key))
      || typeof plan.实用正文 !== 'string' || !plan.实用正文.trim()) throw Error('请提供完整的同版交接和读回。');
  const version = 文字(plan.版本, '交接版本');
  const canvas = 文字(plan.画布ID, '画布 ID'), nodeId = 文字(plan.节点ID, '目标节点 ID');
  const workspace = 本地路径(ctx.dir, plan.工作区);
  const basis = plan.交接文件 === undefined ? undefined : 本地路径(ctx.dir, plan.交接文件);
  if (basis ? !sha256.test(plan.依据SHA256 ?? '') : plan.依据SHA256 !== undefined)
    throw Error('交接文件和有效的依据SHA256须一起填写。');
  const expected = plan.引用;
  if (!expected.every((ref, i) => object(ref) && ref.图签 === '{{ref ' + (i + 1) + '}}'
      && string(ref.源节点) && string(ref.源端口) && ref.目标端口 === 'in' && string(ref.版本)
      && ['IMAGE', 'VIDEO', 'AUDIO', 'STRING'].includes(ref.类型) && sha256.test(ref.SHA256 ?? '')))
    throw Error('请逐槽填写原生图签、来源、版本、端口和 SHA256。');
  const slotKeys = expected.map(ref => edgeKey({ source: ref.源节点, sourceHandle: ref.源端口 }));
  if (new Set(slotKeys).size !== slotKeys.length) throw Error('交接内有重复来源端口。');
  let basisDigest;
  if (basis) {
    try { basisDigest = 文件摘要(basis).sha256; }
    catch { /* 交接文件不可读时仍可独立核画布与请求。 */ }
    if (basisDigest && basisDigest !== plan.依据SHA256) return differs('交接文件指纹已变化。');
  }
  const connection = readback.连接;
  if (!string(connection?.id) || connection.state?.canvasId !== canvas
      || !projectPath(connection.state.directory, workspace)) return pending('工作区、画布或连接无法同版定位。');

  const edges = 收齐页(readback.入边页, 'edges', connection,
    q => q.direction === 'incoming' && same(q.nodeIds, [nodeId]));
  if (!edges || edges.rows.some(e => !fullEdge(e) || e.target !== nodeId)
      || new Set(edges.rows.map(e => e.id)).size !== edges.rows.length)
    return pending('目标入边缺页、字段不全或游标不连续。');

  if (!Array.isArray(readback.节点批次) || !readback.节点批次.length)
    return pending('未显式读回 ports、data 和 outputs。');
  const nodes = new Map();
  let targetDataKeys;
  for (const pages of readback.节点批次) {
    const batch = 收齐页(pages, 'nodes', connection, q => !q.path && !q.valueOffset && !q.textOffset
      && Array.isArray(q.fields) && fields.every(f => q.fields.includes(f)) && Array.isArray(q.nodeIds));
    if (!batch || batch.rows.length !== batch.query.nodeIds.length
        || batch.rows.some(n => !batch.query.nodeIds.includes(n?.id) || !Array.isArray(n.ports)
          || !object(n.data) || !object(n.outputs) || !same(n.truncated, [])))
      return pending('节点 ports、data、outputs 缺字段、截断或未读齐。');
    for (const node of batch.rows) {
      if (nodes.has(node.id)) return pending('节点读回重复，需在同次读取中合并。');
      nodes.set(node.id, node);
      if (node.id === nodeId) targetDataKeys = batch.query.dataKeys;
    }
  }

  const target = nodes.get(nodeId);
  if (!target || edges.rows.some(e => !nodes.has(e.source))) return pending('目标或上游节点未读完。');
  const targetKeys = [...configKeys, 'prompt', 'promptModel'];
  if (targetKeys.some(k => !Object.hasOwn(target.data, k))
      || (expected.length && Array.isArray(targetDataKeys) && !targetDataKeys.includes('referenceOrder')))
    return pending('目标正文、引用顺序或参数字段未读齐。');
  const snapshot = 读取画布(workspace, canvas);
  if (!snapshot) return pending('找不到可核的 Toonflow 保存文件。');
  const { saved } = snapshot;
  const byId = new Map(saved.nodes.map(n => [n.id, n]));
  const savedEdges = saved.edges.filter(e => e.target === nodeId);
  const sorted = rows => rows.map(edgeView).sort((a, b) => a.id.localeCompare(b.id));
  if (saved.nodes.length !== byId.size
      || !savedEdges.every(fullEdge) || !same(sorted(edges.rows), sorted(savedEdges))
      || [...nodes.values()].some(n => !same(n.ports, byId.get(n.id)?.data?.handles ?? [])
        || !same(n.outputs, byId.get(n.id)?.data?.outputs ?? {})
        || Object.entries(n.data).some(([k, v]) => !same(v, byId.get(n.id)?.data?.[k]))))
    return pending('读取与保存文件不一致，需重新保存并完整读回。');
  const savedTarget = byId.get(nodeId);
  if (expected.length && Object.hasOwn(savedTarget?.data ?? {}, 'referenceOrder')
      && (!Object.hasOwn(target.data, 'referenceOrder') || !Array.isArray(target.data.referenceOrder?.in)))
    return pending('目标正文、引用顺序或参数字段未读齐。');
  if (savedTarget?.type !== 'remote-videoGenerationNode')
    return pending('此节点类型的实用正文与标签解析尚未核定。');
  if (!same(plan.参数, Object.fromEntries(configKeys.map(k => [k, target.data[k]]))))
    return differs('保存的模型、模式或参数与同版交接不符。');

  const inbound = new Map(edges.rows.map(e => [edgeKey(e), e]));
  for (const [i, ref] of expected.entries()) {
    const e = inbound.get(slotKeys[i]);
    if (!e) {
      if (edges.rows.some(x => x.source === ref.源节点)) return differs('引用来源端口不符。', { 图签: ref.图签 });
      return differs('完整入边中缺少必需槽。', { 图签: ref.图签 });
    }
    if (e.targetHandle !== ref.目标端口 || !accepts(port(target, e.targetHandle, 'target'), ref.类型)
        || !accepts(port(nodes.get(e.source), e.sourceHandle, 'source'), ref.类型))
      return differs('实际连线端口或类型与交接不符。', { 图签: ref.图签 });
  }
  if (edges.rows.length !== expected.length) return differs('目标有交接之外的入边。');
  const savedInKeys = savedEdges.filter(e => e.targetHandle === 'in').map(edgeKey);
  const savedInSet = new Set(savedInKeys);
  const rawOrder = Array.isArray(target.data.referenceOrder?.in) ? target.data.referenceOrder.in : [];
  const actualOrder = [...new Set([...rawOrder.filter(k => savedInSet.has(k)), ...savedInKeys])];
  if (!same(slotKeys, actualOrder)) return differs('实际引用次序与同版交接不符。');
  const compiled = 节点正文(target.data, slotKeys);
  if (compiled === null) return pending('富文本含尚未核定的块或图签结构，需补实际正文证据。');
  const { 正文: prompt, 图签问题 } = compiled;
  图签问题.push(...核正文图签(prompt, '节点正文', expected.length));
  const upstream = [], evidence = [];
  for (const [i, ref] of expected.entries()) {
    const output = nodes.get(ref.源节点).outputs[ref.源端口];
    if (output?.value == null || output.value === '' || output.value?.url === '')
      return awaiting('已有入边，保留原槽等待来源输出。', { 图签: ref.图签 });
    if (output.dataType !== ref.类型) return differs('来源实际输出类型与交接不符。', { 图签: ref.图签 });
    let digest;
    if (ref.类型 === 'STRING') {
      if (typeof output.value !== 'string') return pending('文本来源输出结构未核定。', { 图签: ref.图签 });
      if (!output.value.trim()) return awaiting('已有入边，等待本槽上游正文。', { 图签: ref.图签 });
      const text = output.value.trim();
      upstream.push('参考 ' + (i + 1) + '：\n' + text);
      图签问题.push(...核正文图签(text, '上游正文 ' + ref.源节点 + '/' + ref.源端口, expected.length, { 上游槽位: i + 1 }));
      digest = SHA(output.value);
    } else {
      try {
        const media = 文件摘要(本地路径(workspace, output.value.url));
        if (!media.size) return awaiting('来源文件尚无内容，保留原槽。', { 图签: ref.图签 });
        digest = media.sha256;
      }
      catch { return pending('来源文件路径或字节不可证。', { 图签: ref.图签 }); }
    }
    if (digest !== ref.SHA256) return differs('来源内容指纹与交接版本不符，先前结论失效。', { 图签: ref.图签 });
    evidence.push({ 图签: ref.图签, 声明版本: ref.版本, 声明职责: ref.职责, SHA256: digest });
  }
  if (图签问题.length) return differs('有效正文图签异常。', { 图签问题 });
  const effective = [prompt.trim(), ...upstream].filter(Boolean).join('\n\n');
  if (effective !== plan.实用正文) return differs('节点和上游合成的实用正文与交接不符。');
  const adoption = basisDigest && 核采用交接(ctx, basis, version, expected, prompt, target.data);
  try {
    if (文件摘要(snapshot.file).sha256 !== snapshot.before || (basisDigest && 文件摘要(basis).sha256 !== basisDigest))
      return pending('核对期间保存文件或交接发生变化。');
  } catch { return pending('核对期间保存文件或交接不可读。'); }
  const proof = { 保存内容: '与请求声明相符', 交接声明版本: version, 画布SHA256: snapshot.before,
    ...(basisDigest ? { 依据SHA256: basisDigest } : {}), 来源: evidence, 可送: false };
  if (!adoption) return stop('待核交接', '画布与请求一致，未核冻结稿。', proof);
  if (adoption.状态) return { ...adoption, ...proof };
  return { 状态: 'checked', 结论: '保存读回相符', 采用交接: adoption, ...proof };
}
