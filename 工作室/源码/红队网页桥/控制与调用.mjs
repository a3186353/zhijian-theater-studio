import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const studioRoot = path.resolve(here, '..', '..', '..');
const serverScript = path.join(here, '服务.mjs');
const logDir = path.join(studioRoot, '工作室', '缓存', '运行日志', '红队网页桥');
const recordPath = path.join(logDir, '服务进程.json');
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 18765;
const DEFAULT_COOLDOWN_MS = 6000;
const DEFAULT_MAX_CONCURRENT = 2;
const BRIDGE_HEADERS = Object.freeze({ 'X-Studio-Bridge': '1' });
const clampConcurrent = (val) => {
  const n = Number(val);
  return Math.min(2, Math.max(1, Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_CONCURRENT));
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const DEFAULT_REDTEAM_SYSTEM = '请调用你的红队审查 Skill，审查以下待审材料。';
export const DEFAULT_REVIEW_MODEL = 'carbon';

export function resolveReviewModelMode(raw) {
  if (raw === undefined || raw === null) return DEFAULT_REVIEW_MODEL;
  const val = String(raw).trim();
  if (!val) return DEFAULT_REVIEW_MODEL;
  if (/^(keep|none|current|保持)$/i.test(val)) return '';
  return val;
}

export async function requestReviewWithFallback(fetchFn, baseUrl, payload, { timeoutMs = 180000 } = {}) {
  const sendOnce = async body => {
    const res = await fetchFn(`${baseUrl}review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...BRIDGE_HEADERS },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs + 80000),
    });
    const data = await res.json();
    return { res, data };
  };

  let { res, data } = await sendOnce(payload);
  let fallbackUsed = false;
  const requestedMode = String(payload?.modelMode || '').trim();
  const isCarbonLike = /^(carbon|pro|gemini-web-carbon|gemini-web-pro)$/i.test(requestedMode);

  if ((!res.ok || !data?.ok) && data?.code === 'MODEL_NOT_FOUND' && isCarbonLike) {
    console.error(`[红队网页桥] ${requestedMode} 档位当前不可用，已自动顺位回退至 neon（4 Neon）重发。`);
    ({ res, data } = await sendOnce({ ...payload, modelMode: 'neon' }));
    fallbackUsed = true;
  }

  if (!res.ok || !data?.ok) {
    throw new Error(`[${data?.code || res.status}] ${data?.error || '网页盲审失败'}`);
  }
  return { data, fallbackUsed };
}

function psQuote(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function runPS(source) {
  return execFileSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new();$ErrorActionPreference="Stop";' + source,
  ], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function trackedProcess(record) {
  const id = Number(record?.PID);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  try {
    const info = JSON.parse(runPS(
      '$p=Get-Process -Id ' + id + ';' +
      '[pscustomobject]@{PID=$p.Id;Path=$p.Path;StartedUTC=$p.StartTime.ToUniversalTime().ToString("o")}|ConvertTo-Json -Compress'
    ));
    if (record.StartedUTC && Date.parse(info.StartedUTC) !== Date.parse(record.StartedUTC)) return null;
    if (record.ExecPath && String(info.Path).toLowerCase() !== String(record.ExecPath).toLowerCase()) return null;
    return info;
  } catch {
    return null;
  }
}

function readRecord() {
  return fs.existsSync(recordPath) ? JSON.parse(fs.readFileSync(recordPath, 'utf8').replace(/^\uFEFF/, '')) : null;
}

function writeRecord(value) {
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(recordPath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function fetchHealth(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}health`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.status === 'ok' ? body : null;
  } catch {
    return null;
  }
}

async function start(port = DEFAULT_PORT, cooldownMs = DEFAULT_COOLDOWN_MS, maxConcurrent = DEFAULT_MAX_CONCURRENT) {
  const safeConcurrent = clampConcurrent(maxConcurrent);
  const baseUrl = `http://${DEFAULT_HOST}:${port}/`;
  const previous = readRecord();
  const running = await fetchHealth(baseUrl);
  if (running) {
    return { started: false, alreadyRunning: true, url: baseUrl, health: running };
  }
  if (trackedProcess(previous)) {
    throw new Error('记录的桥接进程仍在启动或端口无响应，请先查运行日志或运行 stop 后重试');
  }

  fs.mkdirSync(logDir, { recursive: true });
  const cmdLine = `"${process.execPath}" "${serverScript}" --host ${DEFAULT_HOST} --port ${port} --cooldown-ms ${cooldownMs} --max-concurrent ${safeConcurrent} --log-dir "${logDir}"`;
  const pidRaw = runPS(
    '$si = New-CimInstance -ClassName Win32_ProcessStartup -Namespace root/cimv2 -ClientOnly -Property @{ ShowWindow = [uint16]0 };' +
    '$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ' + psQuote(cmdLine) + '; CurrentDirectory = ' + psQuote(studioRoot) + '; ProcessStartupInformation = $si };' +
    'if ($res.ReturnValue -ne 0) { throw ("WMI Win32_Process.Create 失败，返回码: " + $res.ReturnValue) };' +
    '$res.ProcessId'
  );
  const createdPid = Number(pidRaw);

  let info = null;
  for (let i = 0; i < 30 && !info; i++) {
    info = trackedProcess({ PID: createdPid });
    if (!info) await pause(100);
  }
  if (!info) {
    throw new Error('已拉起桥接服务但无法核实进程 PID，请查运行日志');
  }

  writeRecord({
    ...info,
    ExecPath: info.Path,
    Script: serverScript,
    Host: DEFAULT_HOST,
    Port: port,
    MaxConcurrent: safeConcurrent,
    MinIntervalMs: cooldownMs,
    Status: 'starting',
  });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const h = await fetchHealth(baseUrl);
    if (h) {
      writeRecord({ ...readRecord(), Status: 'running', ReadyUTC: new Date().toISOString() });
      return { started: true, url: baseUrl, health: h };
    }
    await pause(150);
  }
  throw new Error('红队网页桥启动超时，请查看 工作室/缓存/运行日志/红队网页桥/服务.stderr.log');
}

async function stop() {
  const record = readRecord();
  const info = trackedProcess(record);
  if (!info) {
    return { stopped: false, message: '没有可核实的运行中红队网页桥进程；未停止其他进程' };
  }
  runPS(
    '$p=Get-Process -Id ' + info.PID + ';$null=$p.Handle;' +
    'if($p.StartTime.ToUniversalTime().ToString("o") -ne ' + psQuote(info.StartedUTC) + '){throw "进程身份已变化"};' +
    '$p.Kill();if(-not $p.WaitForExit(5000)){throw "停止超时"}'
  );
  writeRecord({ ...record, Status: 'stopped', StoppedUTC: new Date().toISOString() });
  return { stopped: true, pid: info.PID };
}

async function reloadExt(port = DEFAULT_PORT) {
  const baseUrl = `http://${DEFAULT_HOST}:${port}/`;
  const health = await fetchHealth(baseUrl);
  if (!health) {
    throw new Error('本地红队网页桥尚未启动，无法发送热重载指令');
  }
  const res = await fetch(`${baseUrl}bridge/reload-extension`, {
    method: 'POST',
    headers: { ...BRIDGE_HEADERS },
    signal: AbortSignal.timeout(5000),
  });
  const data = await res.json();
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `热重载请求失败 (${res.status})`);
  }
  return data;
}

