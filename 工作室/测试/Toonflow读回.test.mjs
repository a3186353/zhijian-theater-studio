import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function 像素图(rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type, data) => {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, ...rgb]))), chunk('IEND', Buffer.alloc(0))]);
}

test('只读 Toonflow 校验区分完整证据、错绑、未读齐和待素材', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const parent = path.join(root, '工作室', '测试'), temp = fs.mkdtempSync(path.join(parent, '.Toonflow读回-'));
  const projectId = 'DEMOQ01', project = path.join(temp, '项目', projectId);
  const workspace = path.join(project, '交付', '隔离');
  const canvasId = '示例.json', nodeId = 'video';
  const requestPath = '文档/操作请求/读回.json';
  const run = (command, arguments_) => {
    const r = spawnSync(process.execPath, [path.join(temp, '工作室/入口/工作室.mjs'), ...command, '--项目', projectId, '--json', ...arguments_],
      { cwd: temp, encoding: 'utf8', windowsHide: true });
    assert.ok(r.stdout, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(r.status, report.成功 ? 0 : 1);
    return report.结果;
  };
  try {
    fs.cpSync(path.join(root, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
    for (const file of ['工作室/入口/工作室.mjs', '配置/提示词策略.json']) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    run(['接入', '初始化'], ['--名称', '纯离线画布读回']);
    fs.mkdirSync(workspace);
    const media = { a: 像素图([180, 34, 76]), b: 像素图([36, 87, 200]), c: '门锁扣好才切。' };
    for (const id of ['a', 'b']) fs.writeFileSync(path.join(workspace, id + '.png'), media[id]);
    const 交接文件 = '文档/操作请求/已选交接.md';
    const basis = '隔离同版交接。第一槽门锁未扣，第二槽门锁扣好，第三槽动作说明。';
    fs.writeFileSync(path.join(project, 交接文件), basis);
    const params = { model: '["fixture","video"]', mode: '["imageReference:3"]', duration: 6,
      ratio: '16:9', resolution: '720p', generateAudio: false, other: {} };
    const prompt = '先看{{ref 1}}，门钩转到{{ref 2}}的位置才切。照{{ref 3}}收尾。';
    const plan = { 工作区: '交付/隔离', 画布ID: canvasId, 节点ID: nodeId, 交接文件, 依据SHA256: hash(basis), 版本: '1.0.0',
      参数: params, 实用正文: prompt + '\n\n参考 3：\n' + media.c,
      引用: Object.entries(media).map(([id, bytes], i) => ({
        图签: '{{ref ' + (i + 1) + '}}', 源节点: id, 源端口: 'out', 目标端口: 'in',
        类型: id === 'c' ? 'STRING' : 'IMAGE', 版本: id + '@1.0.0', SHA256: hash(bytes)
      })) };
    const target = { directory: workspace, connectionId: 'fixture-connection', canvasId };
    const connected = { id: target.connectionId, state: { directory: workspace, canvasId } };
    const sources = plan.引用.map(r => ({ id: r.源节点, type: 'fixture-source',
      data: { handles: [{ id: 'out', type: 'source', dataType: r.类型 }], outputs: { out: {
        dataType: r.类型, value: r.类型 === 'STRING' ? media.c : { url: r.源节点 + '.png', mimeType: 'image/png' }
      } } } }));
    const normal = { toonflowCanvas: true, nodes: [...sources,
      { id: nodeId, type: 'remote-videoGenerationNode', data: { ...params, prompt: '较早的明文缓存',
        promptModel: [[{ type: 'Write', text: prompt }]],
        referenceOrder: { in: sources.map(n => encodeURIComponent(JSON.stringify([n.id, 'out']))) },
        handles: [{ id: 'in', type: 'target', dataType: 'IMAGE, VIDEO, AUDIO, STRING' }], outputs: {}
      } }], edges: sources.map(n => ({ id: n.id + '-edge', source: n.id, target: nodeId, sourceHandle: 'out', targetHandle: 'in' })) };
    const capture = saved => {
      const edgeArgs = { nodeIds: [nodeId], direction: 'incoming' };
      return { 连接: connected, 入边页: [{ target, args: edgeArgs,
        result: { canvasId, edges: saved.edges, hasMore: false, nextCursor: null } }],
      节点批次: [[{ target, args: { nodeIds: saved.nodes.map(n => n.id), fields: ['ports', 'data', 'outputs'] },
        result: { canvasId, nodes: saved.nodes.map(n => ({
          id: n.id, ports: n.data.handles, data: n.data, outputs: n.data.outputs, truncated: []
        })), hasMore: false, nextCursor: null } }]] };
    };
    function check(changeBoard = () => {}, changeReadback = () => {}, handoff = plan) {
      const saved = structuredClone(normal);
      changeBoard(saved);
      const readback = structuredClone(capture(saved));
      changeReadback(readback);
      const boardPath = path.join(workspace, canvasId);
      const boardBytes = JSON.stringify(saved);
      fs.writeFileSync(boardPath, boardBytes);
      fs.writeFileSync(path.join(project, requestPath), JSON.stringify({ 交接: handoff, 读回: readback }));
      const result = run(['质检', 'Toonflow读回'], ['--请求', requestPath]);
      assert.equal(fs.readFileSync(boardPath, 'utf8'), boardBytes);
      return result;
    }
    const normalResult = check();
    assert.equal(normalResult.结论, '待核交接');
    assert.equal(normalResult.保存内容, '与请求声明相符');
    assert.equal(normalResult.采用交接, undefined);
    const markdownMismatch = check(undefined, undefined, { ...plan, 版本: '9.9.9' });
    assert.equal(markdownMismatch.结论, '待核交接');
    assert.equal(markdownMismatch.交接声明版本, '9.9.9');
    assert.deepEqual(normalResult.来源.map(r => r.SHA256), plan.引用.map(r => r.SHA256));
    assert.equal(normalResult.可送, false);
    await t.test('只有交接文本、缺文件或无冻结依据时，只报告画布与请求一致', () => {
      const { 交接文件, 依据SHA256, ...onlyDeclaration } = plan;
      const missing = check(undefined, undefined, { ...plan, 交接文件: '文档/操作请求/缺件.json' });
      for (const result of [normalResult, missing, check(undefined, undefined, onlyDeclaration)]) {
        assert.equal(result.状态, 'blocked');
        assert.equal(result.结论, '待核交接');
        assert.equal(result.原因, '画布与请求一致，未核冻结稿。');
        assert.equal(result.采用交接, undefined);
      }
      assert.equal(missing.依据SHA256, undefined);
    });
    assert.match(check(b => b.nodes.at(-1).data.referenceOrder.in.reverse()).原因, /次序/u);
    const missing = check(b => b.edges.splice(1, 1));
    assert.match(missing.原因, /缺少必需槽/u);
    assert.equal(missing.图签, '{{ref 2}}');
    assert.match(check(b => b.edges[0].targetHandle = '首帧槽').原因, /端口/u);
    assert.match(check(b => b.edges[0].sourceHandle = '另一输出').原因, /来源端口/u);
    const paginate = readback => {
      const [first] = readback.入边页, next = 'fixture-cursor';
      readback.入边页 = [
        { ...first, result: { canvasId, edges: [], hasMore: true, nextCursor: next } },
        { ...first, args: { ...first.args, cursor: next } }
      ];
    };
    assert.equal(check(undefined, paginate).保存内容, '与请求声明相符');
    assert.equal(check(undefined, r => { paginate(r); r.入边页.pop(); }).结论, '待读回');
    const notRead = check(b => b.edges.pop(), r => delete r.节点批次[0][0].result.nodes.at(-1).outputs);
    assert.equal(notRead.结论, '待读回');
    assert.equal(check(undefined, r => r.节点批次[0][0].args.fields = ['data']).结论, '待读回');
    assert.equal(check(undefined, r => r.节点批次[0][0].result.nodes.at(-1).truncated = [{ path: ['data','prompt'], reason: 'text' }]).结论, '待读回');
    assert.equal(check(undefined, r => delete r.节点批次[0][0].result.nodes.at(-1).data.referenceOrder).结论, '待读回');
    assert.equal(check(b => delete b.nodes.at(-1).data.referenceOrder.in).结论, '待读回');
    assert.equal(check(undefined, r => r.入边页[0].result.edges.pop()).结论, '待读回');
    assert.equal(check(undefined, r => r.连接.state.canvasId = '另一个画布').结论, '待读回');
    assert.equal(check(b => b.nodes.at(-1).data.promptModel = [[{ type:'Custom', html:'<span>…</span>' }]]).结论, '待读回');
    const placeholder = check(b => delete b.nodes[1].data.outputs.out);
    assert.equal(placeholder.结论, '待素材');
    assert.equal(placeholder.图签, '{{ref 2}}');
    assert.match(check(b => b.nodes[2].data.outputs.out.value = '上游改稿了。').原因, /先前结论失效/u);
    for (const mark of ['@图片1', '{{ref 9}}']) {
      const text = media.c + ' ' + mark;
      const handoff = { ...plan, 实用正文: prompt + '\n\n参考 3：\n' + text,
        引用: plan.引用.map((ref, i) => i === 2 ? { ...ref, SHA256: hash(text) } : ref) };
      const bad = check(b => b.nodes[2].data.outputs.out.value = text, undefined, handoff);
      assert.equal(bad.结论, '不符');
      assert.deepEqual(bad.图签问题.map(x => [x.图签, x.来源, x.槽位, x.上游槽位]),
        [[mark, '上游正文 c/out', mark.startsWith('@') ? 1 : 9, 3]]);
    }
    const imageTag = (key, mark) => ({ type: 'Custom',
      html: '<span style="display: inline-block;"><span class="imageReference previewable" data-reference-id="' + key
        + '" data-value="' + mark + '">图签</span></span>' });
    const badKey = check(b => b.nodes.at(-1).data.promptModel[0].push(imageTag(encodeURIComponent('["missing","out"]'), '{{ref 1}}')));
    assert.deepEqual(badKey.图签问题.map(x => [x.图签, x.来源, x.槽位]), [['{{ref 1}}', '节点原生图签', null]]);
    const swappedTag = check(b => {
      const d = b.nodes.at(-1).data;
      d.promptModel[0].push(imageTag(d.referenceOrder.in[1], '{{ref 1}}'));
    });
    assert.deepEqual(swappedTag.图签问题.map(x => [x.图签, x.槽位]), [['{{ref 1}}', 2]]);

    const cliRequest = (op, data) => {
      fs.writeFileSync(path.join(project, requestPath), JSON.stringify(data));
      return run(op, ['--请求', requestPath]);
    };
    const version = '1.0.0';
    const register = (type, title) => cliRequest(['接入', '登记资产'], { 类型: type, 标题: title, 幂等键: title }).资产编号;
    const save = (id, type, data, refs, files = []) => cliRequest(['接入', '保存版本'], { 资产编号: id, 版本号: version, 文件: files,
      资产正文对象: { project_id: projectId, asset_id: id, version, type, data, refs } });
    const adopt = id => cliRequest(['质检', '采用'], { 资产编号: id, 版本号: version, 依据: '隔离夹具采用' });
    const a = register('MEDIA', '门锁未扣'), b = register('MEDIA', '门锁扣好');
    for (const [asset, file] of [[a, 'a.png'], [b, 'b.png']]) {
      save(asset, 'MEDIA', {}, [], [{ 相对路径: file, 来源相对路径: '交付/隔离/' + file }]);
      adopt(asset);
    }
    const shot = register('SHOT', '门锁视角'), inline = '先看{{ref 1}}，门钩转到{{ref 2}}的位置才切。';
    const shotText = '先看@图片A，门钩转到@图片B的位置才切。';
    const shotRefs = [{ asset_id: a, version, role: '门锁未扣', file: 'a.png', 输入标签: '@图片A' },
      { asset_id: b, version, role: '门锁扣好', file: 'b.png', 输入标签: '@图片B' }];
    const stored = save(shot, 'SHOT', { 提示词: shotText, 参数: { 目标时长秒: 6, 画幅比例: '16:9' } }, shotRefs);
    adopt(shot);
    const adopted = { ...plan, 交接文件: stored.相对路径, 依据SHA256: hash(fs.readFileSync(path.join(project, stored.相对路径))),
      实用正文: inline, 引用: plan.引用.slice(0, 2).map((ref, i) => ({ ...ref,
        版本: [a, b][i] + '@' + version, 职责: ['门锁未扣', '门锁扣好'][i] })) };
    const mediaOnly = saved => {
      saved.nodes.splice(2, 1);
      saved.edges.pop();
      const d = saved.nodes.at(-1).data;
      d.referenceOrder.in.pop();
      d.promptModel = [[{type: 'Write', text: '先看'}, imageTag(d.referenceOrder.in[0], '{{ref 1}}'),
        {type: 'Write', text: '，门钩转到'}, imageTag(d.referenceOrder.in[1], '{{ref 2}}'),
        {type: 'Write', text: '的位置才切。'}]];
    };
    await t.test('冻结稿、画布与请求一致时通过，两边同时改时长和画幅会列出两处差异', () => {
      const matched = check(mediaOnly, undefined, adopted);
      assert.equal(matched.状态, 'checked');
      assert.deepEqual(matched.采用交接, { 镜头: shot, 版本: version });
      const changedParams = { ...params, duration: 12, ratio: '9:16' };
      const drift = check(saved => {
        mediaOnly(saved);
        Object.assign(saved.nodes.at(-1).data, changedParams);
      }, undefined, { ...adopted, 参数: changedParams });
      assert.equal(drift.状态, 'blocked');
      assert.equal(drift.结论, '不符');
      assert.deepEqual(drift.参数差异, [
        { 字段: '目标时长秒', 冻结稿: 6, 画布与请求: 12 },
        { 字段: '画幅比例', 冻结稿: '16:9', 画布与请求: '9:16' }
      ]);
      assert.equal(hash(fs.readFileSync(path.join(project, stored.相对路径))), adopted.依据SHA256);
    });
    await t.test('已采用的旧稿缺画幅时保留待核状态', () => {
      const old = register('SHOT', '缺画幅的旧稿');
      const basis = save(old, 'SHOT', { 提示词: shotText, 参数: { 目标时长秒: 6 } }, shotRefs);
      adopt(old);
      const result = check(mediaOnly, undefined, { ...adopted, 交接文件: basis.相对路径,
        依据SHA256: hash(fs.readFileSync(path.join(project, basis.相对路径))) });
      assert.equal(result.状态, 'blocked');
      assert.equal(result.结论, '待核交接');
      assert.match(result.原因, /冻结稿缺少.*画幅比例/u);
    });
    const inlinePreview = saved => {
      mediaOnly(saved);
      const piece = saved.nodes.at(-1).data.promptModel[0][1];
      piece.html = piece.html.replace(/^<span style="display: inline-block;">(.*)<\/span>$/u, '$1')
        .replace('>图签<', '><img src="preview.png" alt="" draggable="false">图签<');
    };
    assert.equal(check(inlinePreview, undefined, adopted).结论, '保存读回相符');
    assert.match(check(mediaOnly, undefined, { ...adopted, 版本: '9.9.9' }).原因, /声明版本与当前采用/u);
    const wrongRole = { ...adopted, 引用: adopted.引用.map((ref, i) => i === 0 ? { ...ref, 职责: '错误职责' } : ref) };
    assert.match(check(mediaOnly, undefined, wrongRole).原因, /职责/u);
    const wrongVersion = { ...adopted, 引用: adopted.引用.map((ref, i) => i === 0 ? { ...ref, 版本: a + '@9.9.9' } : ref) };
    assert.equal(check(mediaOnly, undefined, wrongVersion).图签, '{{ref 1}}');
    const wrongOrder = { ...adopted, 引用: adopted.引用.slice().reverse()
      .map((ref, i) => ({ ...ref, 图签: '{{ref ' + (i + 1) + '}}' })) };
    const adoptedOrder = check(saved => {
      mediaOnly(saved);
      const d = saved.nodes.at(-1).data;
      d.referenceOrder.in.reverse();
      d.promptModel = [[{ type: 'Write', text: inline }]];
    }, undefined, wrongOrder);
    assert.match(adoptedOrder.原因, /顺序/u);
    await t.test('支持未生成 referenceOrder、新增入边未写入 referenceOrder.in 及 CRLF 冻结正文', () => {
      const noOrder = check(b => { delete b.nodes.at(-1).data.referenceOrder; });
      assert.equal(noOrder.保存内容, '与请求声明相符');
      const swappedEdgesNoOrder = check(b => {
        delete b.nodes.at(-1).data.referenceOrder;
        b.edges.reverse();
      });
      assert.match(swappedEdgesNoOrder.原因, /次序/u);
      const missingDataKey = check(
        b => { delete b.nodes.at(-1).data.referenceOrder; },
        r => { r.节点批次[0][0].args.dataKeys = ['model', 'mode', 'duration', 'ratio', 'resolution', 'generateAudio', 'other', 'prompt', 'promptModel']; }
      );
      assert.equal(missingDataKey.结论, '待读回');

      const partialOrderOk = check(b => { b.nodes.at(-1).data.referenceOrder.in.pop(); });
      assert.equal(partialOrderOk.保存内容, '与请求声明相符');
      const partialOrderMismatch = check(b => {
        const d = b.nodes.at(-1).data;
        d.referenceOrder.in = [d.referenceOrder.in[0]];
        b.edges = [b.edges[0], b.edges[2], b.edges[1]];
      });
      assert.match(partialOrderMismatch.原因, /次序/u);

      const crlfShot = register('SHOT', 'CRLF分行镜头');
      const crlfBasis = save(crlfShot, 'SHOT', { 提示词: '先看@图片A，\r\n门钩转到@图片B的位置才切。', 参数: { 目标时长秒: 6, 画幅比例: '16:9' } }, shotRefs);
      adopt(crlfShot);
      const crlfHandoff = { ...adopted,
        交接文件: crlfBasis.相对路径,
        依据SHA256: hash(fs.readFileSync(path.join(project, crlfBasis.相对路径))),
        实用正文: '先看{{ref 1}}，\n门钩转到{{ref 2}}的位置才切。' };
      const crlfMatched = check(saved => {
        mediaOnly(saved);
        saved.nodes.at(-1).data.promptModel = [
          [{ type: 'Write', text: '先看' }, imageTag(saved.nodes.at(-1).data.referenceOrder.in[0], '{{ref 1}}'), { type: 'Write', text: '，' }],
          [{ type: 'Write', text: '门钩转到' }, imageTag(saved.nodes.at(-1).data.referenceOrder.in[1], '{{ref 2}}'), { type: 'Write', text: '的位置才切。' }]
        ];
      }, undefined, crlfHandoff);
      assert.equal(crlfMatched.结论, '保存读回相符');
    });
    fs.writeFileSync(path.join(workspace, 'a.png'), 像素图([30, 70, 100]));
    const changed = check();
    assert.match(changed.原因, /先前结论失效/u);
    assert.equal(changed.图签, '{{ref 1}}');
  } finally {
    if (path.dirname(temp) === parent && path.basename(temp).startsWith('.Toonflow读回-'))
      fs.rmSync(temp, { recursive: true, force: true });
  }
});
