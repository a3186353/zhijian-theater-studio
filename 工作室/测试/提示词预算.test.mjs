import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { 统计提示词分段预算, 格式化分段超限明细 } from '../源码/镜头正文.mjs';
import { 编译双包 } from '../源码/交付/双编译.mjs';

function makeSlotPrompt(slotCount, charsPerSlot) {
  const slots = [];
  for (let i = 1; i <= slotCount; i++) {
    const header = `【${String(i - 1).padStart(2, '0')}.0–${String(i).padStart(2, '0')}.0 秒｜动作槽${i}】`;
    const body = `固定机位跟拍${i}号位人物侧身抬手取物，@图片1 提供服装轮廓参考，声源在画面右侧落下。`.padEnd(charsPerSlot - header.length, '细');
    slots.push(header + body);
  }
  return slots.join('\n');
}

test('13-16 槽位提示词超 5000 字时报错列出每段长度及超限，重写压至 4500 以内后通过', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const base = path.join(root, '工作室', '测试');
  const temp = fs.mkdtempSync(path.join(base, '.预算测试-'));
  const id = 'BUDGET01', project = path.join(temp, '项目', id);
  try {
    fs.cpSync(path.join(root, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
    for (const file of ['工作室/入口/工作室.mjs', '配置/提示词策略.json']) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    const cli = (cmd, args = [], expectError = false) => {
      const res = spawnSync(process.execPath, [path.join(temp, '工作室/入口/工作室.mjs'), ...cmd.split(' '), '--项目', id, '--json', ...args],
        { cwd: base, encoding: 'utf8' });
      if (expectError) {
        assert.notEqual(res.status, 0);
        return JSON.parse(res.stderr).错误;
      }
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout).结果;
    };
    const req = (cmd, data, fail = false) => {
      const p = '文档/操作请求/本次.json';
      fs.writeFileSync(path.join(project, p), JSON.stringify(data));
      return cli(cmd, ['--请求', p], fail);
    };

    cli('接入 初始化', ['--名称', '提示词预算测试']);
    const imageRel = '生产过程/制作准备/角色参考.png';
    fs.writeFileSync(path.join(project, imageRel), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=', 'base64'));
    const mediaId = req('接入 登记资产', { 幂等键: 'm1', 类型: 'MEDIA', 标题: '主角母版' }).资产编号;
    req('接入 保存版本', {
      资产编号: mediaId, 版本号: '1.0.0', 文件: [{ 相对路径: '角.png', 来源相对路径: imageRel }],
      资产正文对象: { project_id: id, asset_id: mediaId, type: 'MEDIA', version: '1.0.0', data: {}, refs: [] },
    });
    req('质检 采用', { 资产编号: mediaId, 版本号: '1.0.0', 依据: '测试' });

    const validParams = { 模型: 'seedance-2.5', 输入模式: '普通参考', 画幅比例: '16:9', 清晰度: '1080p', 目标时长秒: 30, 提交状态: '已核未提交', 提交依据: '测试' };
    // 构造一个原本 15 槽位会超 5000 字的提示词（约 15 * 355 ≈ 5339 字）
    const overPrompt = makeSlotPrompt(15, 355);
    assert.ok(overPrompt.length > 5000);
    const directReport = 统计提示词分段预算(overPrompt, { 目标长度上限: 4500, 本地长度上限: 5000 });
    assert.equal(directReport.状态, 'blocked');
    assert.equal(directReport.分段数, 15);
    const formatted = 格式化分段超限明细(directReport, '测试正文');
    for (let i = 1; i <= 15; i++) {
      assert.ok(formatted.includes(`[${i}] 【${String(i - 1).padStart(2, '0')}.0`), '未列出槽位 ' + i);
      assert.ok(formatted.includes('超目标 +') && formatted.includes('超均分线 +'), '未列出该段超限数字');
    }

    const shotOver = req('接入 登记资产', { 幂等键: 's_over', 类型: 'SHOT', 标题: '15槽超限段' }).资产编号;
    req('接入 保存版本', {
      资产编号: shotOver, 版本号: '1.0.0',
      资产正文对象: {
        project_id: id, asset_id: shotOver, type: 'SHOT', version: '1.0.0',
        data: { 提示词: overPrompt, 参数: validParams },
        refs: [{ asset_id: mediaId, version: '1.0.0', role: '主角服装', file: '角.png', 输入标签: '@图片1' }],
      },
    });
    req('质检 采用', { 资产编号: shotOver, 版本号: '1.0.0', 依据: '测试' });

    // 编译 提示词 与 Toonflow文件夹 都必须在报错里列出全部 15 段各自长度与超限额
    const errPrompt = req('编译 提示词', { 资产编号: shotOver, 版本号: '1.0.0' }, true);
    assert.ok(errPrompt.includes('共 15 段') && errPrompt.includes('[15]') && errPrompt.includes('超均分线 +'), errPrompt);
    const errFolder = req('编译 Toonflow文件夹', { 镜头: [{ 资产编号: shotOver, 版本号: '1.0.0' }] }, true);
    assert.ok(errFolder.includes('共 15 段') && errFolder.includes('[15]') && errFolder.includes('超目标 +'), errFolder);

    // 验证双编译展开节点标签后若超 5000 字，原因字段同样报出每段明细而非只报总数
    const nearLimitPrompt = makeSlotPrompt(15, 318);
    const shotExpandedOver = req('接入 登记资产', { 幂等键: 's_exp', 类型: 'SHOT', 标题: '节点展开超限段' }).资产编号;
    req('接入 保存版本', {
      资产编号: shotExpandedOver, 版本号: '1.0.0',
      资产正文对象: {
        project_id: id, asset_id: shotExpandedOver, type: 'SHOT', version: '1.0.0',
        data: { 提示词: nearLimitPrompt, 参数: validParams },
        refs: [{ asset_id: mediaId, version: '1.0.0', role: '主角服装', file: '角.png', 输入标签: '@图片1' }],
      },
    });
    req('质检 采用', { 资产编号: shotExpandedOver, 版本号: '1.0.0', 依据: '测试节点展开超限' });
    const fakeRefPath = path.join(project, imageRel);
    const fakeBuf = fs.readFileSync(fakeRefPath);
    const fakeSha = (await import('node:crypto')).createHash('sha256').update(fakeBuf).digest('hex');
    const dualBlocked = 编译双包({
      项目编号: id, 项目UUID: '00000000-0000-4000-8000-000000000001', 构建时间UTC: '2026-11-26T00:00:00Z',
      镜头: [{
        资产编号: shotExpandedOver, 版本号: '1.0.0', 清单SHA256: 'a'.repeat(64),
        正文: nearLimitPrompt, 参数: validParams,
        参考: [{ 资产编号: mediaId, 版本号: '1.0.0', 相对路径: '角.png', 职责: '主角服装', 输入标签: '@图片1', SHA256: fakeSha, 字节: fakeBuf.length, 来源绝对路径: fakeRefPath }],
      }],
    });
    const zipText = Buffer.concat([...dualBlocked.文件[1].内容]).toString('utf8');
    assert.ok(zipText.includes('共 15 段') && zipText.includes('[15]') && zipText.includes('超目标 +'), '双编译超限原因缺少分段明细');

    // 重写压缩到 15 槽位 ≤ 4500 字（约 15 * 260 ≈ 3914 字，展开 @[node:...] 后仍 < 4500）后应通过全部编译
    const slimPrompt = makeSlotPrompt(15, 260);
    assert.ok(slimPrompt.length <= 4500);
    req('接入 保存版本', {
      资产编号: shotOver, 版本号: '1.0.1',
      资产正文对象: {
        project_id: id, asset_id: shotOver, type: 'SHOT', version: '1.0.1',
        data: { 提示词: slimPrompt, 参数: validParams },
        refs: [{ asset_id: mediaId, version: '1.0.0', role: '主角服装', file: '角.png', 输入标签: '@图片1' }],
      },
    });
    req('质检 采用', { 资产编号: shotOver, 版本号: '1.0.1', 依据: '压至4500以内' });
    const compiled = req('编译 提示词', { 资产编号: shotOver, 版本号: '1.0.1' });
    assert.equal(compiled.状态, 'ready');
    assert.equal(compiled.达标, true);
    assert.ok(compiled.长度.正文UTF16 <= 4500);
    assert.equal(compiled.分段数, 15);
    req('编译 Toonflow文件夹', { 镜头: [{ 资产编号: shotOver, 版本号: '1.0.1' }] });
    req('编译 双编译', { 镜头: [{ 资产编号: shotOver, 版本号: '1.0.1' }], 构建时间UTC: '2026-11-26T00:00:00Z' });
  } finally {
    if (path.dirname(temp) === base && path.basename(temp).startsWith('.预算测试-')) {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
});
