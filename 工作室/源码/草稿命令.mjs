// 只允许同步检查与空草稿管线实际构造的 argv。按参数逐项检查，正文里的命令字不参与匹配。
const value = s => typeof s === 'string' && s.trim() !== '' && !s.trimStart().startsWith('-');
const fixedCommands = [
  ['points', 'balance', '--json'],
  ['workspaces', 'list', '--limit', '20', '--search', value, '--json'],
  ['workspace', 'assets', 'list', value, '--json'],
  ['upload', 'resource', value, '--json'],
  ['workspace', 'create', '--name', value, '--language', 'zh', '--json'],
  ['workspace', 'canvas', 'create', value, '--input', value, '--idempotency-key', value, '--json'],
  ['workspace', 'open', value, '--no-browser', '--json'],
];

function matches(argv, pattern) {
  return argv.length === pattern.length &&
    pattern.every((part, i) => part === value ? value(argv[i]) : part === argv[i]);
}

function isDraftUpdate(argv) {
  if (!matches(argv.slice(0, 5), ['workspace', 'canvas', 'node', 'update', value]) ||
      !matches(argv.slice(-3), ['--json', '--workspace-id', value])) return false;

  // 顺序与 buildSafeNodeUpdate 一致。允许清空旧稿正文，模型和参考各只能选一种写法。
  let i = 5;
  if (argv[i] === '--prompt') {
    if (argv[i + 1] !== '' && !value(argv[i + 1])) return false;
    i += 2;
  }
  const modelFlag = argv[i] === '--model-id' ? '--model-id' : '--model';
  for (const flag of [modelFlag, '--ratio', '--resolution', '--duration', '--quality']) {
    if (argv[i] === flag) {
      if (!value(argv[i + 1])) return false;
      i += 2;
    }
  }
  if (argv[i] === '--reference') {
    if (!value(argv[++i])) return false;
    while (value(argv[i])) i++;
  } else if (argv[i] === '--clear-references') {
    i++;
  }
  return i === argv.length - 3;
}

export function assertDraftCommand(args) {
  const argv = Array.isArray(args) ? [...args] : [];
  if (argv.every(s => typeof s === 'string' && !s.includes('\0')) &&
      (fixedCommands.some(pattern => matches(argv, pattern)) || isDraftUpdate(argv))) return argv;
  throw Error('OiiOii 仅允许同步查询、上传参考和维护空草稿，禁止代点或触发付费生成。');
}
