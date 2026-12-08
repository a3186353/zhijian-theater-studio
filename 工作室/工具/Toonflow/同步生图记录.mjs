import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const defaultTaskRoot = 'D:/stable/data/mediaTasks';
const refreshInterval = 15_000;
const staleRunningAfter = 300_000;
const taskFilePattern = /^task[0-9a-f]{32}\.json$/i;
const taskIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const states = new Set(['running', 'interrupted', 'succeeded', 'failed', 'cancelled']);
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.heic', '.bmp', '.tif', '.tiff']);
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23', timeZone: 'Asia/Shanghai',
});

function parseArgs(args) {
  const options = { taskRoot: defaultTaskRoot, watch: false };
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === '--watch') {
      options.watch = true;
      continue;
    }
    if (key === '--workspace' || key === '--task-root') {
      const value = args[++index];
      if (!value || !path.isAbsolute(value)) throw new Error(`${key} 需要绝对路径`);
      options[key === '--workspace' ? 'workspace' : 'taskRoot'] = value;
      continue;
    }
    if (key === '--host-pid') {
      const value = args[++index];
      if (!/^\d{1,10}$/.test(value ?? '') || Number(value) < 1 || Number(value) > 2_147_483_647) {
        throw new Error('--host-pid 需要有效的进程编号');
      }
      options.hostPid = Number(value);
      continue;
    }
    throw new Error(`未知参数 ${key}`);
  }
  if (!options.workspace) throw new Error('请通过 --workspace 指定 Toonflow 工作区绝对路径');
  if (options.hostPid && !options.watch) throw new Error('--host-pid 与 --watch 一起使用');
  return options;
}

function identity(value) {
  const normalizedPath = path.normalize(value);
  const normalized = normalizedPath === path.parse(normalizedPath).root ? normalizedPath : normalizedPath.replace(/[\\/]$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

async function lstatIfExists(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) return '';
  const parts = value.split(/[\\/]/);
  if (parts.some(part => !part || /[\u0000-\u001f\u007f:<>"|?*]/.test(part)
    || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return '';
  const relative = parts.join('/');
  return /^[=+@-]/.test(relative) ? `./${relative}` : relative;
}

async function verifyLocalImage(workspace, relative) {
  if (!relative || !imageExtensions.has(path.extname(relative).toLowerCase())) return null;
  let fullPath = workspace;
  const parts = relative.replace(/^\.\//, '').split('/');
  for (const [index, part] of parts.entries()) {
    fullPath = path.join(fullPath, part);
    const stats = await lstatIfExists(fullPath);
    if (!stats || stats.isSymbolicLink()) return null;
    if (index < parts.length - 1 ? !stats.isDirectory() : !stats.isFile() || stats.size === 0) return null;
  }
  if (identity(await realpath(fullPath)) !== identity(fullPath)) return null;
  return fullPath;
}

async function verifiedPath(workspace, record) {
  const results = Array.isArray(record.result?.data) ? record.result.data : [];
  for (const result of results) {
    if (result?.mediaType !== 'image' || !result.mimeType?.startsWith?.('image/')) continue;
    const relative = safeRelative(result.path);
    if (await verifyLocalImage(workspace, relative)) return relative;
  }

  const files = Array.isArray(record.checkpoint?.files) ? record.checkpoint.files : [];
  const taskStem = `image${record.taskId.replaceAll('-', '')}`.toLowerCase();
  for (const file of files) {
    if (file?.mediaType !== 'image' || !file.mimeType?.startsWith?.('image/')
      || !Number.isSafeInteger(file.index) || file.index < 0 || !/^[0-9a-f]{64}$/.test(file.hash ?? '')) continue;
    const relative = safeRelative(file.path);
    const filename = path.basename(relative, path.extname(relative)).toLowerCase();
    if (filename !== `${taskStem}${file.index}`) continue;
    const fullPath = await verifyLocalImage(workspace, relative);
    if (!fullPath) continue;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(fullPath)) hash.update(chunk);
    if (hash.digest('hex') === file.hash) return relative;
  }
  return '';
}

function safeIdentifier(value) {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N} _./:-]{0,159}$/u.test(value)
    || /:\s*\/\/|^(?:bearer |sk-[\w-]{12,}|b64:)/i.test(value)) return '';
  return value;
}

function upstreamId(record) {
  const receipt = record.checkpoint?.providerData;
  const isApiMart = record.request?.providerId === 'apiMart'
    && receipt?.kind === 'media'
    && receipt.mediaType === 'image'
    && receipt.model === record.request.modelId
    && ['1', '2'].includes(receipt.region);
  const isLocalResumable = (record.request?.providerId === 'newApiImageResumable' || typeof receipt?.brokerUrl === 'string')
    && typeof receipt?.taskId === 'string';
  if (!isApiMart && !isLocalResumable) return '';
  const value = receipt.taskId;
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value) && !/^sk-/i.test(value) ? value : '';
}

