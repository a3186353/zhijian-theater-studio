import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createBridgeServer } from '../源码/红队网页桥/服务.mjs';
import { compactPromptForWeb, resolveReviewModelMode, requestReviewWithFallback } from '../源码/红队网页桥/控制与调用.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const BRIDGE_HDR = { 'X-Studio-Bridge': '1' };
const JSON_BRIDGE_HDR = { 'Content-Type': 'application/json', 'X-Studio-Bridge': '1' };

function rawHttpRequest({ port, method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function startMockExtension(baseUrl, handler, { maxConcurrent = 2 } = {}) {
  let stopped = false;
  const ac = new AbortController();
  const active = new Set();

  const loop = (async () => {
    while (!stopped) {
      if (active.size >= maxConcurrent) {
        await sleep(20);
        continue;
      }
      try {
        const res = await fetch(`${baseUrl}/bridge/next-task?version=1.2.0`, { headers: BRIDGE_HDR, signal: ac.signal });
        if (!res.ok) {
          await sleep(30);
          continue;
        }
        const data = await res.json();
        if (data && data.reloadExtension) {
          await handler(data);
          continue;
        }
        if (data && !data.idle && data.taskId) {
          const p = (async () => {
            try {
              const replyPayload = await handler(data);
              await fetch(`${baseUrl}/bridge/task-result`, {
                method: 'POST',
                headers: JSON_BRIDGE_HDR,
                body: JSON.stringify({ taskId: data.taskId, slotIndex: data.slotIndex, ...replyPayload }),
                signal: ac.signal,
              });
            } catch {}
          })();
          active.add(p);
          p.finally(() => active.delete(p));
        }
      } catch {
        if (stopped) break;
        await sleep(20);
      }
    }
  })();

  return async () => {
    stopped = true;
    ac.abort();
    await Promise.allSettled([...active]);
    await loop.catch(() => {});
  };
}

test('红队网页桥：支持健康检查、OpenAI 接口、模型/笔记透传与 /review 中文长文收发闭环', async () => {
  const bridge = createBridgeServer({
    port: 0,
    maxConcurrent: 2,
    minIntervalMs: 60,
    minStartGapMs: 10,
    pollTimeoutMs: 500,
    waitConnectMs: 1000,
  });
  const addr = await bridge.listen();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const seenTasks = [];
  const stopExt = startMockExtension(baseUrl, async task => {
    seenTasks.push(task);
    return {
      ok: true,
      pageUrl: 'https://gemini.google.com/app/test123',
      reply: `【必改硬伤】已收到${task.prompt.length}字待审稿（槽位${task.slotIndex}|模型:${task.modelMode || '默认'}|笔记:${task.notebookName || '无'}）`,
    };
  });

  try {
    await sleep(60);
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.extensionConnected, true);
    assert.equal(health.maxConcurrent, 2);
    assert.equal(health.activeCount, 0);
    assert.equal(health.busy, false);

    const longChinese = '第6集分场测试正文：田啸进入黑牙猪领地。'.repeat(120);
    const reviewRes = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: longChinese, modelMode: 'pro', notebookName: 'IP004设定集' }),
    });
    assert.equal(reviewRes.status, 200);
    const reviewBody = await reviewRes.json();
    assert.equal(reviewBody.ok, true);
    assert.equal(reviewBody.modelMode, 'carbon');
    assert.equal(reviewBody.notebookName, 'IP004设定集');
    assert.match(reviewBody.reply, /必改硬伤/);

    const oaiRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({
        model: 'gemini-web-thinking',
        notebook: '避坑池笔记',
        messages: [
          { role: 'system', content: '你是盲审官' },
          { role: 'user', content: '请审阅第6集' },
        ],
      }),
    });
    assert.equal(oaiRes.status, 200);
    const oaiBody = await oaiRes.json();
    assert.equal(oaiBody.object, 'chat.completion');
    assert.equal(oaiBody.choices[0].finish_reason, 'stop');
    assert.match(oaiBody.choices[0].message.content, /模型:neon\|笔记:避坑池笔记/);
    assert.equal(seenTasks[1].modelMode, 'neon');
    assert.equal(seenTasks[1].notebookName, '避坑池笔记');
  } finally {
    await stopExt();
    await bridge.close();
  }
});

