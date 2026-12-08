import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('分章导出、批量建章、编剧备稿包防剧透切片与设定同步入库', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const base = path.join(root, '工作室', '测试');
  const temp = fs.mkdtempSync(path.join(base, '.分章备稿-'));
  const id = 'PACK01';
  const project = path.join(temp, '项目', id);

  try {
    fs.cpSync(path.join(root, '工作室/源码'), path.join(temp, '工作室/源码'), { recursive: true });
    fs.cpSync(path.join(root, '.agents/skills/comic-studio'), path.join(temp, '.agents/skills/comic-studio'), { recursive: true });
    for (const file of ['工作室/入口/工作室.mjs', '配置/提示词策略.json', '工作室/资料来源/快节奏漫剧改编与提示词正反样板.md']) {
      fs.mkdirSync(path.dirname(path.join(temp, file)), { recursive: true });
      fs.copyFileSync(path.join(root, file), path.join(temp, file));
    }

    const cli = (cmd, args = []) => {
      const result = spawnSync(
        process.execPath,
        [path.join(temp, '工作室/入口/工作室.mjs'), ...cmd.split(' '), '--项目', id, '--json', ...args],
        { cwd: base, encoding: 'utf8' },
      );
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return JSON.parse(result.stdout).结果;
    };

    const request = (cmd, data) => {
      const req = '文档/操作请求/本次.json';
      fs.writeFileSync(path.join(project, req), JSON.stringify(data));
      return cli(cmd, ['--请求', req]);
    };

    cli('接入 初始化', ['--名称', '分章备稿测试']);

    const ch1Raw = '第1章 起步\n林野拿着旧铁勺站在风雪里。\n';
    const ch2Raw = '第2章 入洞\n林野与阿青在山洞里生起火堆。\n';
    const ch3Raw = '第3章 远行\n远方大妖在第十章才会登场。\n';
    const ch4Raw = '第4章 遇险\n遇险伏笔。\n';
    const ch5Raw = '第5章 破局\n破局伏笔。\n';
    const ch6Raw = '第6章 远期巨兽\n第六章的绝密巨兽。\n';
    const fullNovel = `序言\n${ch1Raw}${ch2Raw}${ch3Raw}${ch4Raw}${ch5Raw}${ch6Raw}`;
    fs.writeFileSync(path.join(project, '来源/待接入/测试小说.txt'), fullNovel, 'utf8');

    const { 导入编号 } = request('接入 导入原文', {
      来源相对路径: '来源/待接入/测试小说.txt',
      模式: '自动',
      幂等键: 'novel-1',
    });

    // 1. 批量按章节范围建立 CH 并自动采用，且重复执行幂等
    const batch1 = request('接入 建立章节', {
      导入编号,
      章节范围: '1-6',
      自动采用: true,
      幂等键: 'batch-1-6',
    });
    assert.equal(batch1.章节.length, 6);
    assert.ok(batch1.章节.every(c => c.已采用 === true));
    const batchRetry = request('接入 建立章节', {
      导入编号,
      章节范围: '1-6',
      自动采用: true,
      幂等键: 'batch-1-6',
    });
    assert.equal(batchRetry.幂等复用, true);

    // 2. 导出分章并验证每章正文与原稿字节 SHA-256 100% 匹配
    const exported = cli('接入 导出分章');
    assert.equal(exported.章节数, 6);
    assert.equal(exported.已建CH数, 6);
    assert.ok(fs.existsSync(path.join(project, exported.目录文件)));

    const expectedBodies = [ch1Raw, ch2Raw, ch3Raw, ch4Raw, ch5Raw, ch6Raw];
    for (let i = 0; i < expectedBodies.length; i++) {
      const chFile = path.join(project, `制作资料/原著分章/正文/Ch00${i + 1}.md`);
      const text = fs.readFileSync(chFile, 'utf8');
      const marker = '<!-- ORIGINAL_BODY_START -->\n';
      const bodyPart = text.slice(text.indexOf(marker) + marker.length);
      assert.equal(sha256(Buffer.from(bodyPart, 'utf8')), sha256(Buffer.from(expectedBodies[i], 'utf8')));
    }

    // 3. 准备索引卡、WORLD、PROP、STATE、PLOT 及角色静态卡
    const settingDir = path.join(project, '制作资料/剧情与设定');
    const roleDir = path.join(settingDir, '角色');
    fs.mkdirSync(roleDir, { recursive: true });

    fs.writeFileSync(
      path.join(project, '制作资料/原著分章/索引卡/卷01_Ch001-006.md'),
      [
        '# 卷01',
        '',
        '### 第1章 起步（L2–L3）',
        '- 核心事件：林野起步。',
        '### 第2章 入洞（L4–L5）',
        '- 核心事件：林野与阿青生火。',
        '### 第3章 远行（L6–L7）',
        '- 核心事件：伏笔过渡。',
        '### 第4章 遇险（L8–L9）',
        '- 核心事件：前瞻遇险。',
        '### 第5章 破局（L10–L11）',
        '- 核心事件：前瞻破局。',
        '### 第6章 远期巨兽（L12–L13）',
        '- 核心事件：不可剧透的远期巨兽绝密内容。',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则.md'),
      '# 世界规则\n\n| 时点 | 生效规则与限制 |\n| --- | --- |\n| 第1—5章 | 零点上传 |\n| 第6章 | 解锁全天直播 |\n| 第40章 | 外星文明降临 |\n\n能力：基础识别第1章取得。超凡一击第48章取得。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PROP_道具台账.md'),
      '# 道具\n\n| 编号 | 名称 | 首次出现章 | 说明 |\n| --- | --- | :---: | --- |\n| P1 | 旧铁勺 | 第1章 | 初始道具 |\n| P2 | 后期合金枪 | 第40章 | 后期武器 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'LOC_场景台账.md'),
      '# 场景台账\n\n| 编号 | 场景 / 营地阶段 | 首次出现章 | 说明 |\n| --- | --- | :---: | --- |\n| L1 | 初始风雪林地 | 第1章 | 开局场景 |\n| L2 | 第十章后期大湖木屋 | 第10章 | 后期营地 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'STATE-001_状态.md'),
      '# 状态\n\n| 集 | 入 | 出 | 集末外观与道具结余 |\n| --- | --- | --- | --- |\n| **第 1 集** | 开篇 | 入林 | 旧铁勺在手 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_主线.md'),
      '# 主线\n\n| 编号 | 原著章节与高潮 | 已有资产 | 待定调 |\n| --- | --- | --- | --- |\n| **1** | **第 2 章《山洞生火》** | 无 | 写实还是爽燃 |\n',
      'utf8',
    );

    fs.writeFileSync(path.join(roleDir, '01_林野.md'), '---\nname: "林野"\n---\n# 林野｜静态卡\n> 统一归口 [STATE-001](../STATE-001.md)\n\n| 字段 | 内容 |\n| --- | --- |\n| **身份定位** | 男主（参见 [主线](../PLOT-001_主线.md#主线)）；Ch31获得折叠堡垒绝密能力。 |\n', 'utf8');
    fs.writeFileSync(path.join(roleDir, '02_阿青.md'), '# 阿青｜静态卡\n女二。', 'utf8');
    fs.writeFileSync(path.join(roleDir, '03_反派大妖.md'), '# 反派大妖｜静态卡\n第10章出场。', 'utf8');

    // 显式首次登记采用设定入库（已移除磁盘回退与按文件名猜最新版）
    request('接入 同步设定', {
      幂等键: 'sync-settings-init',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: '初版采用' },
        { 类型: 'PROP', 标题: '道具台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PROP_道具台账.md', 采用: true, 依据: '初版采用' },
        { 类型: 'LOC', 标题: '场景台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/LOC_场景台账.md', 采用: true, 依据: '初版采用' },
        { 类型: 'STATE', 标题: '状态台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_状态.md', 采用: true, 依据: '初版采用' },
        { 类型: 'PLOT', 标题: '剧情主线', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PLOT-001_主线.md', 采用: true, 依据: '初版采用' },
      ],
    });

    // 4. 运行 编剧 备稿包：目标第2章（同时验证 --输出 时 stdout 不回传全文）
    const pack = cli('编剧 备稿包', ['--章', '2', '--上集', 'EP01', '--输出', '生产过程/制作准备/EP2备稿.md']);
    assert.deepEqual(pack.目标章节, [2]);
    assert.equal(pack.备稿正文, undefined);
    assert.deepEqual(pack.命中角色, ['林野', '阿青']);
    assert.ok(pack.已屏蔽后期规则章.includes('第6章'));
    assert.ok(pack.已屏蔽后期规则章.includes('第40章'));
    assert.ok(pack.命中高潮预警.some(w => w.includes('第 2 章')));

    const packMd = fs.readFileSync(path.join(project, '生产过程/制作准备/EP2备稿.md'), 'utf8');
    assert.match(packMd, /^## 【必看预警】命中「先问后写」关键高潮\/大场面$/m);
    assert.match(packMd, /^> - 须主动提请用户定调：写实还是爽燃$/m);
    assert.match(packMd, /零点上传/);
    assert.match(packMd, /基础识别第1章取得/);
    assert.doesNotMatch(packMd, /超凡一击第48章取得/);
    assert.doesNotMatch(packMd, /解锁全天直播/);
    assert.doesNotMatch(packMd, /外星文明降临/);
    assert.match(packMd, /旧铁勺/);
    assert.doesNotMatch(packMd, /后期合金枪/);
    assert.match(packMd, /初始风雪林地/);
    assert.doesNotMatch(packMd, /第十章后期大湖木屋/);
    assert.match(packMd, /已自动屏蔽未出场后期场景\/营地阶段（>2章）：共 1 项（自第10章起）/);
    assert.doesNotMatch(packMd, /反派大妖｜静态卡/);
    // 卷卡窗口裁剪（maxCh=2 => 仅保留至第4章含2章防撞车前瞻，第5/6章应被折叠）
    assert.match(packMd, /### 第4章 遇险（L8–L9）【下集衔接防撞车预警：严禁提前写出或透支道具】/);
    assert.doesNotMatch(packMd, /不可剧透的远期巨兽绝密内容/);
    assert.match(packMd, /已自动折叠远期章节索引（>第 4 章）：共 2 章/);
    // 目标章正文带真实原著行号，角色卡无 frontmatter/双层加粗破损
    assert.match(packMd, /\[L4\] 第2章 入洞/);
    assert.match(packMd, /\[L5\] 林野与阿青在山洞里生起火堆。/);
    assert.doesNotMatch(packMd, /\*\*\[\*\*1\*\*/);
    assert.doesNotMatch(packMd, /STATE-001\)\r?\n/);
    assert.match(packMd, /\[主线\]\(\.\.\/\.\.\/制作资料\/剧情与设定\/PLOT-001_主线\.md#主线\)/, '备稿包拼接后应自动将设定内相对链接重写为相对输出目录的路径');
    assert.doesNotMatch(packMd, /折叠堡垒绝密能力/, '角色卡内超过maxCh的后期剧透必须被屏蔽');
    assert.match(packMd, /仅供下集衔接防撞车/);
    // 未命中 --上集 时严禁静默兜底最后一行并直接硬阻断出包
    const missRes = spawnSync(
      process.execPath,
      [path.join(temp, '工作室/入口/工作室.mjs'), '编剧', '备稿包', '--项目', id, '--json', '--章', '2', '--上集', 'EP99'],
      { cwd: base, encoding: 'utf8' },
    );
    assert.equal(missRes.status, 1, '非首集未精确命中上集必须以退出码 1 硬阻断');
    assert.match(missRes.stderr || missRes.stdout, /已拒绝静默兜底最后一行/);

    // 5. 验证 PLOT-001 多版本去重、第 3 列章节高潮识别，以及 WORLD-001 表格/样例 [第N章] 防剧透
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则.md'),
      [
        '# 世界规则',
        '',
        '| 时点 | 生效规则与限制 |',
        '| --- | --- |',
        '| 第1—5章 | 零点上传 |',
        '| 第6章 | 解锁全天直播 |',
        '| 第40章 | 外星文明降临 |',
        '',
        '| 账本项 | 明细 |',
        '| --- | --- |',
        '| 前期账本 | 第1章初始 0 分；第12章大后期 9999 分 |',
        '',
        '- 样例（风翼鹰 [第12章]）：高危目标 310kg 绝密数值。',
        '能力：基础识别第1章取得。超凡一击第48章取得。',
      ].join('\n'),
      'utf8',
    );
    fs.rmSync(path.join(settingDir, 'PLOT-001_主线.md'));
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_剧情主线_1.0.0.md'),
      '# 主线 v1\n\n| 编号 | 原著章节与高潮 | 已有资产 | 待定调 |\n| --- | --- | --- | --- |\n| **OLD** | **第 2 章《旧版山洞》** | 旧asset | 旧定调 |\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'PLOT-001_剧情主线_2.0.0.md'),
      [
        '# 主线 v2',
        '',
        '| 编号 | 对应集数锚点 | 原著章节与高潮 / 大场面 | 已有资产基础 | 须主动提请主人定调的问题 |',
        '| --- | --- | --- | --- | --- |',
        '| **NEW2** | **EP02** | **第 2 章《新版五列山洞高潮》** | 无 | 灯色待定；**【场景裁定】** 使用原山洞 |',
        '| **Q2** | **EP02** | **第 2 章《山洞反打》** | 无 | **【最终裁定】** 保留山洞，洞外是否下雨？ |',
        '| **Q2B** | **EP02** | **第 2 章《山洞灯效》** | 无 | **【场景已定调】** 使用原山洞；灯色待定。 |',
        '| **LOCK4** | **EP04** | **第 4 章《营地转折》** | 无 | **【雨夜方案裁定】** 保留窗光与台词「谁在门外？」。 |',
      ].join('\n'),
      'utf8',
    );
    // 清理未采用旧文件并显式推进 WORLD 1.1.0 与 PLOT 2.0.0
    fs.rmSync(path.join(settingDir, 'PLOT-001_剧情主线_1.0.0.md'));
    request('接入 同步设定', {
      幂等键: 'sync-settings-v2',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.1.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: '规则补充v1.1' },
        { 类型: 'PLOT', 标题: '剧情主线', 版本号: '2.0.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/PLOT-001_剧情主线_2.0.0.md', 采用: true, 依据: '主线升级v2' },
      ],
    });
    const packV2 = cli('编剧 备稿包', ['--章', '2', '--上集', 'EP01', '--输出', '生产过程/制作准备/EP2备稿V2.md']);
    assert.ok(packV2.命中高潮预警.some(w => w.includes('新版五列山洞高潮') && w.includes('EP02')));
    assert.ok(!packV2.命中高潮预警.some(w => w.includes('旧版山洞')));
    const packV2Md = fs.readFileSync(path.join(project, '生产过程/制作准备/EP2备稿V2.md'), 'utf8');
    assert.match(packV2Md, /^## 【必看预警】命中「先问后写」关键高潮\/大场面$/m);
    const mixedLabel = '> - 部分已裁定／其余待定调（已裁定项直接执行，未裁定项须提请用户定调）：';
    assert.ok(packV2Md.split('\n').includes(mixedLabel + '灯色待定；**【场景裁定】** 使用原山洞'));
    assert.ok(packV2Md.split('\n').includes(mixedLabel + '**【最终裁定】** 保留山洞，洞外是否下雨？'));
    assert.ok(packV2Md.split('\n').includes(mixedLabel + '**【场景已定调】** 使用原山洞；灯色待定。'));
    assert.doesNotMatch(packV2Md, /高危目标 310kg/);
    assert.doesNotMatch(packV2Md, /第12章大后期 9999 分/);
    assert.match(packV2Md, /第1章初始 0 分/);

    // 6. 测试 接入 同步设定 批量登记/保存/采用 + 幂等跳过
    const syncReq = {
      幂等键: 'sync-settings-1',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.1.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: '测试采用' },
        { 类型: 'PROP', 标题: '道具台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/PROP_道具台账.md', 采用: true, 依据: '测试采用' },
        { 类型: 'LOC', 标题: '场景台账', 版本号: '1.0.0', 文件: '制作资料/剧情与设定/LOC_场景台账.md', 采用: true, 依据: '测试采用' },
      ],
    };
    const syncRes1 = request('接入 同步设定', syncReq);
    assert.equal(syncRes1.处理条数, 3);
    assert.equal(syncRes1.明细[0].采用状态, '已采用(幂等)');
    assert.equal(syncRes1.明细[2].采用状态, '已采用(幂等)');
    // 换新幂等键再跑同一文件内容，应触发版本内容级幂等跳过
    const syncRes2 = request('接入 同步设定', { ...syncReq, 幂等键: 'sync-settings-2' });
    assert.equal(syncRes2.明细[0].保存状态, '幂等跳过');
    assert.equal(syncRes2.明细[0].采用状态, '已采用(幂等)');
    assert.equal(syncRes2.明细[2].保存状态, '幂等跳过');
    assert.equal(syncRes2.明细[2].采用状态, '已采用(幂等)');

    // 7. 测试模型无关的 编剧 试写输入（默认与 专属约束: true）
    const trialDefault = request('编剧 试写输入', {
      模型: 'gemini-4-carbon',
      选段: '制作资料/原著分章/正文/Ch001.md',
    });
    assert.equal(trialDefault.模型, 'gemini-4-carbon');
    assert.match(trialDefault.编剧指令, /S1–S3|S1\s*纯水[\s\S]*S3/u);
    assert.match(trialDefault.编剧指令, /快节奏漫剧改编/);
    assert.match(trialDefault.编剧指令, /PACK01《分章备稿测试》专属制作补充/);
    assert.doesNotMatch(trialDefault.编剧指令, /遮蔽上帝视角核知情/);
    assert.doesNotMatch(trialDefault.创作输入, /ORIGINAL_BODY_START|^---/u);
    assert.match(trialDefault.创作输入, /林野拿着旧铁勺站在风雪里/);

    const trialDeep = request('编剧 试写输入', {
      模型: 'gemini-4-carbon',
      选段: '制作资料/原著分章/正文/Ch001.md',
      专属约束: true,
    });
    assert.equal(trialDeep.模型, 'gemini-4-carbon');
    assert.match(trialDeep.编剧指令, /遮蔽上帝视角核知情/);

    // 8. 编剧 备稿包：原著节点阶段表、T3保留与“主持”触发角色卡
    fs.writeFileSync(
      path.join(settingDir, 'WORLD-001_规则.md'),
      [
        '# 世界规则',
        '',
        '| 原著节点 | 生效规则与限制 |',
        '| --- | --- |',
        '| Ch001–Ch004 | 保留 T3 规则条款，禁用 480p 渲染。 |',
        '| Ch005–Ch006 | 第五章后期禁止泄漏条目。 |',
        '',
        '- 同句分叉限制：T3规则已生效但 Ch006 的远期机密不能剧透，其余照旧。',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(roleDir, '05_高菁菁.md'),
      '---\nname: 高菁菁\naliases: ["主持", "女主持"]\n---\n# 高菁菁\n\n- 声线：冷静专业播音腔\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(project, '来源/待接入/测试小说_ep4.txt'),
      `${fullNovel}\n第4章 遇险补段\n直播间里的主持紧急播报现场。\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(project, '制作资料/原著分章/正文/Ch004.md'),
      '# Ch004 第4章 遇险\n\n<!-- ORIGINAL_BODY_START -->\n第4章 遇险\n直播间里的主持紧急播报现场。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(settingDir, 'STATE-001_状态.md'),
      '# 状态\n\n| 集 | 入 | 出 | 集末外观与道具结余 |\n| --- | --- | --- | --- |\n| **第 1 集** | 开篇 | 入林 | 旧铁勺在手 |\n| **第 3 集** | 远行 | 抵营 | 火把在手 |\n',
      'utf8',
    );
    request('接入 同步设定', {
      幂等键: 'sync-settings-ch4',
      条目: [
        { 类型: 'WORLD', 标题: '世界规则', 版本号: '1.2.0', 基于版本: '1.1.0', 文件: '制作资料/剧情与设定/WORLD-001_规则.md', 采用: true, 依据: 'Ch4规则更新' },
        { 类型: 'STATE', 标题: '状态台账', 版本号: '1.1.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/STATE-001_状态.md', 采用: true, 依据: 'EP3状态推进' },
      ],
    });
    const packCh4 = cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03']);
    assert.match(packCh4.备稿正文, /^## 【必看基准】已锁定拍板关键高潮\/大场面$/m);
    assert.match(packCh4.备稿正文, /^> - 已锁定拍板裁定（直接按此执行，勿重复请示）：\*\*【雨夜方案裁定】\*\* 保留窗光与台词「谁在门外？」。$/m);
    assert.doesNotMatch(packCh4.备稿正文, /【必看预警】|须主动提请用户定调/);
    assert.ok(packCh4.命中角色.includes('高菁菁'), `expected 高菁菁 in ${JSON.stringify(packCh4.命中角色)}`);
    assert.match(packCh4.备稿正文, /T3 规则条款|T3规则已生效/);
    assert.doesNotMatch(packCh4.备稿正文, /第五章后期禁止泄漏条目/);
    assert.doesNotMatch(packCh4.备稿正文, /Ch006 的远期机密不能剧透/);

    // 9. [C4] LOC 场景台账三大边界：数据行含“第3章”不被误判表头、“卷2·第15章”解析为15、保留行内未来剧透分句被剥离
    fs.writeFileSync(
      path.join(settingDir, 'LOC_场景台账.md'),
      [
        '# 场景台账',
        '',
        '| 编号 | 备注说明 |',
        '| --- | --- |',
        '| N1 | 第3章补注摘要 |',
        '| N2 | 第9章备注不应被误识别为台账表头后拦截 |',
        '',
        '| 编号 | 场景 / 营地阶段 | 首次出现章 | 关键戏份说明 |',
        '| --- | --- | :---: | --- |',
        '| L1 | 风雪营地 | Ch04 | Ch4 登场；Ch18 开三宝箱、Ch20 返程 |',
        '| L2 | 卷二火山遗迹 | 卷2·第15章 | 卷二隐藏终局剧透 |',
      ].join('\n'),
      'utf8',
    );
    request('接入 同步设定', {
      幂等键: 'sync-settings-loc-c4',
      条目: [
        { 类型: 'LOC', 标题: '场景台账', 版本号: '1.1.0', 基于版本: '1.0.0', 文件: '制作资料/剧情与设定/LOC_场景台账.md', 采用: true, 依据: 'LOC C4更新' },
      ],
    });
    const packLocC4 = cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03']);
    assert.match(packLocC4.备稿正文, /N1 \| 第3章补注摘要/);
    assert.match(packLocC4.备稿正文, /N2 \| 第9章备注不应被误识别为台账表头后拦截/);
    assert.match(packLocC4.备稿正文, /风雪营地/);
    assert.match(packLocC4.备稿正文, /Ch4 登场/);
    assert.doesNotMatch(packLocC4.备稿正文, /Ch18|开三宝箱|Ch20|返程/);
    assert.doesNotMatch(packLocC4.备稿正文, /卷二火山遗迹|卷二隐藏终局剧透/);
    assert.match(packLocC4.备稿正文, /自第15章起/);

    // 10. --挑卡 按卡号从通用知识库与冻结卡片库提取单卡切片
    const packPicked = cli('编剧 备稿包', ['--章', '4', '--上集', 'EP03', '--挑卡', '01,21']);
    assert.deepEqual(packPicked.命中知识卡, ['卡 01', '卡 21']);
    assert.match(packPicked.备稿正文, /## 附：按需挑卡切片/);
    assert.match(packPicked.备稿正文, /### 卡 01｜中段切入/);
    assert.match(packPicked.备稿正文, /### 卡 21｜寒冷与失温的生理动作具象化/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
