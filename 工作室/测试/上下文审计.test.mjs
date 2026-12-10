import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { auditContextGovernance } from '../源码/上下文审计.mjs';
import { DEFAULT_PROMPT_POLICY } from '../源码/镜头正文.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

test('真实工作区通过上下文审计：整树≤55KB、单Skill≤6.5KB、AGENTS≤5KB、5大核心Skill、0断链与0重复规则', () => {
  const res = auditContextGovernance(ROOT, { includeProjects: false });
  assert.equal(res.ok, true, '审计失败:\n' + res.issues.join('\n'));
  assert.ok(res.totalBytes <= 55000, `总字节 ${res.totalBytes} 超过 55000`);
  const agentsBytes = fs.statSync(path.join(ROOT, 'AGENTS.md')).size;
  assert.ok(agentsBytes <= 5000, `AGENTS.md 字节 ${agentsBytes} 超过 5000`);
  assert.equal(res.brokenLinks.length, 0);
  assert.equal(res.duplicates.length, 0);
});

test('提示词策略.json 唯一真源、3份网页盲审提示词规范与 CLI 静态依赖树完整性', () => {
  assert.equal(DEFAULT_PROMPT_POLICY.创作硬顶, 4000);
  assert.equal(DEFAULT_PROMPT_POLICY.目标长度上限, 4500);
  assert.equal(DEFAULT_PROMPT_POLICY.本地长度上限, 5000);
  assert.equal(DEFAULT_PROMPT_POLICY.参考音频总长上限秒, 15.0);

  const webHelpers = ['漫剧剧本审校助手_提示词.md', '漫剧分镜质检助手_提示词.md', '漫剧成片初筛助手_提示词.md'];
  for (const fname of webHelpers) {
    const abs = path.join(ROOT, '工作室', '源码', '红队网页桥', 'prompts', fname);
    assert.equal(fs.existsSync(abs), true, `缺少网页盲审提示词: ${fname}`);
    const text = fs.readFileSync(abs, 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fm, `${fname} 缺少 frontmatter`);
    const descMatch = fm[1].match(/^description:\s*(.+)$/m);
    assert.ok(descMatch && descMatch[1].trim().length <= 1024, `${fname} description 超过 1024 字符`);
    assert.ok(fs.statSync(abs).size <= 5500, `${fname} 体积超限`);
  }

  // 从工作室入口递归校验全部相对静态导入文件均存在，且 --帮助 零报错启动
  const cliEntry = path.join(ROOT, '工作室', '入口', '工作室.mjs');
  const visited = new Set();
  const walkImports = (fileAbs) => {
    const norm = path.resolve(fileAbs);
    if (visited.has(norm)) return;
    visited.add(norm);
    assert.equal(fs.existsSync(norm), true, `静态导入文件不存在: ${norm}`);
    const src = fs.readFileSync(norm, 'utf8');
    for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      walkImports(path.resolve(path.dirname(norm), m[1]));
    }
  };
  walkImports(cliEntry);
  const helpRes = spawnSync(process.execPath, [cliEntry, '--帮助'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(helpRes.status, 0, helpRes.stderr);
});

test('上下文审计阻断未登记 Skill、超限文件、断链、重复规则与退役违规', () => {
  const base = path.join(ROOT, '工作室', '测试');
  const tmp = fs.mkdtempSync(path.join(base, '.审计测试-'));
  try {
    fs.cpSync(path.join(ROOT, '.agents'), path.join(tmp, '.agents'), { recursive: true });
    fs.cpSync(path.join(ROOT, '配置'), path.join(tmp, '配置'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '资料来源'), path.join(tmp, '工作室', '资料来源'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '示例'), path.join(tmp, '工作室', '示例'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '源码'), path.join(tmp, '工作室', '源码'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '模板'), path.join(tmp, '工作室', '模板'), { recursive: true });
    if (fs.existsSync(path.join(ROOT, 'docs'))) {
      fs.cpSync(path.join(ROOT, 'docs'), path.join(tmp, 'docs'), { recursive: true });
    }
    fs.mkdirSync(path.join(tmp, '工作室', '入口'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '工作室', '测试'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '工作室', '测试', '提示词预算.test.mjs'), '// stub\n');
    for (const dir of ['任务记录/历史归档', '项目/IP004/任务记录', '项目/IP004/制作资料/界面与特效']) {
      fs.mkdirSync(path.join(tmp, dir), { recursive: true });
    }
    for (const doc of [
      '任务记录/历史归档/工作室底座演进里程碑总账.md',
      '项目/IP004/制作资料/界面与特效/IP004_UI与HUD统一总库清单_v3.md',
      '项目/IP004/制作资料/IP004专属制作补充.md',
    ]) fs.writeFileSync(path.join(tmp, doc), '# stub\n');
    fs.writeFileSync(
      path.join(tmp, '项目/IP004/任务记录/IP004_前四集定稿与第五集冻结里程碑总账.md'),
      '# stub\n\n## 2026-11-23 至 11-26 主预告定版、UI 总库 v3 与首轮归并\n',
    );
    for (const rel of ['AGENTS.md', 'README.md', 'SCOPE.md', '工作室/制作工作流.md', '工作室/避坑池.md', '工作室/入口/使用.md']) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    const stubNovelDir = path.join(tmp, '项目/IP004/来源/小说接入/NOVEL-ae5260e684eb815283f55aee5b520dbc0742be05be8c8a3d3af9969027a01b70/原稿');
    fs.mkdirSync(stubNovelDir, { recursive: true });
    fs.writeFileSync(path.join(stubNovelDir, '国运求生：唯有我能识别异界万物 - 罾阿牛.txt'), 'stub\n');
    const stubPlotDir = path.join(tmp, '项目/IP004/制作资料/剧情与设定');
    fs.mkdirSync(stubPlotDir, { recursive: true });
    fs.writeFileSync(path.join(stubPlotDir, 'PLOT-001_首季四篇剧情主线_1.0.0.md'), '# stub\n');
    fs.writeFileSync(path.join(stubPlotDir, 'PLOT-001_首季四篇剧情主线_2.0.0.md'), '# stub\n');
    fs.writeFileSync(path.join(tmp, '项目/IP004/README.md'), '# stub\n\n## 正剧单集时长与片头\n');

    const baseCheck = auditContextGovernance(tmp);
    assert.equal(baseCheck.ok, true, baseCheck.issues.join('\n'));

    // 1. 未在 SKILL-INDEX.md 登记的新 Skill 必须拦截（无需 openai.yaml）
    const rogueDir = path.join(tmp, '.agents', 'skills', 'unregistered-skill');
    fs.mkdirSync(rogueDir, { recursive: true });
    fs.writeFileSync(path.join(rogueDir, 'SKILL.md'), '---\nname: rogue\nversion: "1.0.0"\ndescription: test\n---\n# rogue\n');
    let r1 = auditContextGovernance(tmp);
    assert.equal(r1.ok, false);
    assert.ok(r1.issues.some(x => x.includes('unregistered-skill') && x.includes('未出现在 SKILL-INDEX.md')));
    fs.rmSync(rogueDir, { recursive: true, force: true });

    // 2. 单 reference > 6500 B、整树 > 55000 B 与 AGENTS.md 超限必须拦截
    const bigRef = path.join(tmp, '.agents', 'skills', 'comic-studio', 'references', '取材与规划.md');
    const origRef = fs.readFileSync(bigRef, 'utf8');
    fs.writeFileSync(bigRef, origRef + '\n' + '超限测试句。'.repeat(2600));
    let r2 = auditContextGovernance(tmp);
    assert.equal(r2.ok, false);
    assert.ok(r2.issues.some(x => x.includes('reference 超限')));
    assert.ok(r2.issues.some(x => x.includes('整树总量超限')));
    fs.writeFileSync(bigRef, origRef);

    const origAgents = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents + '\n' + '超限文本。'.repeat(500));
    let rAgents = auditContextGovernance(tmp);
    assert.equal(rAgents.ok, false);
    assert.ok(rAgents.issues.some(x => x.includes('AGENTS.md 超限')));
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents);

    // 3. 断链与跨文件重复规则（含 AGENTS.md <-> Skill）必须拦截
    const dupLine = '这是一条用于审计测试的跨文件完全重复长规则句，用于确认系统会拦截重复条款。';
    const prodSkill = path.join(tmp, '.agents', 'skills', 'comic-studio', 'SKILL.md');
    const reviewSkill = path.join(tmp, '.agents', 'skills', 'comic-media-review', 'SKILL.md');
    const origProd = fs.readFileSync(prodSkill, 'utf8');
    const origReview = fs.readFileSync(reviewSkill, 'utf8');
    fs.writeFileSync(prodSkill, origProd + '\n' + dupLine + '\n[坏链接](references/不存在的文件.md#缺锚点)\n');
    fs.writeFileSync(reviewSkill, origReview + '\n' + dupLine + '\n');
    let r3 = auditContextGovernance(tmp);
    assert.equal(r3.ok, false);
    assert.ok(r3.issues.some(x => x.includes('目标文件不存在')));
    assert.ok(r3.issues.some(x => x.includes('跨文件重复规则')));
    fs.writeFileSync(prodSkill, origProd);
    fs.writeFileSync(reviewSkill, origReview);

    const dupAgentsLine = '这是一条验证根规则与技能文件之间不能出现跨文件重复长句的测试条款。';
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents + '\n' + dupAgentsLine + '\n');
    fs.writeFileSync(reviewSkill, origReview + '\n' + dupAgentsLine + '\n');
    let r3b = auditContextGovernance(tmp);
    assert.equal(r3b.ok, false);
    assert.ok(r3b.issues.some(x => x.includes('AGENTS.md') && x.includes('跨文件重复规则')));
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents);
    fs.writeFileSync(reviewSkill, origReview);

    // 4. SKILL-INDEX.md 版本号与 SKILL.md 本体不一致及已退役 comic-production 回流必须拦截
    const mismatched = origProd.replace(/version:\s*["']?[^"'\r\n]+["']?/, 'version: "9.9.9"');
    fs.writeFileSync(prodSkill, mismatched);
    let r4 = auditContextGovernance(tmp);
    assert.equal(r4.ok, false);
    assert.ok(r4.issues.some(x => x.includes('comic-studio') && x.includes('版本号与本体不一致')));
    fs.writeFileSync(prodSkill, origProd);

    const retiredProdDir = path.join(tmp, '.agents', 'skills', 'comic-production');
    fs.mkdirSync(retiredProdDir, { recursive: true });
    fs.writeFileSync(path.join(retiredProdDir, 'SKILL.md'), '---\nname: comic-production\nversion: "2.0.0"\n---\n# old\n');
    let r4b = auditContextGovernance(tmp);
    assert.equal(r4b.ok, false);
    assert.ok(r4b.issues.some(x => x.includes('comic-production')));
    fs.rmSync(retiredProdDir, { recursive: true, force: true });

    // 5. 已清理过时空壳/合并碎文件回流与外部全局 Skill 隔离缺失必须拦截
    const retiredStub = path.join(tmp, '.agents', 'skills', 'comic-studio', 'references', 'GPT-6.2可视化剧本.md');
    fs.writeFileSync(retiredStub, '# stale\n');
    let r5 = auditContextGovernance(tmp);
    assert.equal(r5.ok, false);
    assert.ok(r5.issues.some(x => x.includes('GPT-6.2可视化剧本.md') && x.includes('回流')));
    fs.rmSync(retiredStub);

    const mergedStub = path.join(tmp, '.agents', 'skills', 'jimeng-video-prompts', 'references', '提示词预算表.md');
    fs.writeFileSync(mergedStub, '# merged\n');
    let r5b = auditContextGovernance(tmp);
    assert.equal(r5b.ok, false);
    assert.ok(r5b.issues.some(x => x.includes('提示词预算表.md') && x.includes('回流')));
    fs.rmSync(mergedStub);

    for (const relImgStub of ['角色服化道设计.md', '参考选择与阶段连续.md']) {
      const imgStub = path.join(tmp, '.agents', 'skills', 'comic-image-assets', 'references', relImgStub);
      fs.writeFileSync(imgStub, '# retired\n');
      const rImg = auditContextGovernance(tmp);
      assert.equal(rImg.ok, false);
      assert.ok(rImg.issues.some(x => x.includes(relImgStub) && x.includes('回流')));
      fs.rmSync(imgStub);
    }

    const idxPath = path.join(tmp, '.agents', 'skills', 'SKILL-INDEX.md');
    const origIdx = fs.readFileSync(idxPath, 'utf8');
    fs.writeFileSync(idxPath, origIdx.replace(/dreamina-canvas-cli/g, 'removed'));
    let r6 = auditContextGovernance(tmp);
    assert.equal(r6.ok, false);
    assert.ok(r6.issues.some(x => x.includes('外部全局多媒体 Skill')));
    fs.writeFileSync(idxPath, origIdx);

    // 6. 任务记录 > 10240 B 仍拦截，但历史记录内死链已豁免
    const bigRecord = path.join(tmp, '任务记录', '2026-12-01_超限记录测试.md');
    fs.writeFileSync(bigRecord, '# 超限测试\n' + '过程日志。'.repeat(1500));
    let r7 = auditContextGovernance(tmp);
    assert.equal(r7.ok, false);
    assert.ok(r7.issues.some(x => x.includes('任务记录超限') && x.includes('2026-12-01_超限记录测试.md')));
    fs.rmSync(bigRecord);

    const legacyBrokenRec = path.join(tmp, '任务记录', '2026-11-99_历史死链豁免.md');
    fs.writeFileSync(legacyBrokenRec, '# 历史记录\n[旧路径](已退役脚本/不存在.mjs)\n', 'utf8');
    let r7b = auditContextGovernance(tmp);
    assert.equal(r7b.ok, true, '任务记录历史死链应豁免:\n' + r7b.issues.join('\n'));
    fs.rmSync(legacyBrokenRec);

    // 7. 代码块内伪链接放行，现役 docs 断链拦截，file:/// 与 %20 编码正常解析
    const activeDoc = path.join(tmp, 'docs', '_link_parse_test.md');
    const targetDoc = path.join(tmp, 'docs', '带空格 文档.md');
    fs.mkdirSync(path.dirname(targetDoc), { recursive: true });
    fs.writeFileSync(targetDoc, '# 标题\n## 目标小节\n内容。\n', 'utf8');
    const fileUrl = `file:///${tmp.replace(/\\/g, '/')}/docs/%E5%B8%A6%E7%A9%BA%E6%A0%BC%20%E6%96%87%E6%A1%A3.md#L1-L3`;
    fs.writeFileSync(
      activeDoc,
      [
        '# 链接解析验证',
        `[有效带空格链接](${fileUrl})`,
        '```markdown',
        '[代码块伪链接](不存在的路径/fake.md)',
        '```',
      ].join('\n'),
      'utf8',
    );
    let r8 = auditContextGovernance(tmp);
    assert.equal(r8.ok, true, r8.issues.join('\n'));

    fs.writeFileSync(activeDoc, '# 链接解析验证\n[坏链接](不存在的记录引用.md)\n', 'utf8');
    let r9 = auditContextGovernance(tmp);
    assert.equal(r9.ok, false);
    assert.ok(r9.issues.some(x => x.includes('目标文件不存在') && x.includes('不存在的记录引用.md')));
    fs.rmSync(activeDoc);
    fs.rmSync(targetDoc);

    // 8. C7: 项目/*/任务记录/*.md 超限拦截，历史归档/ 子目录豁免
    const projBigRec = path.join(tmp, '项目', 'IP004', '任务记录', '2026-12-02_项目超限测试.md');
    const projArchDir = path.join(tmp, '项目', 'IP004', '任务记录', '历史归档');
    fs.mkdirSync(projArchDir, { recursive: true });
    const projArchBig = path.join(projArchDir, '2026-11-01_归档大文件.md');
    fs.writeFileSync(projArchBig, '# 历史归档\n' + '归档文本。'.repeat(1800), 'utf8');
    assert.equal(auditContextGovernance(tmp).ok, true, '项目历史归档目录大文件应豁免');
    fs.writeFileSync(projBigRec, '# 项目超限\n' + '过程日志。'.repeat(1800), 'utf8');
    let r10 = auditContextGovernance(tmp);
    assert.equal(r10.ok, false);
    assert.ok(r10.issues.some(x => x.includes('任务记录超限') && x.includes('项目/IP004/任务记录/2026-12-02_项目超限测试.md')));
    fs.rmSync(projBigRec);
    fs.rmSync(projArchBig);

    // 9. P0-5: 配置/*.md 纳入链接校验（含 file:///F:/纸间剧场Studio/... 映射回当前 rootDir）
    const cfgTestPath = path.join(tmp, '配置', '_test_route.md');
    fs.writeFileSync(
      cfgTestPath,
      '# 路由测试\n[有效映射](file:///F:/纸间剧场Studio/工作室/源码/上下文审计.mjs)\n',
      'utf8',
    );
    assert.equal(auditContextGovernance(tmp).ok, true, 'file:///F:/纸间剧场Studio/... 应映射到当前 rootDir 并通过');
    fs.writeFileSync(
      cfgTestPath,
      '# 路由测试\n[坏映射](file:///F:/纸间剧场Studio/工作室/源码/不存在的桥接脚本.mjs)\n',
      'utf8',
    );
    let r11 = auditContextGovernance(tmp);
    assert.equal(r11.ok, false);
    assert.ok(r11.issues.some(x => x.includes('配置/_test_route.md') && x.includes('不存在的桥接脚本.mjs')));
    fs.rmSync(cfgTestPath, { force: true });

    // 10. 关键规则自洽守卫与漏扫文档（避坑池/多项目目录）断链拦截
    const routingPath = path.join(tmp, '配置', '模型路由策略.md');
    const origRouting = fs.readFileSync(routingPath, 'utf8');
    fs.writeFileSync(routingPath, origRouting.replace('Gemini 4 Neon / Carbon', 'Gemini 4 Neon / Carbon / Hydrogen'), 'utf8');
    let rConflict = auditContextGovernance(tmp);
    assert.equal(rConflict.ok, false);
    assert.ok(rConflict.issues.some(x => x.includes('模型路由策略.md 规则自相矛盾')));
    fs.writeFileSync(routingPath, origRouting, 'utf8');

    const pitfallPath = path.join(tmp, '工作室', '避坑池.md');
    const origPitfall = fs.readFileSync(pitfallPath, 'utf8');
    fs.writeFileSync(pitfallPath, origPitfall + '\n[断链测试](不存在的避坑文件.md)\n', 'utf8');
    let rPitfall = auditContextGovernance(tmp);
    assert.equal(rPitfall.ok, false);
    assert.ok(rPitfall.issues.some(x => x.includes('工作室/避坑池.md -> 不存在的避坑文件.md')));
    fs.writeFileSync(pitfallPath, origPitfall, 'utf8');

    const pj2Dir = path.join(tmp, '项目', 'PJ002');
    fs.mkdirSync(pj2Dir, { recursive: true });
    fs.writeFileSync(path.join(pj2Dir, 'README.md'), '# PJ002\n[缺件](不存在的设定.md)\n', 'utf8');
    let rPj2 = auditContextGovernance(tmp);
    assert.equal(rPj2.ok, false);
    assert.ok(rPj2.issues.some(x => x.includes('项目/PJ002/README.md -> 不存在的设定.md')));
    fs.rmSync(pj2Dir, { recursive: true, force: true });

    // 10b. Toonflow 媒体目录 00 预览漏挂与活动说明卡旧 OpenFilm 工程残留拦截
    const tfTestDir = path.join(tmp, '项目', 'IP004', '生产过程', '制作准备', '2026-11-21_Toonflow整理副本');
    const ofRoot = path.join(tmp, '项目', 'IP004', '交付', 'OpenFilm工程');
    fs.mkdirSync(path.join(ofRoot, 'IP004_正剧第1集_1080p定稿工程'), { recursive: true });
    fs.mkdirSync(path.join(ofRoot, 'IP004_正剧第2集_1080p定稿工程'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, 'assets', 'card-1'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, 'assets', 'card-arch'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, '已完结画布'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, '回片审看_EP1'), { recursive: true });
    fs.writeFileSync(path.join(tfTestDir, '回片审看_EP1', 'clip1.mp4'), 'stub-mp4');
    fs.writeFileSync(
      path.join(tfTestDir, 'assets', 'card-1', 'content.md'),
      '定稿工程位于 `项目/IP004/交付/OpenFilm工程/IP004_正剧第{1,2}集_1080p定稿工程/`。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tfTestDir, 'assets', 'card-arch', 'content.md'),
      '历史工程 `OpenFilm工程/IP004_历史已删工程/film.html`。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tfTestDir, '已完结画布', '41 历史画布.json'),
      JSON.stringify({ toonflowCanvas: true, nodes: [{ id: 'a1', data: { textPath: 'assets/card-arch/content.md' } }], edges: [] }),
      'utf8',
    );
    const ep1PreviewPath = path.join(tfTestDir, '回片审看_EP1', '00 EP1回片预览.json');
    fs.writeFileSync(
      ep1PreviewPath,
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          { id: 't1', data: { textPath: 'assets/card-1/content.md' } },
          { id: 'v1', data: { outputs: { video: { value: { url: '回片审看_EP1/clip1.mp4' } } } } },
        ],
        edges: [],
      }),
      'utf8',
    );
    let rTfOk = auditContextGovernance(tmp);
    assert.equal(rTfOk.ok, true, '完整挂载且花括号工程均存在时应通过:\n' + rTfOk.issues.join('\n'));

    // 漏挂新回片拦截
    fs.writeFileSync(path.join(tfTestDir, '回片审看_EP1', 'clip2_unmounted.mp4'), 'stub-mp4');
    let rTfUnmounted = auditContextGovernance(tmp);
    assert.equal(rTfUnmounted.ok, false);
    assert.ok(rTfUnmounted.issues.some(x => x.includes('未挂载到目录 00 预览画布') && x.includes('clip2_unmounted.mp4')));
    fs.rmSync(path.join(tfTestDir, '回片审看_EP1', 'clip2_unmounted.mp4'));

    // 缺少 00*.json 预览画布拦截
    const noPrevDir = path.join(tfTestDir, '声音取用', '新补音包');
    fs.mkdirSync(noPrevDir, { recursive: true });
    fs.writeFileSync(path.join(noPrevDir, 'line1.wav'), 'stub-wav');
    let rTfNoPrev = auditContextGovernance(tmp);
    assert.equal(rTfNoPrev.ok, false);
    assert.ok(rTfNoPrev.issues.some(x => x.includes('缺少 00*.json 预览画布') && x.includes('新补音包')));
    fs.rmSync(path.join(tfTestDir, '声音取用'), { recursive: true, force: true });

    // 活动说明卡残留已删除 OpenFilm 工程拦截（含代码块内残留）、缺失 textPath、缺失挂载 url 与损坏 JSON 拦截
    fs.writeFileSync(
      path.join(tfTestDir, 'assets', 'card-1', 'content.md'),
      '```text\nOpenFilm工程/IP004_正剧第1集_3.1.13旧试剪/film.html\n```\n',
      'utf8',
    );
    let rTfStaleOf = auditContextGovernance(tmp);
    assert.equal(rTfStaleOf.ok, false);
    assert.ok(rTfStaleOf.issues.some(x => x.includes('不存在的 OpenFilm 工程') && x.includes('3.1.13旧试剪')));
    fs.writeFileSync(path.join(tfTestDir, 'assets', 'card-1', 'content.md'), '# ok\n', 'utf8');

    // 缺失 textPath 与缺失节点挂载 url 拦截
    const brokenCanvas = path.join(tfTestDir, '11 测试活动画布.json');
    fs.writeFileSync(
      brokenCanvas,
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          { id: 'bt1', data: { textPath: 'assets/missing-card/content.md' } },
          { id: 'bi1', data: { outputs: { image: { value: { url: '视觉参考/不存在的图.png' } } } } },
        ],
        edges: [],
      }),
      'utf8',
    );
    let rTfBrokenNodes = auditContextGovernance(tmp);
    assert.equal(rTfBrokenNodes.ok, false);
    assert.ok(rTfBrokenNodes.issues.some(x => x.includes('文本节点缺失') && x.includes('missing-card')));
    assert.ok(rTfBrokenNodes.issues.some(x => x.includes('挂载文件缺失') && x.includes('不存在的图.png')));

    // 损坏 JSON 语法拦截
    fs.writeFileSync(brokenCanvas, '{ broken json', 'utf8');
    let rTfBadJson = auditContextGovernance(tmp);
    assert.equal(rTfBadJson.ok, false);
    assert.ok(rTfBadJson.issues.some(x => x.includes('JSON 文件语法损坏')));

    fs.rmSync(path.join(tmp, '项目', 'IP004', '生产过程'), { recursive: true, force: true });
    fs.rmSync(path.join(tmp, '项目', 'IP004', '交付'), { recursive: true, force: true });

    // 10c. NEW-01：现役 *_1.0.0.md 剧本/分镜稿纳入断链扫描，仅 历史归档/ 豁免
    const scriptDir = path.join(tmp, '项目', 'IP004', '制作资料', '剧本', '第9集');
    fs.mkdirSync(path.join(scriptDir, '历史归档'), { recursive: true });
    fs.writeFileSync(path.join(scriptDir, '新第9集_导演分镜表_1.0.0.md'), '# 分镜\n[缺图](不存在的关键帧.png)\n', 'utf8');
    fs.writeFileSync(path.join(scriptDir, '历史归档', '旧稿_2.0.0.md'), '# 旧稿\n[旧链](早已清退.md)\n', 'utf8');
    let rScript = auditContextGovernance(tmp);
    assert.ok(rScript.issues.some(x => x.includes('新第9集_导演分镜表_1.0.0.md') && x.includes('不存在的关键帧.png')), '*_1.0.0.md 断链必须检出');
    assert.ok(!rScript.issues.some(x => x.includes('早已清退.md')), '历史归档/ 内旧稿应豁免');
    fs.rmSync(scriptDir, { recursive: true, force: true });

    // 10c2. 界面与特效 / 预告 / 文档 / OpenFilm工程 说明文档纳入自动断链扫描
    for (const [subRel, fname, deadRef] of [
      ['制作资料/界面与特效', 'UI测试.md', '不存在的UI画布.json'],
      ['制作资料/预告', '预告说明.md', '不存在的旧工程/film.html'],
      ['文档', '索引测试.md', '已清退索引目标.md'],
      ['交付/OpenFilm工程/某工程', '00_使用说明.md', '不存在的源码.mjs'],
    ]) {
      const subDir = path.join(tmp, '项目', 'IP004', ...subRel.split('/'));
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, fname), `# 测试\n[断链](${deadRef})\n`, 'utf8');
      const rSub = auditContextGovernance(tmp);
      assert.ok(rSub.issues.some(x => x.includes(fname) && x.includes(deadRef)), `${subRel}/${fname} 断链必须检出`);
      fs.rmSync(path.join(subDir, fname), { force: true });
    }
    fs.rmSync(path.join(tmp, '项目', 'IP004', '交付'), { recursive: true, force: true });

    // 10d. 嵌套 AGENTS.md 拦截，且外部参考仓库目录 .ref_repos/ 应安全跳过
    const refRepoDir = path.join(tmp, '.ref_repos', 'external-demo');
    fs.mkdirSync(refRepoDir, { recursive: true });
    fs.writeFileSync(path.join(refRepoDir, 'AGENTS.md'), '# external ref repo\n', 'utf8');
    let rRefSkip = auditContextGovernance(tmp);
    assert.equal(rRefSkip.ok, true, '.ref_repos 外部参考仓库的 AGENTS.md 应豁免:\n' + rRefSkip.issues.join('\n'));
    fs.rmSync(path.join(tmp, '.ref_repos'), { recursive: true, force: true });

    const nestedAgentsDir = path.join(tmp, '项目', 'IP004', '生产过程', '某工作区');
    fs.mkdirSync(nestedAgentsDir, { recursive: true });
    fs.writeFileSync(path.join(nestedAgentsDir, 'AGENTS.md'), '# 嵌套规则\n', 'utf8');
    let rNested = auditContextGovernance(tmp);
    assert.equal(rNested.ok, false);
    assert.ok(rNested.issues.some(x => x.includes('嵌套 AGENTS.md') && x.includes('某工作区/AGENTS.md')));
    fs.rmSync(path.join(tmp, '项目', 'IP004', '生产过程'), { recursive: true, force: true });

    // 10e. DOC-17：网页盲审提示词阈值与 提示词策略.json 脱节、残留旧三档预算或 docs/ 残留伪 *_SKILL.md 必须拦截
    const shotHelper = path.join(tmp, '工作室', '源码', '红队网页桥', 'prompts', '漫剧分镜质检助手_提示词.md');
    const origShotHelper = fs.readFileSync(shotHelper, 'utf8');
    fs.writeFileSync(shotHelper, origShotHelper.replace(/1,?600/gu, '1,700') + '\n旧档推荐 1800 字。\n', 'utf8');
    let rHelper = auditContextGovernance(tmp);
    assert.equal(rHelper.ok, false);
    assert.ok(rHelper.issues.some(x => x.includes('漫剧分镜质检助手_提示词.md') && x.includes('1600')));
    assert.ok(rHelper.issues.some(x => x.includes('已废止的旧提示词预算口径')));
    fs.writeFileSync(shotHelper, origShotHelper, 'utf8');
    const scriptHelper = path.join(tmp, '工作室', '源码', '红队网页桥', 'prompts', '漫剧剧本审校助手_提示词.md');
    const origScriptHelper = fs.readFileSync(scriptHelper, 'utf8');
    fs.writeFileSync(scriptHelper, origScriptHelper.replace(/7\.5/gu, '8.5'), 'utf8');
    let rHelper2 = auditContextGovernance(tmp);
    assert.ok(rHelper2.issues.some(x => x.includes('漫剧剧本审校助手_提示词.md') && x.includes('7.5')));
    fs.writeFileSync(scriptHelper, origScriptHelper, 'utf8');
    const staleDocsSkill = path.join(tmp, 'docs', '漫剧剧本审校助手_SKILL.md');
    fs.writeFileSync(staleDocsSkill, '# stale\n', 'utf8');
    let rHelper3 = auditContextGovernance(tmp);
    assert.equal(rHelper3.ok, false);
    assert.ok(rHelper3.issues.some(x => x.includes('严禁在 docs/ 下残留伪 *_SKILL.md')));
    fs.rmSync(staleDocsSkill, { force: true });

    // 10f. 改稿与送前核对.md 必须与提示词策略.json 甜区一致
    const checklistPath = path.join(tmp, '.agents', 'skills', 'jimeng-video-prompts', 'references', '改稿与送前核对.md');
    const origChecklist = fs.readFileSync(checklistPath, 'utf8');
    fs.writeFileSync(checklistPath, origChecklist.replace(/(?<!\d)350(?!\d)/gu, '300'), 'utf8');
    let rChecklist = auditContextGovernance(tmp);
    assert.ok(rChecklist.issues.some(x => x.includes('改稿与送前核对.md') && x.includes('350')));
    fs.writeFileSync(checklistPath, origChecklist, 'utf8');

    // 10g. 复盘回归：角色卡中少一层 ../ 解析落入 项目/工作室/... 必须拦截，不得被误判为未检出项目而静默放行
    const roleDir = path.join(tmp, '项目', 'IP004', '制作资料', '剧情与设定', '角色');
    fs.mkdirSync(roleDir, { recursive: true });
    const badRoleCard = path.join(roleDir, '99_断链回归测试.md');
    fs.writeFileSync(
      badRoleCard,
      '# 测试角色卡\n[少一层路径](../../../../工作室/资料来源/电影视听分册/03_环境搏杀与重物奇观.md)\n',
      'utf8',
    );
    const rBadRole = auditContextGovernance(tmp);
    assert.equal(rBadRole.ok, false, '角色卡少一层 ../ 落入 项目/工作室/... 必须被断链拦截');
    assert.ok(rBadRole.issues.some(x => x.includes('目标文件不存在') && x.includes('99_断链回归测试.md')));
    fs.rmSync(badRoleCard);

    // 11. P0-5: 干净检出态（删除未跟踪目录 任务记录/ 项目/ 素材库/）应豁免未跟踪目录断链
    for (const ignoredDir of ['任务记录', '项目', '素材库']) {
      fs.rmSync(path.join(tmp, ignoredDir), { recursive: true, force: true });
    }
    let r12 = auditContextGovernance(tmp);
    assert.equal(r12.ok, true, '干净检出态应通过上下文审计:\n' + r12.issues.join('\n'));
  } finally {
    if (path.dirname(tmp) === base && path.basename(tmp).startsWith('.审计测试-')) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