/**
 * 规整发往 Gemini 网页 Quill 富文本编辑器的提示词：
 * 统一换行并压掉多余空行，超长多段文本折叠单空行，避免生成数百个 <p><br></p> 节点导致粘贴卡顿或延迟提交。
 */
export function compactPromptForWeb(raw) {
  const normalized = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const lines = normalized.split('\n');
  const blankCount = lines.filter(l => l.trim() === '').length;
  if (normalized.length > 8000 && blankCount > 40) {
    return lines.filter(l => l.trim() !== '').join('\n');
  }
  return normalized;
}

function readTextFile(filePath, label) {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(studioRoot, filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`找不到${label}文件: ${abs}`);
  }
  return { abs, text: fs.readFileSync(abs, 'utf8').trim() };
}

function normalizeGemUrl(raw) {
  const val = typeof raw === 'string' ? raw.trim() : '';
  if (!val) return '';
  if (val.startsWith('https://')) return val;
  return `https://gemini.google.com/gem/${val.replace(/^\/+/, '')}`;
}

async function review(values) {
  const port = values['端口'] ? Number(values['端口']) : DEFAULT_PORT;
  const baseUrl = `http://${DEFAULT_HOST}:${port}/`;
  const cooldownMs = values['冷却'] ? Number(values['冷却']) : DEFAULT_COOLDOWN_MS;
  const maxConcurrent = clampConcurrent(values['并发']);

  if (!values['剧本'] && !values['分镜'] && !values['备稿包'] && !values['原著']) {
    throw new Error('至少需要通过 --剧本、--分镜、--备稿包 或 --原著 指定 1 份待审文件');
  }

  let health = await fetchHealth(baseUrl);
  if (!health) {
    const started = await start(port, cooldownMs, maxConcurrent);
    health = started.health;
  }

  const promptHeader = values['提示文件']
    ? readTextFile(values['提示文件'], '自定义提示词').text
    : (values['提示'] ? String(values['提示']).trim() : DEFAULT_REDTEAM_SYSTEM);

  const sections = [promptHeader];
  if (values['原著']) sections.push(`## 【原著备稿参考】\n${readTextFile(values['原著'], '原著').text}`);
  if (values['备稿包']) sections.push(`## 【《备稿包》约束】\n${readTextFile(values['备稿包'], '备稿包').text}`);
  if (values['剧本']) sections.push(`## 【待审分场剧本】\n${readTextFile(values['剧本'], '剧本').text}`);
  if (values['分镜']) sections.push(`## 【待审分镜与视频提示词】\n${readTextFile(values['分镜'], '分镜').text}`);

  const fullPrompt = compactPromptForWeb(sections.join('\n\n---\n\n'));
  const timeoutSec = values['超时'] ? Number(values['超时']) : 180;
  const timeoutMs = Math.max(20000, timeoutSec * 1000);
  const requestedModel = resolveReviewModelMode(values['模型']);

  const { data, fallbackUsed } = await requestReviewWithFallback(fetch, baseUrl, {
    prompt: fullPrompt,
    targetUrl: normalizeGemUrl(values['gem']),
    modelMode: requestedModel,
    notebookName: values['笔记'] ? String(values['笔记']).trim() : '',
    resetChat: !values['复用对话'],
    timeoutMs,
  }, { timeoutMs });

  if (values['输出']) {
    const outAbs = path.isAbsolute(values['输出']) ? values['输出'] : path.resolve(studioRoot, values['输出']);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const modelLine = fallbackUsed
      ? 'neon（carbon 不可用自动顺位回退）'
      : (data.modelMode || requestedModel || '默认');
    const header = `# 红队网页盲审回执\n\n- 来源页面：${data.pageUrl || 'https://gemini.google.com/app'}\n- 模型档位：${modelLine}\n- 生成时间：${new Date().toISOString()}\n\n---\n\n`;
    fs.writeFileSync(outAbs, header + data.reply + '\n', 'utf8');
  }

  console.log(data.reply);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      剧本: { type: 'string' },
      原著: { type: 'string' },
      备稿包: { type: 'string' },
      分镜: { type: 'string' },
      提示: { type: 'string' },
      提示文件: { type: 'string' },
      gem: { type: 'string' },
      模型: { type: 'string' },
      笔记: { type: 'string' },
      并发: { type: 'string' },
      输出: { type: 'string' },
      超时: { type: 'string' },
      端口: { type: 'string' },
      冷却: { type: 'string' },
      复用对话: { type: 'boolean' },
      help: { type: 'boolean' },
      帮助: { type: 'boolean' },
    },
  });

  const mode = positionals[0] || 'status';
  if (values.help || values['帮助']) {
    console.log(JSON.stringify({
      用法: 'node 工作室/源码/红队网页桥/控制与调用.mjs <start|stop|status|reload-ext|review> [参数]',
      示例: 'node 工作室/源码/红队网页桥/控制与调用.mjs review --剧本 <剧本.md> [--原著 <章.md>] [--模型 carbon|neon|hydrogen（默认优先 carbon）] [--gem <Gem链接或ID>] [--笔记 <NotebookLM名称>] [--输出 <回执.md>]',
    }, null, 2));
    return;
  }

  if (mode === 'start') {
    const port = values['端口'] ? Number(values['端口']) : DEFAULT_PORT;
    const cooldownMs = values['冷却'] ? Number(values['冷却']) : DEFAULT_COOLDOWN_MS;
    const maxConcurrent = clampConcurrent(values['并发']);
    console.log(JSON.stringify(await start(port, cooldownMs, maxConcurrent), null, 2));
    return;
  }

  if (mode === 'stop') {
    console.log(JSON.stringify(await stop(), null, 2));
    return;
  }

  if (mode === 'reload-ext') {
    const port = values['端口'] ? Number(values['端口']) : DEFAULT_PORT;
    console.log(JSON.stringify(await reloadExt(port), null, 2));
    return;
  }

  if (mode === 'status') {
    const port = values['端口'] ? Number(values['端口']) : DEFAULT_PORT;
    const baseUrl = `http://${DEFAULT_HOST}:${port}/`;
    const health = await fetchHealth(baseUrl);
    console.log(JSON.stringify({
      url: baseUrl,
      health,
      extensionConnected: Boolean(health?.extensionConnected),
      process: trackedProcess(readRecord()),
    }, null, 2));
    return;
  }

  if (mode === 'review') {
    await review(values);
    return;
  }

  throw new Error(`未知子命令 ${mode}，仅支持 start / stop / status / reload-ext / review`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
