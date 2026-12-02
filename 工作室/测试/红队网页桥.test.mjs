import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeServer } from '../源码/红队网页桥/服务.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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
        const res = await fetch(`${baseUrl}/bridge/next-task?version=1.2.0`, { signal: ac.signal });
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
                headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: longChinese, modelMode: 'pro', notebookName: 'IP004设定集' }),
    });
    assert.equal(reviewRes.status, 200);
    const reviewBody = await reviewRes.json();
    assert.equal(reviewBody.ok, true);
    assert.equal(reviewBody.modelMode, 'pro');
    assert.equal(reviewBody.notebookName, 'IP004设定集');
    assert.match(reviewBody.reply, /必改硬伤/);

    const oaiRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    assert.match(oaiBody.choices[0].message.content, /模型:thinking\|笔记:避坑池笔记/);
    assert.equal(seenTasks[1].modelMode, 'thinking');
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '第一条任务' }),
    });
    await sleep(20);
    const p2 = fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '第二条并发任务' }),
    });

    await sleep(30);
    const thirdRes = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      headers: { 'Content-Type': 'application/json' },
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
    const reloadRes = await fetch(`${baseUrl}/bridge/reload-extension`, { method: 'POST' });
    assert.equal(reloadRes.status, 200);
    await sleep(60);
    assert.equal(reloadReceived, true);

    const res = await fetch(`${baseUrl}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
