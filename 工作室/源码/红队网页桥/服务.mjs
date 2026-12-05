import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function sendJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('请求体超出 8MB 上限'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('无效的 JSON 请求体'), { statusCode: 400 }));
      }
    });
    req.on('error', err => reject(Object.assign(err, { statusCode: 400 })));
  });
}

function messagesToPrompt(messages) {
  if (!Array.isArray(messages)) return '';
  const parts = [];
  for (const msg of messages) {
    if (!msg) continue;
    const role = msg.role === 'system' ? '[系统设定]' : msg.role === 'assistant' ? '[助手]' : '';
    let contentText = '';
    if (typeof msg.content === 'string') {
      contentText = msg.content;
    } else if (Array.isArray(msg.content)) {
      contentText = msg.content
        .filter(part => part && part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n');
    }
    const clean = contentText.trim();
    if (!clean) continue;
    parts.push(role ? `${role}\n${clean}` : clean);
  }
  return parts.join('\n\n');
}

export const DEFAULT_WEB_MODEL_MODE = 'carbon';

export function isKeepCurrentModel(raw) {
  if (typeof raw !== 'string') return false;
  const val = raw.trim();
  return val === '' || /^(keep|none|current|保持)$/i.test(val);
}

export function normalizeModelMode(raw) {
  if (typeof raw !== 'string') return null;
  const val = raw.trim();
  if (!val || val.startsWith('https://') || isKeepCurrentModel(val)) return null;
  if (val === 'gemini-web-bridge') return DEFAULT_WEB_MODEL_MODE;
  const low = val.toLowerCase();
  if (low === 'auto' || val.includes('自动')) return 'auto';
  if (low.includes('carbon') || low === 'pro' || low === 'gemini-web-pro' || /\bpro\b/i.test(val) || val.includes('复杂工作')) return 'carbon';
  if (low.includes('neon') || low.includes('thinking') || val.includes('思考') || val.includes('深入')) return 'neon';
  if (low.includes('hydrogen') || low.includes('fast') || low.includes('flash') || val.includes('快速') || val.includes('日常')) return 'hydrogen';
  return null;
}

/**
 * 创建本地 127.0.0.1 双标签页并发网页桥接服务（默认 2 并发＋6 秒单槽冷却＋错峰发车）。
 */
export function createBridgeServer({
  host = '127.0.0.1',
  port = 18765,
  maxConcurrent = 2,
  minIntervalMs = 6000,
  minStartGapMs = undefined,
  waitConnectMs = 35000,
  pollTimeoutMs = 18000,
  extensionTtlMs = 25000,
  onEvent = null,
} = {}) {
  if (!['127.0.0.1', 'localhost'].includes(host)) {
    throw new Error(`出于安全隔离限制，仅允许绑定本机地址 127.0.0.1（收到: ${host}）`);
  }

  const parsedConcurrent = Number(maxConcurrent);
  const effectiveMaxConcurrent = Math.min(
    2,
    Math.max(1, Number.isFinite(parsedConcurrent) && parsedConcurrent > 0 ? Math.floor(parsedConcurrent) : 2),
  );
  const effectiveStartGapMs = minStartGapMs !== undefined
    ? Math.max(0, Number(minStartGapMs) || 0)
    : Math.min(2500, Math.floor(minIntervalMs / 2));

  let lastExtensionPollAt = 0;
  let extensionVersion = null;
  let pendingReloadExtension = false;
  let lastDispatchAt = 0;
  let startGateChain = Promise.resolve();

  const slots = Array.from({ length: effectiveMaxConcurrent }, (_, slotIndex) => ({
    slotIndex,
    inFlight: null,
    lastCompletedAt: 0,
  }));
  const waitingPollers = [];
  const pendingTasks = [];
  const connectWaiters = [];

  function emit(event, detail = {}) {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent({ ts: new Date().toISOString(), event, ...detail });
    } catch {}
  }

  function isExtensionConnected(now = Date.now()) {
    return lastExtensionPollAt > 0 && now - lastExtensionPollAt < extensionTtlMs;
  }

  function flushConnectWaiters() {
    while (connectWaiters.length > 0) {
      const fn = connectWaiters.shift();
      fn(true);
    }
  }

  function waitForExtensionConnect(timeoutMs) {
    if (isExtensionConnected()) return Promise.resolve(true);
    if (timeoutMs <= 0) return Promise.resolve(false);
    return new Promise(resolve => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const idx = connectWaiters.indexOf(onReady);
        if (idx >= 0) connectWaiters.splice(idx, 1);
        resolve(false);
      }, timeoutMs);
      function onReady() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      }
      connectWaiters.push(onReady);
    });
  }

  function popActivePoller() {
    while (waitingPollers.length > 0) {
      const poller = waitingPollers.shift();
      clearTimeout(poller.timer);
      if (!poller.res.writableEnded) {
        return poller;
      }
    }
    return null;
  }

  function removePendingTask(taskId) {
    const idx = pendingTasks.findIndex(t => t.taskId === taskId);
    if (idx >= 0) pendingTasks.splice(idx, 1);
  }

  function clearAllPollers(payload = { idle: true }) {
    while (waitingPollers.length > 0) {
      const poller = waitingPollers.shift();
      clearTimeout(poller.timer);
      sendJson(poller.res, 200, payload);
    }
  }

  function cleanupAllInFlight(err) {
    for (const slot of slots) {
      if (!slot.inFlight) continue;
      if (slot.inFlight.timer) clearTimeout(slot.inFlight.timer);
      removePendingTask(slot.inFlight.taskId);
      const rejectFn = slot.inFlight.reject;
      slot.inFlight = null;
      if (err && rejectFn) rejectFn(err);
    }
  }

  function acquireAvailableSlot() {
    const idle = slots.filter(s => !s.inFlight);
    if (idle.length === 0) return null;
    idle.sort((a, b) => a.lastCompletedAt - b.lastCompletedAt);
    return idle[0];
  }

  async function executeSerialTask({
    prompt,
    targetUrl,
    modelMode = null,
    notebookName = null,
    resetChat = true,
    timeoutMs = 180000,
  }) {
    const slot = acquireAvailableSlot();
    if (!slot) {
      return {
        status: 429,
        body: {
          ok: false,
          code: 'BUSY_NO_CONCURRENCY',
          error: `网页并发槽位已满（最多 ${effectiveMaxConcurrent} 并发），请等待已有任务完成后再发。`,
        },
      };
    }

    const taskId = crypto.randomUUID();
    const reservation = { taskId, slotIndex: slot.slotIndex, startedAt: Date.now(), resolve: null, reject: null, timer: null };
    slot.inFlight = reservation;

    try {
      const connected = await waitForExtensionConnect(waitConnectMs);
      if (!connected) {
        return {
          status: 503,
          body: {
            ok: false,
            code: 'EXTENSION_NOT_CONNECTED',
            error: '未检测到 Edge/Chrome 浏览器扩展心跳。请先在 edge://extensions 加载扩展并保持至少一个已登录的 https://gemini.google.com/app 标签页打开。',
          },
        };
      }

      let cooldownMsApplied = 0;
      if (minIntervalMs > 0 && slot.lastCompletedAt > 0) {
        const remaining = minIntervalMs - (Date.now() - slot.lastCompletedAt);
        if (remaining > 0) {
          cooldownMsApplied = remaining;
          await sleep(remaining);
        }
      }

      if (slot.inFlight !== reservation) {
        return { status: 500, body: { ok: false, code: 'ABORTED', error: '任务在冷却期被中止' } };
      }

      let startGapMsApplied = 0;
      const runGate = startGateChain.then(async () => {
        if (effectiveStartGapMs > 0 && lastDispatchAt > 0) {
          const gap = effectiveStartGapMs - (Date.now() - lastDispatchAt);
          if (gap > 0) {
            startGapMsApplied = gap;
            await sleep(gap);
          }
        }
        lastDispatchAt = Date.now();
      });
      startGateChain = runGate.catch(() => {});
      await runGate;

      if (slot.inFlight !== reservation) {
        return { status: 500, body: { ok: false, code: 'ABORTED', error: '任务在错峰发车前被中止' } };
      }

      const normalizedMode = normalizeModelMode(modelMode);
      const cleanNotebook = typeof notebookName === 'string' && notebookName.trim() ? notebookName.trim() : null;

      const taskPayload = {
        idle: false,
        taskId,
        slotIndex: slot.slotIndex,
        prompt,
        targetUrl: targetUrl || null,
        modelMode: normalizedMode,
        notebookName: cleanNotebook,
        resetChat: resetChat !== false,
        timeoutMs: Math.max(15000, Number(timeoutMs) || 180000),
      };

      const result = await new Promise((resolve, reject) => {
        reservation.resolve = resolve;
        reservation.reject = reject;
        reservation.timer = setTimeout(() => {
          emit('bridge_timeout', { taskId, slotIndex: slot.slotIndex, timeoutMs: taskPayload.timeoutMs });
          reject(Object.assign(new Error('等待浏览器标签页回执超时'), { statusCode: 504, code: 'BRIDGE_TIMEOUT' }));
        }, taskPayload.timeoutMs + 65000);

        const poller = popActivePoller();
        if (poller) {
          emit('task_dispatched', {
            taskId,
            slotIndex: slot.slotIndex,
            promptLen: prompt.length,
            modelMode: taskPayload.modelMode,
            hasNotebook: Boolean(taskPayload.notebookName),
            resetChat: taskPayload.resetChat,
            mode: 'waitingPoller',
          });
          sendJson(poller.res, 200, taskPayload);
        } else {
          pendingTasks.push(taskPayload);
        }
      });

      if (!result?.ok) {
        const code = result?.code || 'UPSTREAM_WEB_ERROR';
        const status = code === 'AUTH_OR_CHALLENGE_REQUIRED' ? 403 : 502;
        return {
          status,
          body: {
            ok: false,
            code,
            slotIndex: slot.slotIndex,
            error: result?.error || '浏览器标签页未能完成网页审稿回复',
            cooldownMsApplied,
            startGapMsApplied,
          },
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          slotIndex: slot.slotIndex,
          modelMode: normalizedMode,
          notebookName: cleanNotebook,
          reply: result.reply || '',
          pageUrl: result.pageUrl || null,
          cooldownMsApplied,
          startGapMsApplied,
        },
      };
    } catch (err) {
      return {
        status: err?.statusCode || 502,
        body: {
          ok: false,
          code: err?.code || 'BRIDGE_FAILED',
          slotIndex: slot.slotIndex,
          error: String(err?.message || err || '桥接服务异常'),
        },
      };
    } finally {
      if (slot.inFlight === reservation) {
        if (reservation.timer) clearTimeout(reservation.timer);
        removePendingTask(taskId);
        slot.inFlight = null;
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const actualPort = server.address()?.port || port;
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    const allowedHosts = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`]);
    if (!allowedHosts.has(rawHost)) {
      sendJson(res, 403, { ok: false, code: 'FORBIDDEN_HOST', error: '非法 Host 请求头，仅允许本机回环地址访问' });
      return;
    }

    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const isExtensionOrigin = /^(?:chrome|moz)-extension:\/\//i.test(origin);
    if (origin) {
      if (!isExtensionOrigin) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: '禁止网页 Origin 访问本地红队网页桥' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }

    const reqUrl = new URL(req.url || '/', `http://${host}:${actualPort}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Studio-Bridge',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }

    const isBridgeRoute = pathname.startsWith('/bridge/');
    const requiresBridgeHeader = pathname === '/review'
      || pathname === '/v1/chat/completions'
      || (isBridgeRoute && !isExtensionOrigin);
    if (requiresBridgeHeader && String(req.headers['x-studio-bridge'] || '').trim() !== '1') {
      sendJson(res, 403, { ok: false, code: 'MISSING_BRIDGE_HEADER', error: '缺少必需请求头 X-Studio-Bridge: 1' });
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      const now = Date.now();
      const activeCount = slots.filter(s => Boolean(s.inFlight)).length;
      const idleSlots = slots.filter(s => !s.inFlight);
      const cooldownRemainingMs = idleSlots.length > 0
        ? Math.min(...idleSlots.map(s => (s.lastCompletedAt > 0 ? Math.max(0, minIntervalMs - (now - s.lastCompletedAt)) : 0)))
        : 0;
      sendJson(res, 200, {
        ok: true,
        status: 'ok',
        host,
        port: server.address()?.port || port,
        extensionConnected: isExtensionConnected(now),
        extensionVersion,
        lastExtensionPollAt: lastExtensionPollAt || null,
        maxConcurrent: effectiveMaxConcurrent,
        activeCount,
        busy: activeCount >= effectiveMaxConcurrent,
        minIntervalMs,
        minStartGapMs: effectiveStartGapMs,
        cooldownRemainingMs,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/v1/models') {
      sendJson(res, 200, {
        object: 'list',
        data: [
          { id: 'gemini-web-bridge', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
          { id: 'gemini-web-carbon', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
          { id: 'gemini-web-neon', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
          { id: 'gemini-web-hydrogen', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
          { id: 'gemini-web-pro', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
          { id: 'gemini-web-thinking', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
          { id: 'gemini-web-fast', object: 'model', created: 0, owned_by: 'studio-redteam-bridge' },
        ],
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/bridge/next-task') {
      lastExtensionPollAt = Date.now();
      extensionVersion = reqUrl.searchParams.get('version') || extensionVersion || '1.0.0';
      flushConnectWaiters();

      if (pendingReloadExtension) {
        pendingReloadExtension = false;
        emit('extension_reload_sent', { mode: 'nextTaskPoll' });
        sendJson(res, 200, { idle: true, reloadExtension: true });
        return;
      }

      if (reqUrl.searchParams.get('idleOnly') === '1') {
        sendJson(res, 200, { idle: true });
        return;
      }

      if (pendingTasks.length > 0) {
        const dispatch = pendingTasks.shift();
        emit('task_dispatched', {
          taskId: dispatch.taskId,
          slotIndex: dispatch.slotIndex,
          promptLen: dispatch.prompt?.length || 0,
          modelMode: dispatch.modelMode,
          hasNotebook: Boolean(dispatch.notebookName),
          resetChat: dispatch.resetChat,
          mode: 'nextTaskPoll',
        });
        sendJson(res, 200, dispatch);
        return;
      }

      const entry = { res, timer: null };
      entry.timer = setTimeout(() => {
        const idx = waitingPollers.indexOf(entry);
        if (idx >= 0) {
          waitingPollers.splice(idx, 1);
          sendJson(res, 200, { idle: true });
        }
      }, pollTimeoutMs);

      waitingPollers.push(entry);
      req.on('close', () => {
        const idx = waitingPollers.indexOf(entry);
        if (idx >= 0) {
          clearTimeout(entry.timer);
          waitingPollers.splice(idx, 1);
        }
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/bridge/reload-extension') {
      const poller = popActivePoller();
      if (poller) {
        pendingReloadExtension = false;
        emit('extension_reload_sent', { mode: 'waitingPoller' });
        sendJson(poller.res, 200, { idle: true, reloadExtension: true });
        sendJson(res, 200, { ok: true, dispatched: true });
        return;
      }
      pendingReloadExtension = true;
      emit('extension_reload_queued', {});
      sendJson(res, 200, { ok: true, dispatched: false, queued: true });
      return;
    }

    if (req.method === 'POST' && pathname === '/bridge/task-result') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        return;
      }

      const slot = slots.find(s => s.inFlight && s.inFlight.taskId === body?.taskId);
      const expired = !slot;

      emit('task_result', {
        taskId: body?.taskId || null,
        slotIndex: slot ? slot.slotIndex : (body?.slotIndex ?? null),
        expired,
        ok: Boolean(body?.ok),
        code: body?.code || null,
        error: body?.error ? String(body.error).slice(0, 300) : null,
        replyLen: typeof body?.reply === 'string' ? body.reply.length : 0,
      });

      if (expired) {
        sendJson(res, 409, { ok: false, error: 'taskId 无效或任务已过期' });
        return;
      }

      slot.lastCompletedAt = Date.now();
      const resolveFn = slot.inFlight.resolve;
      if (slot.inFlight.timer) clearTimeout(slot.inFlight.timer);
      removePendingTask(body.taskId);
      slot.inFlight = null;
      if (resolveFn) resolveFn(body);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && pathname === '/review') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        return;
      }
      const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) {
        sendJson(res, 400, { ok: false, error: '缺少非空 prompt 字符串' });
        return;
      }
      const targetUrl = typeof body.targetUrl === 'string' ? body.targetUrl.trim() : '';
      if (targetUrl && !targetUrl.startsWith('https://gemini.google.com/')) {
        sendJson(res, 400, { ok: false, code: 'INVALID_TARGET_URL', error: 'targetUrl 仅允许 https://gemini.google.com/ 前缀链接' });
        return;
      }
      const rawModelMode = body.modelMode !== undefined ? body.modelMode : body.model;
      const effectiveModelMode = rawModelMode === undefined
        ? DEFAULT_WEB_MODEL_MODE
        : (isKeepCurrentModel(rawModelMode) ? null : rawModelMode);
      const outcome = await executeSerialTask({
        prompt,
        targetUrl,
        modelMode: effectiveModelMode,
        notebookName: body.notebookName ?? body.notebook ?? null,
        resetChat: body.resetChat !== false,
        timeoutMs: body.timeoutMs,
      });
      sendJson(res, outcome.status, outcome.body);
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { error: { message: err.message, type: 'invalid_request_error' } });
        return;
      }
      const prompt = messagesToPrompt(body?.messages);
      if (!prompt) {
        sendJson(res, 400, { error: { message: 'messages 不能为空', type: 'invalid_request_error' } });
        return;
      }
      const targetUrl = typeof body.gem_url === 'string' && body.gem_url.startsWith('https://gemini.google.com/')
        ? body.gem_url.trim()
        : (typeof body.model === 'string' && body.model.startsWith('https://gemini.google.com/') ? body.model.trim() : '');

      const rawChatModel = body.modelMode !== undefined ? body.modelMode : body.model;
      const effectiveChatMode = rawChatModel === undefined
        ? DEFAULT_WEB_MODEL_MODE
        : (isKeepCurrentModel(rawChatModel)
          ? null
          : (normalizeModelMode(rawChatModel) ?? (typeof rawChatModel === 'string' && rawChatModel.startsWith('https://') ? DEFAULT_WEB_MODEL_MODE : null)));

      const outcome = await executeSerialTask({
        prompt,
        targetUrl,
        modelMode: effectiveChatMode,
        notebookName: body.notebookName ?? body.notebook ?? null,
        resetChat: body.resetChat !== false,
        timeoutMs: body.timeoutMs,
      });
      if (!outcome.body.ok) {
        sendJson(res, outcome.status, {
          error: {
            message: outcome.body.error,
            type: outcome.body.code,
            code: outcome.body.code,
          },
        });
        return;
      }
      sendJson(res, 200, {
        id: 'chatcmpl-' + crypto.randomBytes(6).toString('hex'),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model || 'gemini-web-bridge',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: outcome.body.reply },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: '未找到路由' });
  });

  server.requestTimeout = 300000;
  server.keepAliveTimeout = 65000;

  return {
    server,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address());
        });
      });
    },
    close() {
      clearAllPollers({ idle: true });
      cleanupAllInFlight(Object.assign(new Error('服务已关闭'), { statusCode: 503, code: 'SERVER_CLOSED' }));
      return new Promise(resolve => {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close(() => resolve());
      });
    },
  };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const name = k.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[name] = next;
      i += 1;
    } else {
      args[name] = true;
    }
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cli = parseCliArgs(process.argv.slice(2));
  const host = typeof cli.host === 'string' ? cli.host : '127.0.0.1';
  const port = cli.port !== undefined ? Number(cli.port) : 18765;
  const minIntervalMs = cli['cooldown-ms'] !== undefined ? Number(cli['cooldown-ms']) : 6000;
  const rawConcurrent = cli['max-concurrent'] !== undefined ? Number(cli['max-concurrent']) : 2;
  const maxConcurrent = Math.min(2, Math.max(1, Number.isFinite(rawConcurrent) && rawConcurrent > 0 ? Math.floor(rawConcurrent) : 2));
  const logDir = typeof cli['log-dir'] === 'string' && cli['log-dir'].trim() ? cli['log-dir'].trim() : '';

  if (logDir) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  const appendLog = (fileName, text) => {
    if (!logDir) return;
    try {
      fs.appendFileSync(path.join(logDir, fileName), `[${new Date().toISOString()}] ${text}\n`, 'utf8');
    } catch {}
  };

  process.on('uncaughtException', err => {
    const msg = err?.stack || err?.message || String(err);
    appendLog('服务.stderr.log', `uncaughtException: ${msg}`);
    console.error(msg);
    process.exit(1);
  });
  process.on('unhandledRejection', reason => {
    const msg = reason?.stack || reason?.message || String(reason);
    appendLog('服务.stderr.log', `unhandledRejection: ${msg}`);
    console.error(msg);
  });

  const instance = createBridgeServer({
    host,
    port,
    maxConcurrent,
    minIntervalMs,
    onEvent: ev => appendLog('服务.stdout.log', JSON.stringify(ev)),
  });
  instance.listen().then(addr => {
    const payload = JSON.stringify({
      ok: true,
      listening: `http://${host}:${addr.port}/`,
      maxConcurrent,
      minIntervalMs,
    });
    appendLog('服务.stdout.log', payload);
    console.log(payload);
  }).catch(err => {
    const msg = err?.stack || err?.message || String(err);
    appendLog('服务.stderr.log', msg);
    console.error(err.message);
    process.exitCode = 1;
  });
}