test('红队网页桥：支持双标签页2并发错峰分配，超额第3并发返回429，并强制单槽冷却间隔', async () => {
  const minIntervalMs = 260;
  const minStartGapMs = 60;
  const bridge = createBridgeServer({
    port: 0,
    maxConcurrent: 2,
    minIntervalMs,
    minStartGapMs,
    pollTimeoutMs: 500,
    waitConnectMs: 1000,
  });
  const addr = await bridge.listen();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const dispatchLogs = [];
  const stopExt = startMockExtension(baseUrl, async task => {
    dispatchLogs.push({ slotIndex: task.slotIndex, at: Date.now(), prompt: task.prompt });
    await sleep(180);
    return { ok: true, reply: `槽位${task.slotIndex}完成`, pageUrl: 'https://gemini.google.com/app' };
  });

  try {
    await sleep(60);
    const p1 = fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '第一条任务' }),
    });
    await sleep(20);
    const p2 = fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '第二条并发任务' }),
    });

    await sleep(30);
    const thirdRes = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '超额第三条并发' }),
    });
    assert.equal(thirdRes.status, 429);
    const thirdBody = await thirdRes.json();
    assert.equal(thirdBody.code, 'BUSY_NO_CONCURRENCY');

    const [res1, res2] = await Promise.all([p1, p2]);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    const b1 = await res1.json();
    const b2 = await res2.json();
    assert.deepEqual([b1.slotIndex, b2.slotIndex].sort(), [0, 1]);
    assert.ok(dispatchLogs[1].at - dispatchLogs[0].at >= minStartGapMs - 20);

    // 紧接着同一批次继续连发 2 条，验证单槽强制遵守冷却间隔
    const p4 = fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '第四条（应触发单槽冷却）' }),
    });
    const res4 = await p4;
    assert.equal(res4.status, 200);
    const b4 = await res4.json();
    assert.ok(b4.cooldownMsApplied > 0);
  } finally {
    await stopExt();
    await bridge.close();
  }
});

test('红队网页桥：支持 /bridge/reload-extension 热重载下发，且遇 403 验证立即急停不重试', async () => {
  const bridge = createBridgeServer({
    port: 0,
    maxConcurrent: 2,
    minIntervalMs: 50,
    minStartGapMs: 10,
    pollTimeoutMs: 500,
    waitConnectMs: 1000,
  });
  const addr = await bridge.listen();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let dispatchCount = 0;
  let reloadReceived = false;
  const stopExt = startMockExtension(baseUrl, async task => {
    if (task.reloadExtension) {
      reloadReceived = true;
      return {};
    }
    dispatchCount += 1;
    return {
      ok: false,
      code: 'AUTH_OR_CHALLENGE_REQUIRED',
      error: '检测到登录或验证框，已立即停止',
    };
  });

  try {
    await sleep(60);
    const reloadRes = await fetch(`${baseUrl}/bridge/reload-extension`, { method: 'POST', headers: BRIDGE_HDR });
    assert.equal(reloadRes.status, 200);
    await sleep(60);
    assert.equal(reloadReceived, true);

    const res = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '待审内容' }),
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.code, 'AUTH_OR_CHALLENGE_REQUIRED');
    assert.equal(dispatchCount, 1);
  } finally {
    await stopExt();
    await bridge.close();
  }
});

