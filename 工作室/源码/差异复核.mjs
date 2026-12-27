import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { auditContextGovernance } from './上下文审计.mjs';
import { 文件摘要 } from './存储.mjs';

// 绑定实际送审内容，不把 diff --check 的格式结果当作盲审。
function repositorySnapshot(root) {
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: root, windowsHide: true, maxBuffer: 128 * 1024 * 1024, stdio: ['ignore','pipe','pipe'],
  });
  if (git('rev-parse', '--show-prefix').toString().trim() || git('ls-files','-u','-z').length) {
    throw Error('请在没有未解决冲突的仓库根目录核验');
  }
  const head = git('rev-parse','HEAD').toString().trim();
  const hash = createHash('sha256').update(head);
  const add = b => hash.update(String(b.length) + ':').update(b);
  const opts = ['--no-renames','--no-ext-diff','--no-textconv','--no-color'];
  let changed=false;
  for (const stage of [[],['--cached']]) {
    git('diff', ...stage, ...opts, '--check', head, '--');
    const diff=git('diff', ...stage, ...opts, '--binary', head, '--');
    if (diff.length) changed=true;
    add(diff);
  }
  const fresh = git('ls-files','--others','--exclude-standard','-z').toString().split('\0').filter(Boolean).sort();
  for (const f of fresh) {
    add(Buffer.from(f));
    add(Buffer.from(文件摘要(path.join(root, f)).sha256));
  }
  return { head, sha256:hash.digest('hex'), untracked:fresh, changed:changed||fresh.length>0 };
}

// 工作台是独立仓库，根仓的 ignore 不参与筛选其内容。
export function reviewSnapshot(root) {
  const main = repositorySnapshot(root);
  const wb = path.join(root, 'studio-workbench');
  if (!fs.existsSync(wb)) return main;
  if (!fs.lstatSync(wb).isDirectory()) throw Error('工作台路径不是独立目录。');
  if (!fs.existsSync(path.join(wb, '.git'))) {
    // 仅带已入根仓的文档链接目标、没有独立源码树的分发副本。
    if (!['server','web','shared','tests','package.json'].some(name => fs.existsSync(path.join(wb,name))) &&
        execFileSync('git',['--no-optional-locks','ls-files','-z','--','studio-workbench'],{cwd:root,windowsHide:true}).length) return main;
    throw Error('工作台目录不是可核实的独立仓库，不能声称已核对双仓。');
  }
  const repositories = { studio: main, workbench: repositorySnapshot(wb) };
  const sha256 = createHash('sha256').update(JSON.stringify(repositories)).digest('hex');
  return { ...main, sha256, repositories };
}

export function verifyReview(root, receipt) {
  const snapshot = reviewSnapshot(root);
  if (receipt?.sha256 !== snapshot.sha256) throw Error('缺少当前完整差异的审阅摘要，或送审后有变动');
  if (receipt.readOnly !== true || receipt.independent !== true ||
      receipt.fullDiff !== true || receipt.links !== true || receipt.unresolved !== 0) {
    throw Error('独立只读审阅未完成，须核对完整差异及链接并处理未决项');
  }
  if (snapshot.repositories && Object.entries(snapshot.repositories).some(([k,v]) =>
      receipt.repositories?.[k]?.sha256 !== v.sha256)) throw Error('双仓审阅需分别回传工作室和工作台差异摘要');
  if (snapshot.repositories?.workbench.changed) {
    const tests=receipt.repositories.workbench.tests;
    if (typeof tests?.scope!=='string' || !tests.scope.trim() || !Number.isSafeInteger(tests.passed) ||
        tests.passed<1 || tests.failed!==0 || (tests.skipped??0)!==0) {
      throw Error('工作台有差异，回传本次实跑范围与结果 repositories.workbench.tests {scope,passed,failed,skipped}，不得用根仓用例代替。');
    }
  }
  return snapshot;
}

async function runFullSuite(root) {
  const dir = path.join(root, '工作室', '测试');
  const files = fs.readdirSync(dir, {withFileTypes:true})
    .filter(f => f.name.endsWith('.test.mjs')).map(f => {
      if (!f.isFile()) throw Error('测试文件不可核实：' + f.name);
      return path.join(dir,f.name);
    }).sort();
  if (!files.length) throw Error('未发现完整回归套件');
  const pending = new Set(files);
  let total, verified = 0;
  const tests = run({files, concurrency:1});
  tests.on('test:summary', event => {
    if (!event.file) total = event;
    else if (event.success && event.counts.tests > 0 && pending.delete(event.file)) verified += event.counts.tests;
  });
  for await (const chunk of tests.compose(spec)) process.stdout.write(chunk);
  if (pending.size) throw Error('测试文件失败、未执行或没有用例：' + [...pending].map(f => path.basename(f)).join('、'));
  if (!total?.success || total.counts.tests !== verified || total.counts.passed !== verified ||
      total.counts.skipped || total.counts.todo || total.counts.cancelled) {
    throw Error('全量验收要求所有用例通过，不得跳过或待办');
  }
  return { files:files.length, passed:verified };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), root = process.cwd();
    if (args.length === 0) console.log(JSON.stringify(reviewSnapshot(root)));
    else if (args.length === 1 && args[0] === '--验收') {
      const receipt = JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/u,''));
      verifyReview(root, receipt);
      const report = auditContextGovernance(root);
      if (!report.ok || report.brokenLinks.length) throw Error('上下文审计或断链检查未通过');
      const suite = await runFullSuite(root);
      const after = verifyReview(root, receipt);
      console.log(JSON.stringify({ status:'prechecked', sha256:after.sha256, ...(after.repositories?.workbench.changed?{workbench:receipt.repositories.workbench.tests}:{}), brokenLinks:report.brokenLinks.length, skillBytes:report.totalBytes, suite }));
    } else throw Error('不传参数生成送审摘要。--验收 从标准输入读取独立复核回执并运行全测。');
  } catch (e) {
    console.error(e instanceof SyntaxError ? '无效的复核回执' : e.message);
    process.exitCode = 1;
  }
}
