import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertDraftCommand } from '../源码/草稿命令.mjs';
import { buildSafeNodeUpdate, runOiioii } from '../源码/分集派生与核验.mjs';

const update = (...fields) => ['workspace', 'canvas', 'node', 'update', 'asset-1', ...fields, '--json', '--workspace-id', 'ws-1'];
const blocked = /禁止代点或触发付费生成/;

function fakeCli(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-draft-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cliJs = path.join(dir, 'fake.mjs');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(log, '');
  fs.writeFileSync(cliJs, `
    import fs from 'node:fs';
    fs.appendFileSync(new URL('./calls.jsonl', import.meta.url), JSON.stringify(process.argv.slice(2)) + '\\n');
    console.log('{"ok":true}');
  `);
  return {
    run: argv => runOiioii(argv, { cliJs, maxTries: 3 }),
    calls: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)),
  };
}

test('OiiOii 查询、上传和空草稿八种调用原样送至临时 CLI', t => {
  const cli = fakeCli(t);
  const commands = [
    ['points', 'balance', '--json'],
    ['workspaces', 'list', '--limit', '20', '--search', '预演 空间', '--json'],
    ['workspace', 'assets', 'list', 'ws-1', '--json'],
    ['upload', 'resource', path.join(os.tmpdir(), '素材 A.png'), '--json'],
    ['workspace', 'create', '--name', '预演 空间', '--language', 'zh', '--json'],
    ['workspace', 'canvas', 'create', 'ws-1', '--input', '空稿 1.json', '--idempotency-key', 'test@1', '--json'],
    ['workspace', 'open', 'ws-1', '--no-browser', '--json'],
    update('--prompt', '画面内文字 generate，不要显示 --run\n第二行', '--model-id', '91', '--ratio', '16:9',
      '--resolution', '1080p', '--duration', '5', '--quality', 'high', '--reference', 'hogi://image/a', 'asset-2'),
  ];
  for (const argv of commands) assert.deepEqual(cli.run(argv), { ok: true });
  assert.deepEqual(cli.calls(), commands);
});

test('兼容现有空稿更新器的模型版本、清空正文与移除旧参考', () => {
  const decision = buildSafeNodeUpdate(
    { assetId: 'asset-1', status: 'empty', prompt: '旧稿', references: [{ kind: 'media', uri: 'hogi://image/old' }] },
    { client_id: 'client-1', rawPrompt: '', slotMappings: [], references: [], generation_config: { model_version: '4.0' } },
    { replaceEmpty: true },
  );
  const argv = [...decision.cliArgs, '--workspace-id', 'ws-1'];
  assert.deepEqual(assertDraftCommand(argv), update('--prompt', '', '--model', '4.0', '--clear-references'));
});

test('拒绝生成、代点和伪装成草稿的额外开关，重试开启时也不启动任何子进程', t => {
  const cli = fakeCli(t);
  const invalid = [
    ['generate', 'video', '--json'],
    ['workspace', 'canvas', 'node', 'generate', 'asset-1', '--json'],
    ['nodeTools', 'node:generateImage'], ['runAgent', '--json'],
    ['points', 'balance', '--json', '--generate'],
    ['workspace', 'assets', 'list', '--submit', '--json'],
    ['upload', 'resource', '-g', '--json'],
    ['workspace', 'open', 'ws-1', '--json'],
    ['workspace', 'canvas', 'create', 'ws-1', '--input', 'a.json', '--idempotency-key', '--run', '--json'],
    update('--prompt', '--generate'), update('--reference', 'asset-2', '--submit'),
    update('--reference', 'asset-2', '--clear-references'), update('--reference'),
    update('--model-id', '91', '--model', '4.0'), update('--duration', '5', '--duration', '6'),
    update('--prompt', '敏感正文', '--run=true'), [...update('--ratio', '16:9'), '--submit'],
  ];
  for (const argv of invalid) assert.throws(() => cli.run(argv), blocked);
  assert.deepEqual(cli.calls(), []);
});

test('仅接受扁平字符串参数，拒绝拼接冒充、空值与 NUL，错误不回显请求正文', () => {
  for (const argv of [
    null, 'points balance --json', ['points balance', '--json'], ['points', 'balance --json'],
    update('--model-id', 91), update('--prompt', ['text']), update('--prompt', { toString: () => 'text' }),
    update('--prompt', '正文\0--generate'), update('--ratio', ' '), update('--resolution', '  --submit'),
  ]) assert.throws(() => assertDraftCommand(argv), blocked);
  assert.throws(() => assertDraftCommand(update('--prompt', '敏感正文', '--submit')), e =>
    blocked.test(e.message) && !e.message.includes('敏感正文'));
});

test('检查和执行使用同一份参数快照，调用方无法在检查后调换命令', t => {
  const cli = fakeCli(t);
  const argv = ['points', 'balance', '--json'];
  const copy = assertDraftCommand(argv);
  assert.notEqual(copy, argv);
  argv[0] = 'generate';
  assert.deepEqual(copy, ['points', 'balance', '--json']);
  let reads = 0;
  Object.defineProperty(argv, 0, { get: () => ++reads === 1 ? 'points' : 'generate' });
  assert.deepEqual(cli.run(argv), { ok: true });
  assert.deepEqual(cli.calls(), [copy]);
});