test('[C1] 红队网页桥安全加固：拦截非法 Host / 网页 Origin / 缺失桥接头 / 非法 targetUrl，并硬钳制并发<=2', async () => {
  const bridge = createBridgeServer({
    port: 0,
    maxConcurrent: 5, // 应强制钳制为 2
    minIntervalMs: 30,
    minStartGapMs: 5,
    pollTimeoutMs: 400,
    waitConnectMs: 500,
  });
  const addr = await bridge.listen();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. maxConcurrent > 2 自动钳制为 2
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.maxConcurrent, 2, 'maxConcurrent 必须硬钳制 <= 2');

    // 2. 非法 Host（防 DNS Rebinding）返回 403
    const badHost = await rawHttpRequest({
      port: addr.port,
      method: 'GET',
      path: '/bridge/next-task',
      headers: { Host: `evil.rebind.example:${addr.port}`, 'X-Studio-Bridge': '1' },
    });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.json?.code, 'FORBIDDEN_HOST');

    // 3. 普通网页 Origin 返回 403；浏览器扩展 Origin + OPTIONS 预检放行 204
    const webOrigin = await rawHttpRequest({
      port: addr.port,
      method: 'POST',
      path: '/review',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Origin: 'https://malicious.site',
        'Content-Type': 'application/json',
        'X-Studio-Bridge': '1',
      },
      body: JSON.stringify({ prompt: '偷发请求' }),
    });
    assert.equal(webOrigin.status, 403);
    assert.equal(webOrigin.json?.code, 'FORBIDDEN_ORIGIN');

    const extPreflight = await rawHttpRequest({
      port: addr.port,
      method: 'OPTIONS',
      path: '/bridge/task-result',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Origin: 'chrome-extension://abcdefghijklmnop',
      },
    });
    assert.equal(extPreflight.status, 204);
    assert.equal(extPreflight.headers['access-control-allow-origin'], 'chrome-extension://abcdefghijklmnop');
    assert.match(String(extPreflight.headers['access-control-allow-headers'] || ''), /X-Studio-Bridge/i);

    // 4. 缺失 X-Studio-Bridge: 1 请求头返回 403（覆盖 /review, /v1/chat/completions, /bridge/*）
    for (const [method, reqPath] of [
      ['POST', '/review'],
      ['POST', '/v1/chat/completions'],
      ['GET', '/bridge/next-task'],
      ['POST', '/bridge/reload-extension'],
    ]) {
      const noHdr = await rawHttpRequest({
        port: addr.port,
        method,
        path: reqPath,
        headers: { Host: `127.0.0.1:${addr.port}`, 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : null,
      });
      assert.equal(noHdr.status, 403, `${method} ${reqPath} 缺失桥接头应返回 403`);
      assert.equal(noHdr.json?.code, 'MISSING_BRIDGE_HEADER');
    }

    // 4b. /bridge/* 带合法扩展 Origin（chrome-extension:// / moz-extension://）时兼容未热重载旧扩展，无 X-Studio-Bridge 也放行
    const legacyExtPoll = await rawHttpRequest({
      port: addr.port,
      method: 'GET',
      path: '/bridge/next-task?version=1.2.0&idleOnly=1',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Origin: 'chrome-extension://abcdefghijklmnop',
      },
    });
    assert.equal(legacyExtPoll.status, 200, '已加载扩展带合法 chrome-extension:// Origin 访问 /bridge/* 应兼容放行');
    assert.equal(legacyExtPoll.json?.idle, true);

    const webBridgePoll = await rawHttpRequest({
      port: addr.port,
      method: 'GET',
      path: '/bridge/next-task?idleOnly=1',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Origin: 'https://malicious.site',
        'X-Studio-Bridge': '1',
      },
    });
    assert.equal(webBridgePoll.status, 403, '网页 Origin 访问 /bridge/* 一律返回 403');
    assert.equal(webBridgePoll.json?.code, 'FORBIDDEN_ORIGIN');

    // 5. /review 非法 targetUrl 返回 400
    const badUrlRes = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '测试', targetUrl: 'https://evil.example/phish' }),
    });
    assert.equal(badUrlRes.status, 400);
    const badUrlBody = await badUrlRes.json();
    assert.equal(badUrlBody.code, 'INVALID_TARGET_URL');

    // 6. manifest.json 不再包含未使用的 storage 权限
    const manifestPath = fileURLToPath(new URL('../源码/红队网页桥/extension/manifest.json', import.meta.url));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(!manifest.permissions.includes('storage'), 'manifest.json 应移除未使用的 storage 权限');
  } finally {
    await bridge.close();
  }
});

