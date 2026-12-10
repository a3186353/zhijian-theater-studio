import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';

const maxRequestBytes = 80 * 1024 * 1024;
const maxResultBytes = 96 * 1024 * 1024;
const timeoutMs = 5 * 60_000;
const jobRoute = /^\/jobs\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;
const operations = new Set(['generations', 'edits']);
const unknownResult = '任务结果待确认，请按原任务号核对上游，避免重复提交。';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function webUrl(value, allowLoopbackHttp = false) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash ||
    (url.protocol !== 'https:' && !(allowLoopbackHttp && loopback && url.protocol === 'http:'))) {
    throw new Error('需要 HTTPS 地址，HTTP 仅用于本机测试。');
  }
  return url;
}

function config(args) {
  const { values } = parseArgs({ args, options: {
    'data-dir': { type: 'string' },
    port: { type: 'string', default: '0' },
    upstream: { type: 'string' },
    'allow-image-origin': { type: 'string', multiple: true, default: [] },
  } });
  const port = Number(values.port);
  if (!values['data-dir'] || !path.isAbsolute(values['data-dir']) ||
    !/^\d{1,5}$/.test(values.port) || port > 65535 || !values.upstream) {
    throw new Error('用法：生图任务服务.mjs --data-dir <绝对路径> --port <端口> --upstream <接口根地址>');
  }
  const upstream = webUrl(values.upstream, true);
  if (upstream.search) throw new Error('上游接口根地址不可含查询参数。');
  const extraOrigins = values['allow-image-origin'].map(value => {
    const url = webUrl(value);
    if (url.pathname !== '/' || url.search) throw new Error('图片来源须填写 HTTPS origin。');
    return url.origin;
  });
  return {
    directory: values['data-dir'], port, upstream,
    imageOrigins: new Set([upstream.origin, ...extraOrigins]),
    apiKey: process.env.TOONFLOW_IMAGE_UPSTREAM_KEY?.trim(),
  };
}

async function readBody(stream, limit) {
  if (!stream) throw new Error('响应为空。');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of stream) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new HttpError(413, '任务数据超过大小上限。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

async function writeRecord(destination, record, createOnly = false) {
  const temp = `${destination}.${randomUUID()}.tmp`;
  let keepRecoveredTemp = false;
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(record));
      await handle.sync();
    } finally {
      await handle.close();
    }
    // 同目录硬链接仅能创建一次，可避免同任务号并发提交以及双实例重复派单。
    if (createOnly) {
      try {
        await link(temp, destination);
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
      }
    } else {
      let lastErr = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          await rename(temp, destination);
          lastErr = null;
          break;
        } catch (error) {
          lastErr = error;
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code) || attempt === 5) break;
          await new Promise(resolve => setTimeout(resolve, 40 * (attempt + 1)));
        }
      }
      if (lastErr) {
        if (record?.state === 'succeeded') {
          const recovered = `${destination}.recovered.json`;
          await rename(temp, recovered).catch(() => { keepRecoveredTemp = true; });
        }
        throw lastErr;
      }
    }
    return true;
  } finally {
    if (!keepRecoveredTemp) {
      await unlink(temp).catch(() => {});
    }
  }
}