function describe(record, localPath, remoteId, stuck) {
  if (localPath) return `本地图片：${localPath}。可在原图片节点的历史记录中找回。`;
  if (record.state === 'succeeded') return '后台记录成功，当前找不到对应的本地图片。可先查原节点的历史记录。';
  if (record.state === 'cancelled') return '后台标记已取消，未找到本地图片。重试前先核对供应商是否接单或扣费。';
  if ([408, 504].includes(record.result?.code) || /超时|timed?\s*out|\btimeout\b/i.test(record.result?.message ?? '')) {
    return '请求超时，任务结果待确认。重试前先核对供应商是否接单或扣费。';
  }
  if (record.state === 'interrupted') return '任务中断，结果待确认。重试前先核对供应商或回原节点复查。';
  if (record.state === 'running') {
    if (stuck) return '长时间未取得上游任务号或本地图。先核对供应商和原节点状态。';
    return '等待生成结果。可回原节点查看进度。';
  }
  return remoteId ? '后台记录失败，可用上游任务号核对处理结果。' : '后台记录失败。请查看原节点和供应商日志确认原因。';
}

async function projectTask(workspace, record, now) {
  const localPath = await verifiedPath(workspace, record);
  const remoteTaskId = upstreamId(record);
  const nodeId = safeIdentifier(record.nodeId);
  const canvas = safeRelative(record.canvasPath);
  const end = record.state === 'running' ? now : record.updatedAt;
  const stuck = !localPath && !remoteTaskId && (record.state === 'interrupted'
    || record.state === 'running' && now - record.createdAt >= staleRunningAfter);
  return {
    taskId: record.taskId,
    createdAt: record.createdAt,
    time: dateFormat.format(record.createdAt),
    mediaType: 'image',
    providerId: safeIdentifier(record.request?.providerId),
    modelId: safeIdentifier(record.request?.modelId),
    state: record.state,
    elapsedSeconds: Math.max(0, Math.round((end - record.createdAt) / 1000)),
    remoteTaskId: remoteTaskId || '—',
    message: [describe(record, localPath, remoteTaskId, stuck), `本地任务号 ${record.taskId}`,
      nodeId && `节点 ${nodeId}`, canvas && `画布 ${canvas}`].filter(Boolean).join(' · '),
    stuck,
    nodeId,
    canvas,
    ...(localPath ? { path: localPath } : {}),
  };
}

