import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('显式项目从 TXT 和参考附件到采用版本、提示词和双包', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const base = path.join(root, '工作室', '测试');
  const temp = fs.mkdtempSync(path.join(base, '.制作链-'));
  const id = 'DEMO01', project = path.join(temp, '项目', id);
  try {
    fs.cpSync(path.join(root, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
    for (const file of ['工作室/入口/工作室.mjs','配置/提示词策略.json']) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }
    const cli = (cmd, args = [], expectError = false) => {
      const result = spawnSync(process.execPath, [path.join(temp, '工作室/入口/工作室.mjs'), ...cmd.split(' '), '--项目', id, '--json', ...args],
        { cwd: base, encoding: 'utf8' });
      if (expectError) { assert.notEqual(result.status, 0); return JSON.parse(result.stderr).错误; }
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout).结果;
    };
    const request = (cmd, data, fail) => {
      const req = '文档/操作请求/本次.json';
      fs.writeFileSync(path.join(project, req), JSON.stringify(data));
      return cli(cmd, ['--请求', req], fail);
    };
    cli('接入 初始化', ['--名称', '钟楼夜班']);
    fs.writeFileSync(path.join(project, '来源/待接入/钟.txt'), '题记\r\n第一章 夜班\r\n修钟人按住铃锤，听见隔壁的报时。\r\n第二章 天亮\r\n街灯熄了。');
    const input = { 来源相对路径: '来源/待接入/钟.txt', 幂等键: 'input' };
    const scan = request('接入 原文预演', input);
    assert.equal(scan.章节数, 2);
    const { 导入编号 } = request('接入 导入原文', input);
    assert.equal(request('接入 导入原文', input).幂等复用, true);
    const snapshotRoot = path.join(project, '冻结快照');
    fs.mkdirSync(snapshotRoot);
    const obstacle = path.join(snapshotRoot, id + '-CH-002');
    fs.writeFileSync(obstacle, '模拟第二章目标位置被既有文件占用');
    request('接入 建立章节', { 导入编号, 片段序号: [2,3] }, true);
    assert.deepEqual(cli('接入 状态').资产, []);
    assert.deepEqual(fs.readdirSync(path.join(snapshotRoot, id + '-CH-001/1.0.0')), []);
    fs.unlinkSync(obstacle);
    const [ch] = request('接入 建立章节', { 导入编号, 片段序号: [2] }).章节;
    assert.equal(cli('质检 章节正文', ['--资产', ch.资产编号, '--版本', ch.版本号]).原文SHA256, scan.原文SHA256);
    const adopt = (asset, version = '1.0.0') => request('质检 采用', { 资产编号: asset, 版本号: version, 依据: '本次虚构夹具的版本选择' });
    adopt(ch.资产编号);
    const register = (type, title) => request('接入 登记资产', { 幂等键: type, 类型: type, 标题: title }).资产编号;
    const media = register('MEDIA', '钟面参考'), shot = register('SHOT', '镜面外的响声');
    const image = '生产过程/制作准备/钟.png';
    fs.writeFileSync(path.join(project, image), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGPY8h8AAmoBtHh2bkwAAAAASUVORK5CYII=', 'base64'));
    const save = (asset, type, data, refs, files = [], version = '1.0.0') => request('接入 保存版本', {
      资产编号: asset, 版本号: version, 文件: files, 资产正文对象: {
        project_id: id, asset_id: asset, type, version, data, refs }
    });
    const images = [{ 相对路径: '钟.png', 来源相对路径: image }];
    save(media, 'MEDIA', {}, [], images);
    adopt(media);
    const select = { 资产编号: shot, 版本号: '1.0.0' };
    save(shot, 'SHOT', { 画面: '@图片A 的钟面停在零点。', 声音: '隔壁传来最后一声报时。' },
      [{ asset_id: ch.资产编号, version: ch.版本号 }, { asset_id: media, version: '1.0.0', role: '钟面', 输入标签: '@图片A' }]);
    assert.match(request('编译 预演', select, true), /当前采用/u);
    adopt(shot);
    const prompt = request('编译 提示词', select);
    assert.equal(fs.readFileSync(path.join(project, prompt.相对路径), 'utf8'), prompt.完整提示词);
    const plan = { 镜头: [select], 构建时间UTC: '2026-01-01T00:00:00Z' };
    const preview = request('编译 交付预演', plan);
    assert.deepEqual(fs.readdirSync(path.join(project, '交付')), []);
    const build = request('编译 双编译', plan);
    for (const item of preview.文件) {
      assert.equal(build.文件[item.文件].sha256, item.SHA256);
      assert.equal(fs.statSync(path.join(project, build.相对目录, item.文件)).size, item.字节);
    }
    const group = (type, title) => request('接入 登记资产', { 幂等键: title, 类型: type, 标题: title }).资产编号;
    const createGroup = (type, title) => {
      const asset = group(type, title);
      save(asset, type, {}, []);
      adopt(asset);
      return { asset_id: asset, version: '1.0.0' };
    };
    const eps = ['第一集', '第二集'].map(title => createGroup('EP', title));
    const seqs = ['第一段', '第二段'].map(title => createGroup('SC', title));
    const grouped = eps.map((episode, i) => {
      const asset = group('SHOT', '分组镜' + i);
      save(asset, 'SHOT', { 提示词: '钟声停住。' }, [episode, seqs[i]]);
      adopt(asset);
      return { 资产编号: asset, 版本号: '1.0.0' };
    });
    const extra = group('SHOT', '第一段补镜');
    save(extra, 'SHOT', { 提示词: '抬眼。' }, [eps[0], seqs[0]]);
    adopt(extra);
    const single = request('编译 Toonflow文件夹', { 镜头: [grouped[0], { 资产编号: extra, 版本号: '1.0.0' }] });
    assert.doesNotMatch(fs.readFileSync(path.join(project, single.相对目录, '交接.md'), 'utf8'), /归属/u);
    const crossed = request('编译 Toonflow文件夹', { 镜头: grouped });
    const guide = fs.readFileSync(path.join(project, crossed.相对目录, '交接.md'), 'utf8');
    for (const [i, episode] of eps.entries()) assert.ok(guide.includes('归属　集 ' + episode.asset_id + '@1.0.0 · 段 ' + seqs[i].asset_id + '@1.0.0'));
    const pair = request('编译 双编译', { ...plan, 镜头: grouped });
    for (const filename of ['画布压缩包.zip', '接口任务包.zip'])
      assert.ok(fs.readFileSync(path.join(project, pair.相对目录, filename)).includes(Buffer.from('"归属": {')));
    for (const mark of ['{{ref 9}}', '{{ref 1}', '@图片9', '@[node:foo]', '@[node:未完成']) {
      const asset = group('SHOT', '图签错例' + mark);
      save(asset, 'SHOT', { 提示词: '参考 ' + mark + '。' }, []);
      adopt(asset);
      const bad = request('编译 交付预演', { ...plan, 镜头: [{ 资产编号: asset, 版本号: '1.0.0' }] }, true);
      for (const token of [asset, mark, '无对应槽']) assert.ok(bad.includes(token));
      const folder = request('编译 Toonflow文件夹', { 镜头: [select, { 资产编号: asset, 版本号: '1.0.0' }] }, true);
      for (const token of [asset, mark, '第 1 行']) assert.ok(folder.includes(token), folder);
    }
    const folderShot = (text, refs) => {
      const asset = group('SHOT', text);
      save(asset, 'SHOT', { 提示词: text }, refs);
      adopt(asset);
      return { 资产编号: asset, 版本号: '1.0.0' };
    };
    const ref = { asset_id: media, version: '1.0.0', role: '钟面', file: '钟.png' };
    await t.test('文件夹接受零参考稿、绑定的交付标签和当前槽序可解析的原生图签', () => {
      const text = '钟声响起。\n看{{ref 1}}。';
      const native = folderShot(text, [ref]);
      const folder = request('编译 Toonflow文件夹', { 镜头: [grouped[0], select, native] });
      assert.equal(fs.readFileSync(path.join(project, folder.相对目录, '镜头/03-' + native.资产编号 + '.md'), 'utf8'), text);
      const exported = path.join(project, folder.相对目录, '参考', media, '1.0.0', '钟.png');
      assert.deepEqual(fs.readFileSync(exported), fs.readFileSync(path.join(project, image)));
    });
    await t.test('有附件时仍拦下越界原生图签和旧画布标签，错误定位到镜头和行', () => {
      for (const mark of ['{{ref 2}}', '@[node:old]']) {
        const shot = folderShot('钟声响起。\n看' + mark + '。', [ref]);
        const error = request('编译 Toonflow文件夹', { 镜头: [shot] }, true);
        for (const token of [shot.资产编号, '第 2 行', mark]) assert.ok(error.includes(token), error);
      }
    });
    await t.test('截断 PNG 在整批发布前报出文件名，显式与自动标签都受检', () => {
      const brokenFile = '来源/待接入/截断.png';
      fs.writeFileSync(path.join(project, brokenFile), fs.readFileSync(path.join(project, image)).subarray(0, 33));
      const media = group('MEDIA', '只有 IHDR 的图片');
      save(media, 'MEDIA', {}, [], [{ 相对路径: '截断.png', 来源相对路径: brokenFile }]);
      adopt(media);
      const output = path.join(project, '交付/Toonflow'), before = fs.readdirSync(output);
      for (const label of [undefined, '@图片A']) {
        const shot = folderShot('看' + (label ?? '@图片1') + '的钟面。', [
          { asset_id: media, version: '1.0.0', role: '钟面', file: '截断.png', 输入标签: label }
        ]);
        const error = request('编译 Toonflow文件夹', { 镜头: [select, shot] }, true);
        assert.match(error, /截断\.png.*PNG 截断/u);
        assert.deepEqual(fs.readdirSync(output), before);
      }
    });
    save(media, 'MEDIA', {}, [], images, '1.0.1');
    adopt(media, '1.0.1');
    assert.match(request('编译 交付预演', plan, true), /当前采用/u);
    assert.match(cli('接入 保存版本', ['--请求', '../别的项目.json'], true), /相对路径/u);
  } finally {
    if (path.dirname(temp) === base && path.basename(temp).startsWith('.制作链-')) fs.rmSync(temp, { recursive: true, force: true });
  }
});
