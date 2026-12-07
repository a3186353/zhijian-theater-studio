import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('显式项目从 TXT 和参考附件到登记与采用版本', async () => {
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
    for (const sub of ['制作资料/剧本', '制作资料/剧情与设定/角色', '制作资料/视觉底座', '制作资料/声音', '交付/OpenFilm工程', '交付/定稿成片', '任务记录']) {
      assert.ok(fs.existsSync(path.join(project, sub)), `初始化应创建标准子目录: ${sub}`);
    }
    const readmeFile = path.join(project, 'README.md');
    const supplementFile = path.join(project, `制作资料/${id}专属制作补充.md`);
    assert.ok(fs.readFileSync(readmeFile, 'utf8').includes('钟楼夜班'));
    assert.ok(fs.readFileSync(supplementFile, 'utf8').includes(`${id}《钟楼夜班》专属制作补充`));
    fs.appendFileSync(readmeFile, '\n<!-- custom-keep -->\n');
    cli('接入 初始化', ['--名称', '钟楼夜班']);
    assert.ok(fs.readFileSync(readmeFile, 'utf8').includes('<!-- custom-keep -->'), '重复初始化不得覆盖已有项目首页');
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
    const media = register('MEDIA', '钟面参考');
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
    const readback = cli('接入 读取版本', ['--资产', media, '--版本', '1.0.0']);
    assert.equal(readback.资产正文对象.asset_id, media);
    assert.ok(readback.文件['钟.png']?.sha256);
    assert.match(cli('接入 保存版本', ['--请求', '../别的项目.json'], true), /相对路径/u);
    assert.match(cli('接入 导入原文', [], true), /需要 --请求/u);
    assert.match(request('后期 编译', { 工程: '交付/OpenFilm工程/x', 幂等键: 'unused' }, true), /该动作不接受请求字段：幂等键/u);
  } finally {
    if (path.dirname(temp) === base && path.basename(temp).startsWith('.制作链-')) fs.rmSync(temp, { recursive: true, force: true });
  }
});