async function taskRecords(taskRoot, workspace) {
  const workspaceHash = createHash('sha256').update(identity(workspace)).digest('hex');
  const taskDirectory = path.join(taskRoot, `workspace${workspaceHash}`);
  const directoryStats = await lstatIfExists(taskDirectory);
  if (!directoryStats) return null;
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()
    || identity(await realpath(taskDirectory)) !== identity(taskDirectory)) throw new Error('Toonflow 任务目录不是普通的工作区目录');

  const tasks = [];
  const entries = await readdir(taskDirectory, { withFileTypes: true });
  for (const entry of entries) {
    if (!taskFilePattern.test(entry.name)) continue;
    const filename = path.join(taskDirectory, entry.name);
    if (!entry.isFile() || identity(await realpath(filename)) !== identity(filename)) {
      throw new Error(`无法安全读取任务记录 ${entry.name}`);
    }
    let record;
    try {
      record = JSON.parse(await readFile(filename, 'utf8'));
    } catch {
      throw new Error(`暂时无法读取完整的任务记录 ${entry.name}`);
    }
    if (!record || typeof record.cwd !== 'string') throw new Error(`无效的任务记录 ${entry.name}`);
    if (identity(record.cwd) !== identity(workspace) || record.mediaType !== 'image') continue;
    if (record.version !== 1 || !taskIdPattern.test(record.taskId ?? '') || !states.has(record.state)
      || `task${record.taskId.replaceAll('-', '')}.json`.toLowerCase() !== entry.name.toLowerCase()
      || ![record.createdAt, record.updatedAt].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15)) {
      throw new Error(`无效的图片任务记录 ${entry.name}`);
    }
    tasks.push(record);
  }
  return tasks.sort((left, right) => right.createdAt - left.createdAt || left.taskId.localeCompare(right.taskId)).slice(0, 500);
}

async function saveSnapshot(workspace, snapshot) {
  const directory = path.join(workspace, 'assets');
  await mkdir(directory, { recursive: true });
  const stats = await lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink() || identity(await realpath(directory)) !== identity(directory)) {
    throw new Error('工作区 assets 目录不是普通目录');
  }
  const destination = path.join(directory, 'mediaTasksHistory.json');
  const existing = await lstatIfExists(destination);
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('提交记录快照不是普通文件');
  const temporary = path.join(directory, `.mediaTasksHistory-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function hostAlive(pid) {
  if (!pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('同步生图记录.mjs --workspace <绝对路径> [--task-root <绝对路径>] [--watch [--host-pid <编号>]]');
    return;
  }
  const options = parseArgs(args);
  const workspace = await realpath(options.workspace);
  if (!(await lstat(workspace)).isDirectory()) throw new Error('指定的 Toonflow 工作区不是目录');

  let lastError = '';
  let lastSnapshot = '';
  let lastWriteAt = 0;
  let wroteEmpty = false;
  do {
    if (!hostAlive(options.hostPid)) return;
    try {
      const taskRoot = await realpath(options.taskRoot);
      if (!(await lstat(taskRoot)).isDirectory()) throw new Error('指定的 Toonflow 任务根目录不是目录');
      const records = await taskRecords(taskRoot, workspace);
      const existing = path.join(workspace, 'assets', 'mediaTasksHistory.json');
      if (records === null && !wroteEmpty && await lstatIfExists(existing)) {
        throw new Error('暂未找到该工作区的任务目录，保留原快照');
      }
      const now = Date.now();
      const tasks = [];
      for (const record of records ?? []) tasks.push(await projectTask(workspace, record, now));
      const digest = createHash('sha256').update(JSON.stringify(tasks)).digest('hex');
      if (digest !== lastSnapshot || now - lastWriteAt >= 60_000 || !(await lstatIfExists(existing))) {
        await saveSnapshot(workspace, { generatedAt: now, tasks });
        if (!options.watch || !lastWriteAt || lastError) console.log(`已同步 ${tasks.length} 条图片提交记录`);
        lastSnapshot = digest;
        lastWriteAt = now;
        wroteEmpty = tasks.length === 0;
      }
      lastError = '';
    } catch (error) {
      if (!options.watch) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) console.error(`同步暂缓，保留上一份完整快照。${message}`);
      lastError = message;
    }
    if (options.watch) await delay(refreshInterval);
  } while (options.watch);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
