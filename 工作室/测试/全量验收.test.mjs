import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { auditContextGovernance, auditReadTrace } from '../源码/上下文审计.mjs';
import { reviewSnapshot } from '../源码/差异复核.mjs';

const root = path.resolve(import.meta.dirname, '../..');
function sandbox(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'studio-regression-'));
  t.after(() => fs.rmSync(cwd, {recursive:true,force:true}));
  const write = (rel,body) => {
    const file = path.join(cwd,rel);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file,body);
  };
  return { cwd, write };
}

test('全量复核使用真实 CLI 和实际发现数，失败、跳过、待办、空文件与验后漂移均不出具通过回执', t => {
  const {cwd,write} = sandbox(t);
  const git = (...args) => execFileSync('git', ['-c','core.autocrlf=false','-c','commit.gpgSign=false',...args],
    {cwd,windowsHide:true,stdio:'pipe'});
  git('init','-q');
  for (const f of ['.agents/skills','配置','docs','工作室/资料来源','工作室/示例','工作室/源码','工作室/入口',
    '工作室/模板','AGENTS.md','README.md','SCOPE.md','工作室/制作工作流.md','工作室/避坑池.md',
    // 使用手册引用的两个真实目标。无需复制工作台数据、配置或启动程序。
    'studio-workbench/纸间剧场工作台.exe','studio-workbench/docs/Toonflow能力对照表.md']) {
    fs.cpSync(path.join(root,f), path.join(cwd,f), {recursive:true,filter:p=>!fs.lstatSync(p).isSymbolicLink()});
  }
  const pass = "import test from 'node:test';test('实跑',()=>{});";
  const target = '工作室/测试/后加入.test.mjs';
  write('工作室/测试/提示词预算.test.mjs', pass);
  git('add','.');
  git('-c','user.name=fixture','-c','user.email=local@localhost','commit','-qm','fixture');
  const audit = auditContextGovernance(cwd);
  assert.equal(audit.ok,true,audit.issues.join('\n'));
  const cli = path.join(root,'工作室/源码/差异复核.mjs');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const check = body => {
    write(target,body);
    const receipt = {sha256:reviewSnapshot(cwd).sha256,readOnly:true,independent:true,fullDiff:true,links:true,unresolved:0};
    return spawnSync(process.execPath,[cli,'--验收'], {cwd,windowsHide:true,encoding:'utf8',input:JSON.stringify(receipt),env});
  };
  const valid = check(pass+"test('另一例',()=>{});");
  assert.equal(valid.status,0,valid.stderr);
  const result = JSON.parse(valid.stdout.trim().split('\n').at(-1));
  assert.equal(result.status,'prechecked');
  assert.equal(result.skillBytes,audit.totalBytes);
  assert.deepEqual(result.suite,{files:2,passed:3});
  for (const invalid of [
    pass+"test('有失败',()=>{throw Error('坏例')});",
    pass+"test.skip('跳过',()=>{});",pass+"test.todo('待办');",'',
    pass+"import fs from 'node:fs';fs.writeFileSync('漂移.md','审后有变');",
  ]) {
    const r=check(invalid);
    assert.equal(r.status,1,r.stdout);
    assert.doesNotMatch(r.stdout,/"status":"prechecked"/);
    assert.match(r.stderr,/测试文件|全量验收|送审/);
  }
});

test('重复规则扫描嵌套资料、知识卡索引和冻结分册，不受层级限制，也不计代码围栏', t => {
  const {cwd,write}=sandbox(t);
  fs.mkdirSync(path.join(cwd,'.agents/skills'), {recursive:true});
  const dup = () => auditContextGovernance(cwd, {includeProjects:false}).duplicates;
  const text='甲乙丙丁戊己庚辛壬癸'.repeat(3);
  const a='工作室/资料来源/知识库/00_index.md', b='工作室/资料来源/知识库/冻结卡片库/试验.md';
  write(a,text+'。');
  write(b,'\x60\x60\x60md\n'+text+'。\n\x60\x60\x60');
  assert.deepEqual(dup(),[]);
  write(b,text+'。');
  assert.equal(dup().length,1);
  write(b,' ');
  write('工作室/资料来源/新分册/第二层/手册.md',text+'。');
  assert.equal(dup().length,1);
  write(a,'~~~md\n'+text+'。\n~~~');
  assert.deepEqual(dup(),[]);
  write(a,' ');
  write('.agents/skills/SKILL-INDEX.md',text+'。');
  assert.equal(dup().length,1);
});

test('后期卡复用手册长句时辨认前后增词与标点，短于上限的公共名称正常通过', t => {
  const {cwd,write}=sandbox(t);
  fs.mkdirSync(path.join(cwd,'.agents/skills'), {recursive:true});
  const dup = () => auditContextGovernance(cwd, {includeProjects:false}).duplicates;
  const guide='工作室/资料来源/电影视听分册/05_后期剪辑与声画精修实战手册.md';
  const card='工作室/资料来源/知识库/05_后期剪辑与OpenFilm.md';
  const text='甲乙丙丁戊己庚辛壬癸'.repeat(2)+'甲乙丙丁戊己';
  write(guide,'原始说明'+text+'并核实。');
  write(card,'提醒'+text.slice(0,-1)+'换字。');
  assert.deepEqual(dup(),[]);
  write(card,'提醒'+text.slice(0,13)+'，'+text.slice(13)+'换字。');
  assert.equal(dup().length,1);
});

test('受限资料以同版非空行合并核对，跨调用全文、越界、改版及目录外记录不算部分读取', t => {
  const {cwd,write}=sandbox(t);
  const body = '第一行\r\n\r\n第三行\n'+'字'.repeat(9000)+'\n';
  const sha = createHash('sha256').update(body).digest('hex');
  for (const p of ['任务记录/记录.md','项目/PJ901/任务记录/历史归档/记录.md','工作室/资料来源/创作方法出处.md']) {
    write(p,body);
    const read = (...hits) => auditReadTrace(hits.map(h=>({hits:[{sha,p,...h}]})),cwd);
    assert.ok(read({lines:[]}).ok);
    assert.ok(read({lines:[3,4]},{lines:[3]}).ok);
    const all=read({lines:[1]},{p:path.join(cwd,p),lines:[3,4]});
    assert.match(all.issues.join(),/回传全文/);
    assert.doesNotMatch(JSON.stringify(all),/第一行|第三行/);
    assert.ok(!read({lines:[1],sha:'0'.repeat(64)}).ok);
    assert.ok(!read({lines:[7]}).ok);
    assert.ok(!read({lines:[1],p:'../'+p}).ok);
    write(p,'新版');
    assert.ok(!read({lines:[1]}).ok);
  }
});