async function readRecord(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function upstreamEndpoint(upstream, operation) {
  const target = new URL(upstream);
  const prefix = target.pathname.replace(/\/+$/, '');
  target.pathname = `${prefix.endsWith('/v1') ? prefix : `${prefix}/v1`}/images/${operation}`;
  return target;
}

async function resultImages(response, options) {
  const result = JSON.parse((await readBody(response.body, maxResultBytes)).toString('utf8'));
  if (result?.error || !Array.isArray(result?.data) || !result.data.length) {
    throw new Error('无可保存的图片结果。');
  }
  const data = [];
  let totalBase64 = 0;
  for (const entry of result.data) {
    let base64 = typeof entry?.b64_json === 'string' ? entry.b64_json.replace(/\s+/g, '') : '';
    if (!base64 && typeof entry?.url === 'string') {
      const url = webUrl(entry.url, true);
      if (!options.imageOrigins.has(url.origin)) throw new Error('图片来源不在允许范围。');
      const image = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (!image.ok || !image.headers.get('content-type')?.toLowerCase().startsWith('image/')) {
        await image.body?.cancel();
        throw new Error('图片未能完整下载。');
      }
      base64 = (await readBody(image.body, Math.floor(maxResultBytes * 3 / 4))).toString('base64');
    }
    if (!/^[a-z\d+/]+={0,2}$/i.test(base64) || base64.length % 4 === 1) {
      throw new Error('上游图片数据无效。');
    }
    totalBase64 += base64.length;
    if (totalBase64 > maxResultBytes) throw new Error('图片结果超过保存上限。');
    data.push({ b64_json: base64 });
  }
  return { ...(Number.isFinite(result.created) && { created: result.created }), data };
}

function send(response, status, body) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function main() {
  const options = config(process.argv.slice(2));
  if (!options.apiKey) {
    console.warn('[生图任务服务预警] 未设置环境变量 TOONFLOW_IMAGE_UPSTREAM_KEY，上游鉴权接口可能返回 401。');
  }
  await mkdir(options.directory, { recursive: true });
  const accepting = new Map();
  const active = new Set();
  const runningRecords = new Map();
  const jobFile = taskId => path.join(options.directory, `${taskId}.json`);

  function view(record) {
    const { requestHash: unused, ...status } = record;
    if (status.state === 'running' && !active.has(record.taskId)) {
      return { ...status, state: 'interrupted', error: unknownResult };
    }
    return status;
  }

  async function dispatch(file, record, operation, body) {
    let final;
    try {
      const headers = { 'content-type': 'application/json' };
      if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
      // 由服务持有上游请求，画布退出只结束它自己的等待。
      const response = await fetch(upstreamEndpoint(options.upstream, operation), {
        method: 'POST', redirect: 'error', headers, body, signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status >= 500 || [408, 409, 425, 429, 499].includes(response.status)) {
          final = { state: 'interrupted', error: `上游 HTTP ${response.status}。${unknownResult}` };
        } else {
          final = { state: 'failed', error: `上游 HTTP ${response.status}，未返回可保存图片。` };
        }
      } else {
        final = { state: 'succeeded', result: await resultImages(response, options) };
      }
    } catch {
      final = { state: 'interrupted', error: unknownResult };
    }
    try {
      await writeRecord(file, { ...record, ...final, updatedAt: Date.now() });
    } catch {
      console.error(`任务 ${record.taskId} 未能保存终态。${unknownResult}`);
    } finally {
      runningRecords.delete(record.taskId);
      active.delete(record.taskId);
    }
  }

  async function accept(taskId, operation, body) {
    const file = jobFile(taskId);
    const requestHash = createHash('sha256').update(`${operation}\n${body}`).digest('hex');
    const record = { taskId, state: 'running', requestHash, createdAt: Date.now() };
    if (await writeRecord(file, record, true)) {
      active.add(taskId);
      runningRecords.set(taskId, record);
      void dispatch(file, record, operation, body);
      return view(record);
    }
    const previous = await readRecord(file);
    if (previous?.requestHash !== requestHash) throw new HttpError(409, '这个任务号已绑定其他输入。');
    return view(previous);
  }

  async function serve(request, response) {
    try {
      const port = server.address().port;
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host) || request.headers.origin) {
        throw new HttpError(403, '请通过本机任务接口访问。');
      }
      const match = jobRoute.exec(request.url ?? '');
      if (!match) throw new HttpError(404, '任务接口不存在。');
      const taskId = match[1].toLowerCase();
      if (request.method === 'GET') {
        await accepting.get(taskId)?.catch(() => {});
        // 在途任务直接从内存读取，避免高频轮询在 Windows 下占用目标文件句柄阻塞终态 rename
        const memRunning = runningRecords.get(taskId);
        if (memRunning && active.has(taskId)) {
          send(response, 200, view(memRunning));
          return;
        }
        const record = await readRecord(jobFile(taskId));
        if (!record || record.state !== 'succeeded') {
          const recovered = await readRecord(`${jobFile(taskId)}.recovered.json`);
          if (recovered && (recovered.state === 'succeeded' || !record)) {
            send(response, 200, view(recovered));
            return;
          }
          if (!record) throw new HttpError(404, '未找到该任务号。');
        }
        send(response, 200, view(record));
        return;
      }
      if (request.method !== 'POST') throw new HttpError(405, '仅支持提交或查询任务。');
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        throw new HttpError(415, '提交需使用 application/json。');
      }
      const raw = await readBody(request, maxRequestBytes);
      let input;
      try {
        input = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new HttpError(400, '生图任务 JSON 无效。');
      }
      const payload = input?.payload;
      if (!operations.has(input?.operation) || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new HttpError(400, '请提供图片接口类型和请求参数。');
      }
      // 等待同任务号的接单记录落盘，然后比对请求摘要。轮询与接单使用同一记录。
      while (accepting.has(taskId)) await accepting.get(taskId).catch(() => {});
      const accepted = accept(taskId, input.operation, JSON.stringify(payload));
      accepting.set(taskId, accepted);
      try {
        send(response, 202, await accepted);
      } finally {
        accepting.delete(taskId);
      }
    } catch (error) {
      send(response, error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : '本机任务记录读写失败。' });
    }
  }

  const server = createServer(serve);
  server.on('error', error => {
    console.error(`无法启动本机生图任务服务 (${error.code ?? 'ERROR'})。`);
    process.exitCode = 1;
  });
  server.listen(options.port, '127.0.0.1', () => {
    console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` }));
  });
}

main().catch(() => {
  console.error('启动生图任务服务失败。请核对数据目录、端口和上游接口根地址。');
  process.exitCode = 1;
});
