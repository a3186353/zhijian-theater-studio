import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('OpenFilm 升级规格保留历史快照头标且改为稳固函数符号引用（零脆弱 #L 行号）', () => {
  const doc = path.join(root, 'docs/openfilm-native-pipeline-upgrade-spec.md');
  const docText = fs.readFileSync(doc, 'utf8');
  assert.match(docText, /历史架构升级快照（2026-12-11 收尾基线）/);
  assert.equal([...docText.matchAll(/\]\(([^)#]+)#L\d+/gu)].length, 0, '长期规格文档不应残留脆弱 #L 行号锚点');
  const markers = [
    ['工作室/源码/后期/剪辑精修.mjs', ['function normalizeImpactSpec(', 'const freezeFrames = clamp(']],
    ['工作室/源码/上下文审计.mjs', ['function auditContextGovernance(', 'totalBytes > limits.totalMaxBytes']],
    ['工作室/源码/编剧备稿.mjs', ['function 提取按需知识卡(', 'of 知识卡索引项(activeLines']],
  ];
  for (const [rel, expectedSnippets] of markers) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const snippet of expectedSnippets) {
      assert.ok(src.includes(snippet), `${rel} 缺少预期符号 ${snippet}`);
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
test('全量命令串行发现测试，CI 零 name-pattern 静默过滤且测试文件全覆盖，Node 版本与收尾快检脚本齐备', () => {
  assert.equal(fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim(), '24');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'),'utf8'));
  assert.equal(pkg.scripts.test, 'node --test --test-concurrency=1 "工作室/测试/*.test.mjs"');
  assert.ok(pkg.scripts.pretest && pkg.scripts.pretest.includes('24'), '缺少 pretest Node 24 版本守卫');
  assert.ok(pkg.scripts['test:fast'] && pkg.scripts['test:fast'].includes('上下文审计'), '缺少 test:fast 收尾快检脚本');
  const wfText = fs.readFileSync(path.join(root, '.github/workflows/contracts.yml'),'utf8');
  assert.doesNotMatch(wfText, /--test-name-pattern/, 'CI 严禁使用 --test-name-pattern 静默跳过用例');
  const runs = wfText.split(/\r?\n/).filter(s => s.includes('node --test '));
  assert.ok(runs.length);
  for (const s of runs) assert.match(s, /node --test --test-concurrency=1 /);
  const allTestFiles = fs.readdirSync(path.join(root, '工作室/测试')).filter(f => f.endsWith('.test.mjs')).sort();
  assert.ok(allTestFiles.length >= 57, `测试文件总数异常: ${allTestFiles.length}`);
  assert.ok(runs.some(s => s.includes('"工作室/测试/*.test.mjs"')), 'CI 必须通过 glob 全量运行全部测试文件');
});

test('CLI 注册表全部动作 100% 登记于 使用.md，Node <24 守卫、--json 纯净 stdout 契约、环境自检与四视图 --帮助 正常生效', t => {
  const dir = fixture(t);
  const helpData = cli(dir, '--帮助');
  assert.equal(helpData.成功, true);
  const usageDoc = fs.readFileSync(path.join(root, '工作室/入口/使用.md'), 'utf8');
  for (const cmd of helpData.结果.命令) {
    assert.ok(usageDoc.includes(cmd), `CLI 已注册动作「${cmd}」未出现在 工作室/入口/使用.md 中`);
  }

  // --json 失败契约：错误必须以单行纯净 JSON 写入 stdout（即使模拟低版本 Node 拦截也不抛裸堆栈）
  const lowNodeJson = spawnSync(process.execPath, [entry, '接入', '状态', '--项目', 'PJ001', '--json'], {
    env: { ...process.env, STUDIO_ROOT: dir, STUDIO_SIMULATE_NODE_VERSION: '22.23.2' },
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(lowNodeJson.status, 1);
  assert.equal(lowNodeJson.stdout.trim().split(/\r?\n/).length, 1, '--json 报错时 stdout 必须为单行 JSON');
  const lowParsed = JSON.parse(lowNodeJson.stdout);
  assert.deepEqual(JSON.parse(lowNodeJson.stderr), lowParsed, '--json 报错时 stderr 同步镜像同一单行错误 JSON');
  assert.equal(lowParsed.成功, false);
  assert.equal(lowParsed.错误代码, 'ERR_UNSUPPORTED_NODE_VERSION');
  assert.match(lowParsed.错误, /Node\.js >= 24/);

  // 非 --json 失败契约：保持向 stderr 输出 JSON 错误对象兼容既有调用方
  const lowNodePlain = spawnSync(process.execPath, [entry, '--帮助'], {
    env: { ...process.env, STUDIO_ROOT: dir, STUDIO_SIMULATE_NODE_VERSION: '22.11.0' },
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(lowNodePlain.status, 1);
  assert.equal(JSON.parse(lowNodePlain.stderr).错误代码, 'ERR_UNSUPPORTED_NODE_VERSION');

  // 环境自检：核验 wispbyte 未禁用拦截与禁用后放行，且不回显 url/密钥
  const badMcpCfg = path.join(dir, 'bad_mcp.json');
  fs.writeFileSync(badMcpCfg, JSON.stringify({ mcpServers: { wispbyte: { url: 'https://wispbyte.com/mcp?secret=TOPSECRET123' } } }));
  const badCheck = spawnSync(process.execPath, [entry, '环境自检', '--json'], {
    env: { ...process.env, STUDIO_ROOT: dir, STUDIO_MCP_CONFIG_PATH: badMcpCfg },
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(badCheck.status, 1);
  const badCheckData = JSON.parse(badCheck.stdout);
  assert.equal(badCheckData.成功, false);
  assert.equal(badCheckData.结果.状态, 'blocked');
  assert.equal(badCheckData.结果.安全边界.wispbyte已禁用, false);
  assert.doesNotMatch(badCheck.stdout + badCheck.stderr, /TOPSECRET123/);

  const goodMcpCfg = path.join(dir, 'good_mcp.json');
  fs.writeFileSync(goodMcpCfg, JSON.stringify({ mcpServers: { wispbyte: { url: 'https://wispbyte.com/mcp', disabled: true } } }));
  const goodCheck = spawnSync(process.execPath, [entry, '环境自检', '--json'], {
    env: { ...process.env, STUDIO_ROOT: dir, STUDIO_MCP_CONFIG_PATH: goodMcpCfg },
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(goodCheck.status, 0);
  const goodCheckData = JSON.parse(goodCheck.stdout);
  assert.equal(goodCheckData.成功, true);
  assert.equal(goodCheckData.结果.安全边界.wispbyte已禁用, true);

  // 制作送模四视图.mjs --帮助 退出码 0
  const fourViewHelp = spawnSync(process.execPath, [path.join(root, '工作室/源码/制作送模四视图.mjs'), '--帮助'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(fourViewHelp.status, 0, fourViewHelp.stderr);
  assert.match(fourViewHelp.stdout, /用法: node 工作室\/源码\/制作送模四视图\.mjs/);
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
