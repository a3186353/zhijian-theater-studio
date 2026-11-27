import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditContextGovernance } from '../源码/上下文审计.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

test('真实工作区通过上下文审计：大小≤80KB、0断链、0重复规则、登记与退役合规', () => {
  const res = auditContextGovernance(ROOT);
  assert.equal(res.ok, true, '审计失败:\n' + res.issues.join('\n'));
  assert.ok(res.totalBytes <= 80000, `总字节 ${res.totalBytes} 超过 80000`);
  assert.equal(res.brokenLinks.length, 0);
  assert.equal(res.duplicates.length, 0);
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
    fs.mkdirSync(path.join(tmp, '工作室', '入口'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '工作室', '测试'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '工作室', '测试', '提示词预算.test.mjs'), '// stub\n');
    for (const dir of ['任务记录/历史归档', 'dot收件']) fs.mkdirSync(path.join(tmp, dir), { recursive: true });
    for (const doc of [
      '任务记录/2026-11-20_公共底座首轮建设.md',
      '任务记录/2026-11-20_第二轮专业创作升级.md',
      '任务记录/2026-11-20_第三轮通用制作链.md',
      '任务记录/2026-11-20_IP004可视化剧本对照试写.md',
    ]) fs.writeFileSync(path.join(tmp, doc), '# stub\n');
    for (const rel of ['AGENTS.md', 'README.md', '工作室/制作工作流.md', '工作室/入口/使用.md']) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }

    const baseCheck = auditContextGovernance(tmp);
    assert.equal(baseCheck.ok, true, baseCheck.issues.join('\n'));

    // 1. 未在 SKILL-INDEX.md 登记的新 Skill 必须拦截
    const rogueDir = path.join(tmp, '.agents', 'skills', 'unregistered-skill');
    fs.mkdirSync(path.join(rogueDir, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(rogueDir, 'SKILL.md'), '---\nname: rogue\nversion: "1.0.0"\ndescription: test\n---\n# rogue\n');
    fs.writeFileSync(path.join(rogueDir, 'agents', 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
    let r1 = auditContextGovernance(tmp);
    assert.equal(r1.ok, false);
    assert.ok(r1.issues.some(x => x.includes('unregistered-skill') && x.includes('未出现在 SKILL-INDEX.md')));
    fs.rmSync(rogueDir, { recursive: true, force: true });

    // 2. 单 reference > 6000 B 与整树 > 80000 B 必须拦截
    const bigRef = path.join(tmp, '.agents', 'skills', 'comic-production', 'references', '复盘.md');
    const origRef = fs.readFileSync(bigRef, 'utf8');
    fs.writeFileSync(bigRef, origRef + '\n' + '超限测试句。'.repeat(1800));
    let r2 = auditContextGovernance(tmp);
    assert.equal(r2.ok, false);
    assert.ok(r2.issues.some(x => x.includes('reference 超限')));
    assert.ok(r2.issues.some(x => x.includes('整树总量超限')));
    fs.writeFileSync(bigRef, origRef);

    // 3. 断链与跨文件重复规则必须拦截
    const dupLine = '这是一条用于审计测试的跨文件完全重复长规则句，用于确认系统会拦截重复条款。';
    const prodSkill = path.join(tmp, '.agents', 'skills', 'comic-production', 'SKILL.md');
    const rightsSkill = path.join(tmp, '.agents', 'skills', 'comic-rights-release', 'SKILL.md');
    const origProd = fs.readFileSync(prodSkill, 'utf8');
    const origRights = fs.readFileSync(rightsSkill, 'utf8');
    fs.writeFileSync(prodSkill, origProd + '\n' + dupLine + '\n[坏链接](references/不存在的文件.md#缺锚点)\n');
    fs.writeFileSync(rightsSkill, origRights + '\n' + dupLine + '\n');
    let r3 = auditContextGovernance(tmp);
    assert.equal(r3.ok, false);
    assert.ok(r3.issues.some(x => x.includes('目标文件不存在')));
    assert.ok(r3.issues.some(x => x.includes('跨文件重复规则')));
    fs.writeFileSync(prodSkill, origProd);
    fs.writeFileSync(rightsSkill, origRights);

    // 4. SKILL-INDEX.md 版本号与 SKILL.md 本体不一致必须拦截
    const mismatched = origProd.replace(/version:\s*["']?[^"'\r\n]+["']?/, 'version: "9.9.9"');
    fs.writeFileSync(prodSkill, mismatched);
    let r4 = auditContextGovernance(tmp);
    assert.equal(r4.ok, false);
    assert.ok(r4.issues.some(x => x.includes('comic-production') && x.includes('版本号与本体不一致')));
    fs.writeFileSync(prodSkill, origProd);
  } finally {
    if (path.dirname(tmp) === base && path.basename(tmp).startsWith('.审计测试-')) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
