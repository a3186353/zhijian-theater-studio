import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('OpenFilm 规范保留的源码行号应指到对应处理逻辑', () => {
  const doc = path.join(root, 'docs/openfilm-native-pipeline-upgrade-spec.md');
  const markers = new Map([
    ['剪辑精修.mjs', ['function normalizeImpactSpec(', 'const freezeFrames = clamp(']],
    ['上下文审计.mjs', ['function auditContextGovernance(', 'totalBytes > limits.totalMaxBytes']],
    ['编剧备稿.mjs', ['function 提取按需知识卡(', 'of 知识卡索引项(activeLines']],
  ]);
  for (const [, rel, first, last] of fs.readFileSync(doc,'utf8').matchAll(/\]\(([^)#]+\.mjs)#L(\d+)-L(\d+)\)/gu)) {
    const file = path.resolve(path.dirname(doc), rel);
    const lines = fs.readFileSync(file,'utf8').split(/\r?\n/u);
    assert.ok(+first >= 1 && +first <= +last && +last <= lines.length, rel);
    const section = lines.slice(+first - 1, +last).join('\n');
    for (const marker of markers.get(path.basename(file)) || []) {
      assert.ok(section.includes(marker), rel + ' 行号偏移，未覆盖 ' + marker);
    }
  }
});
const entry = path.join(root, '工作室/入口/工作室.mjs');
function cli(dir, ...args) {
  const r = spawnSync(process.execPath, [entry, ...args, '--json'], {
    env: { ...process.env, STUDIO_ROOT:dir }, cwd:dir, encoding:'utf8', windowsHide:true,
  });
  const data = JSON.parse(r.stdout || r.stderr);
  assert.equal(r.status, data.成功 ? 0 : 1);
  return data;
}
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-cli-'));
  t.after(() => fs.rmSync(tmp, { recursive:true, force:true }));
  return tmp;
}
test('按动作查看参数只返回该动作的类型与请求字段，帮助不初始化项目', t => {
  const dir = fixture(t);
  const help = cmd => cli(dir, ...cmd.split(' '), '--帮助').结果;
  assert.ok(cli(dir, '--help').结果.命令.includes('sync --check'));
  const publish = help('质检 发布核验');
  assert.equal(publish.参数['--正式母版'], 'boolean');
  assert.equal(publish.参数['--视频'], 'string');
  assert.ok(publish.请求字段.includes('正式母版'));
  assert.equal(help('接入 保存版本').必须传请求, true);
  assert.equal(help('接入 保存版本').参数['--文件'], undefined);
  assert.equal(help('接入 导出分章').参数['--导入'], 'string');
  assert.ok(help('接入 导出分章').请求字段.includes('导入编号'));
  assert.equal(help('导演 派生分集').参数['--资产编号'], undefined);
  assert.equal(help('sync --check').参数['--offline'], 'boolean');
  assert.deepEqual(fs.readdirSync(dir), []);
});
test('入口覆盖布尔值时传给真实核验，跨动作开关、请求专用字段和伪命令仍拒绝', t => {
  const dir = fixture(t);
  const run = (name, ...args) => cli(dir, ...name.split(' '), '--项目', 'PJ011', ...args);
  assert.ok(run('接入 初始化', '--名称', '验参').成功);
  fs.writeFileSync(path.join(dir,'项目/PJ011/配置.json'), JSON.stringify({ 正式母版:'false', 视频:'不存在.mp4' }));
  const check = (...args) => run('质检 发布核验', '--请求', '配置.json', ...args);
  assert.match(check().错误, /布尔值/);
  assert.match(check('--正式母版').错误, /找不到待核验视频/);
  assert.match(run('接入 状态', '--正式母版').错误, /不接受/);
  assert.match(run('质检 采用', '--资产', '示例').错误, /不接受/);
  assert.match(run('质检 采用').错误, /需要 --请求/);
  assert.match(run('constructor').错误, /未知命令/);
});
test('全量命令串行发现测试，离线工作流中每条测试命令都限并发为一', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'),'utf8'));
  assert.equal(pkg.scripts.test, 'node --test --test-concurrency=1 "工作室/测试/*.test.mjs"');
  const runs = fs.readFileSync(path.join(root, '.github/workflows/contracts.yml'),'utf8')
    .split(/\r?\n/).filter(s => s.includes('node --test '));
  assert.ok(runs.length);
  for (const s of runs) assert.match(s, /node --test --test-concurrency=1 /);
});
const git = (cwd, ...args) => execFileSync('git', ['-c','core.autocrlf=false',...args], { cwd, encoding:'utf8', windowsHide:true });
const excluded = cwd => git(cwd, 'ls-files', '-ci', '-z', '--exclude-per-directory=.gitignore',
  ...['/项目/','/素材库/','/任务记录/','.env','.env.*','*.key','*.pem','*.p12','*.pfx','*.db','*.db-*','*.sqlite*'].map(s => '--exclude='+s))
  .split('\0').filter(Boolean);
test('强制跟踪的本机文件也拒绝，只读索引文件名，不输出凭据内容', t => {
  const dir = fixture(t);
  git(dir,'init','-q');
  fs.writeFileSync(path.join(dir,'.gitignore'),'本机/\n');
  const denied = ['项目/a.txt','本机/a.dat','x/.env.local','x/a.sqlite-wal','x/b.key'];
  for (const f of [...denied,'example.md']) {
    fs.mkdirSync(path.dirname(path.join(dir,f)), { recursive:true });
    fs.writeFileSync(path.join(dir,f),'test');
  }
  git(dir, 'add', '-f', '.');
  assert.deepEqual(excluded(dir).sort(), denied.sort());
  if (fs.existsSync(path.join(root,'.git')) || process.env.GITHUB_ACTIONS === 'true') assert.deepEqual(excluded(root), []);
});
