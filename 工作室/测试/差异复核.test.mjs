import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewSnapshot, verifyReview } from '../源码/差异复核.mjs';

const cli = fileURLToPath(new URL('../源码/差异复核.mjs', import.meta.url));
function repo(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-review-'));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
  const git = (...a) => execFileSync('git', ['-c','core.autocrlf=false','-c','commit.gpgSign=false',...a],
    {cwd,windowsHide:true,stdio:'pipe'});
  const write = (file,body) => fs.writeFileSync(path.join(cwd,file), body);
  git('init','-q');
  write('a.md','第一稿\n');
  git('add','a.md');
  git('-c','user.name=temporary','-c','user.email=temporary@localhost','commit','-q','-m','initial');
  return {cwd,git,write};
}

test('差异复核绑定已暂存、工作区与未跟踪内容，工作区相同但待提交内容变了也需重审', t=>{
  const {cwd,git,write}=repo(t);
  write('a.md','新版\n');
  const capture=()=>({...reviewSnapshot(cwd),independent:true,readOnly:true,fullDiff:true,links:true,unresolved:0});
  const first=capture();
  verifyReview(cwd,first);
  write('a.md','改版\n');
  assert.throws(()=>verifyReview(cwd,first),/送审/);
  git('add','a.md');
  write('a.md','新版\n');
  assert.throws(()=>verifyReview(cwd,first),/送审/);
  const second=capture();
  write('附表.bin',Buffer.from([255,0,1]));
  assert.throws(()=>verifyReview(cwd,second),/送审/);
  const third=capture();
  assert.deepEqual(third.untracked,['附表.bin']);
  write('附表.bin',Buffer.from([255,0,2]));
  assert.throws(()=>verifyReview(cwd,third),/送审/);
  assert.throws(()=>verifyReview(cwd,{...capture(),unresolved:1}),/未决项/);
});

test('工作台独立仓改一行也失效，跨仓复核必须列各自摘要和工作台实跑范围',t=>{
  const {cwd,write}=repo(t);
  write('.gitignore','studio-workbench/\n');
  const sub=path.join(cwd,'studio-workbench');
  fs.mkdirSync(sub);
  assert.throws(()=>reviewSnapshot(cwd),/独立仓库/);
  const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false','-c','commit.gpgSign=false',...args],{cwd:sub,windowsHide:true,stdio:'pipe'});
  git('init','-q');
  const file=path.join(sub,'front.vue');
  fs.writeFileSync(file,'第一版\n');
  git('add','front.vue');
  git('-c','user.name=temporary','-c','user.email=temporary@localhost','commit','-qm','fixture');
  const capture=()=>({...reviewSnapshot(cwd),independent:true,readOnly:true,fullDiff:true,links:true,unresolved:0});
  const first=capture();
  verifyReview(cwd,first);
  fs.writeFileSync(file,'第二版\n');
  const current=capture();
  assert.equal(first.repositories.studio.sha256,current.repositories.studio.sha256);
  assert.notEqual(first.sha256,current.sha256);
  assert.throws(()=>verifyReview(cwd,first),/送审/);
  assert.throws(()=>verifyReview(cwd,{...current,repositories:undefined}),/双仓/);
  assert.throws(()=>verifyReview(cwd,current),/实跑范围/);
  const tests=current.repositories.workbench.tests={scope:'工作台前端夹具',passed:2,failed:1,skipped:0};
  assert.throws(()=>verifyReview(cwd,current),/实跑范围/);
  tests.failed=0;
  delete tests.skipped;
  assert.throws(()=>verifyReview(cwd,current),/实跑范围/);
  for (const value of [null,'','0',false,1]) {
    tests.skipped=value;
    assert.throws(()=>verifyReview(cwd,current),/实跑范围/);
  }
  tests.skipped=0;
  verifyReview(cwd,current);
  fs.writeFileSync(path.join(sub,'new.mjs'),'// 未跟踪\n');
  assert.throws(()=>verifyReview(cwd,current),/送审/);
});

test('收尾验收拒绝仅有格式结果、漏查链接和旧回执，不能跳过上下文审计',t=>{
  const {cwd,write}=repo(t);
  const s=JSON.parse(execFileSync(process.execPath,[cli],{cwd,windowsHide:true,encoding:'utf8'}));
  const r={...s,independent:true,readOnly:true,fullDiff:true,links:true,unresolved:0};
  const run=o=>spawnSync(process.execPath,[cli,'--验收'],{cwd,input:JSON.stringify(o),encoding:'utf8',windowsHide:true});
  for (const key of ['independent','readOnly','fullDiff','links','unresolved']) {
    const bad={...r,[key]:key==='unresolved'?'0':'true'};
    assert.throws(()=>verifyReview(cwd,bad),/独立/);
  }
  assert.match(run({...r,fullDiff:false}).stderr,/独立/);
  assert.notEqual(run(r).status,0);
  write('a.md','修改\n');
  assert.match(run(r).stderr,/送审/);
  write('a.md','行尾空格  \n');
  assert.throws(()=>reviewSnapshot(cwd));
});

test('工作流收尾入口可达，不给出缺少演练摘要的执行示范或以格式检查代替完整差异审阅',()=>{
  const source=fs.readFileSync(new URL('../制作工作流.md',import.meta.url),'utf8');
  const line=source.split(/\r?\n/u).find(l=>l.includes('源码/后期/收尾清理.mjs'));
  assert.ok(line);
  if(line.includes('--执行'))assert.match(line,/--演练摘要/u);
  assert.doesNotMatch(source,/盲审.{0,24}git diff --check/u);
  assert.ok(source.includes('(源码/差异复核.mjs)'));
  assert.ok(fs.statSync(cli).isFile());
});