test('红队网页桥防重发与长文空行规整：压实超长多空行文本，扩展取消 Enter+点击双连击并拉齐版本', () => {
  // 1) 短文保留正常段间空行，仅压 3 个以上连续空行
  const shortText = '第一段\n\n\n\n第二段  \r\n\r\n第三段';
  assert.equal(compactPromptForWeb(shortText), '第一段\n\n第二段\n\n第三段');

  // 2) 超 8000 字且含 >40 空行的长文自动折叠空行，防止 Quill 生成数百个空段落卡顿
  const longWithBlanks = Array.from({ length: 120 }, (_, i) => `第${i + 1}段正文内容，用来模拟未压实的长篇原著与剧本文本块，长度足够超过八千字阈值。`.repeat(2)).join('\n\n');
  assert.ok(longWithBlanks.length > 8000);
  const compacted = compactPromptForWeb(longWithBlanks);
  assert.ok(!compacted.includes('\n\n'), '超长多空行文本应折叠空行以防 Quill 重排卡顿');
  assert.equal(compacted.split('\n').length, 120);

  // 3) 扩展版本一致，已移除 Enter+click 双连击 pageRetrySubmit，并补齐 editorCleared / pathChanged 判据
  const manifestPath = fileURLToPath(new URL('../源码/红队网页桥/extension/manifest.json', import.meta.url));
  const bgPath = fileURLToPath(new URL('../源码/红队网页桥/extension/background.js', import.meta.url));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const bgCode = fs.readFileSync(bgPath, 'utf8');
  assert.match(bgCode, new RegExp(`const EXT_VERSION = '${manifest.version.replace(/\./g, '\\.')}';`));
  assert.ok(!bgCode.includes('function pageRetrySubmit'), '应移除易触发双重发送的 pageRetrySubmit');
  assert.ok(bgCode.includes('editorCleared') && bgCode.includes('pathChanged'), '发送确认需包含输入框清空与路径跳转判据');
});

test('红队网页桥默认优先 carbon，支持 keep 显式保留与不可用自动顺位回退 neon', async () => {
  assert.equal(resolveReviewModelMode(undefined), 'carbon');
  assert.equal(resolveReviewModelMode(''), 'carbon');
  assert.equal(resolveReviewModelMode('keep'), '');
  assert.equal(resolveReviewModelMode('neon'), 'neon');

  const bridge = createBridgeServer({
    port: 0,
    maxConcurrent: 2,
    minIntervalMs: 30,
    minStartGapMs: 5,
    pollTimeoutMs: 400,
    waitConnectMs: 1000,
  });
  const addr = await bridge.listen();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const seenModes = [];
  const stopExt = startMockExtension(baseUrl, async task => {
    seenModes.push(task.modelMode);
    if (seenModes.length === 3 && task.modelMode === 'carbon') {
      return { ok: false, code: 'MODEL_NOT_FOUND', error: '网页模型菜单中未匹配到 carbon 档位' };
    }
    return {
      ok: true,
      pageUrl: 'https://gemini.google.com/app/carbon-test',
      reply: `实选模型:${task.modelMode ?? 'keep'}`,
    };
  });

  try {
    await sleep(60);

    // 1. /review 未传 modelMode 时默认下发 carbon
    const defRes = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '未指定模型的默认盲审' }),
    });
    assert.equal(defRes.status, 200);
    const defBody = await defRes.json();
    assert.equal(defBody.modelMode, 'carbon');
    assert.equal(defBody.reply, '实选模型:carbon');

    // 2. 显式传 modelMode: 'keep' 时保留浏览器当前模型 (null)
    const keepRes = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: JSON_BRIDGE_HDR,
      body: JSON.stringify({ prompt: '显式保留当前页模型', modelMode: 'keep' }),
    });
    assert.equal(keepRes.status, 200);
    const keepBody = await keepRes.json();
    assert.equal(keepBody.modelMode, null);
    assert.equal(keepBody.reply, '实选模型:keep');

    // 3. CLI 客户端遇到 carbon 返回 MODEL_NOT_FOUND 时自动顺位回退至 neon
    const { data: fbData, fallbackUsed } = await requestReviewWithFallback(fetch, `${baseUrl}/`, {
      prompt: 'carbon 不可用自动回退测试',
      modelMode: resolveReviewModelMode(undefined),
    });
    assert.equal(fallbackUsed, true);
    assert.equal(fbData.modelMode, 'neon');
    assert.equal(fbData.reply, '实选模型:neon');
    assert.deepEqual(seenModes, ['carbon', null, 'carbon', 'neon']);
  } finally {
    await stopExt();
    await bridge.close();
  }
});
