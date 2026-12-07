import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withGpuSerialLock } from '../源码/后期/环境与锁.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TEST_BASE = path.join(ROOT, '工作室', '测试');

test('CODE-05 GPU锁：空锁文件（写入中）与半写入JSON不被误删，等待期间不抢跑', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-empty-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');

    // 1. Empty lock file remains intact on waiter timeout (never treated as stale during normal window)
    fs.writeFileSync(lockFile, '', 'utf8');
    let ran = false;
    await assert.rejects(
      () => withGpuSerialLock(lockFile, 'waiter-timeout', async () => {
        ran = true;
      }, { pollMs: 20, timeoutMs: 140 }),
      /等待 GPU 串行锁超时/,
    );
    assert.equal(ran, false, '空锁文件存在期间不得提前放行回调');
    assert.equal(fs.existsSync(lockFile), true, '写入中的空锁文件不得被等待者误删');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '');

    // 2. Partial/corrupt JSON in lock file also treated as writer-in-progress until writer finishes and releases
    fs.writeFileSync(lockFile, '{"pid":', 'utf8');
    let acquiredAt = 0;
    let releasedAt = 0;
    const writerTimer = setTimeout(() => {
      // Writer finishes writing valid lock owned by live pid
      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: process.pid, token: 'writer-token', taskName: 'writer', startedAt: new Date().toISOString() }),
        'utf8',
      );
      setTimeout(() => {
        releasedAt = Date.now();
        fs.rmSync(lockFile, { force: true });
      }, 80);
    }, 60);

    const res = await withGpuSerialLock(lockFile, 'waiter-after-write', async () => {
      acquiredAt = Date.now();
      return 'ok-after-writer';
    }, { pollMs: 20, timeoutMs: 2000 });
    clearTimeout(writerTimer);

    assert.equal(res, 'ok-after-writer');
    assert.ok(releasedAt > 0 && acquiredAt >= releasedAt - 5, '必须等原写入者完成并释放后才能拿锁');
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-05 GPU锁：token 不一致或锁被他人接管重写时 finally 不删他人锁', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-token-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');

    // 1. Another owner replaces the lock file with a different token -> original finally must NOT delete it
    await withGpuSerialLock(lockFile, 'holder-a', async () => {
      const own = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assert.equal(own.pid, process.pid);
      assert.ok(typeof own.token === 'string' && own.token.length >= 16);

      fs.writeFileSync(
        lockFile,
        JSON.stringify({ pid: process.pid, token: 'foreign-owner-token', taskName: 'holder-b', startedAt: new Date().toISOString() }),
        'utf8',
      );
    }, { pollMs: 20 });

    assert.equal(fs.existsSync(lockFile), true, 'token 不一致时 finally 不得删除他人锁');
    assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).token, 'foreign-owner-token');

    // 2. Lock file becomes temporarily unreadable / unparseable -> finally must NOT blindly delete it
    fs.rmSync(lockFile, { force: true });
    await withGpuSerialLock(lockFile, 'holder-c', async () => {
      fs.writeFileSync(lockFile, '', 'utf8');
    }, { pollMs: 20 });

    assert.equal(fs.existsSync(lockFile), true, '读/解析失败时 finally 不得无条件删除锁文件');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('CODE-05 GPU锁：死 pid 的陈旧锁与超时锁可被接管并写入新 token', async () => {
  const temp = fs.mkdtempSync(path.join(TEST_BASE, '.gpu-lock-stale-'));
  try {
    const lockFile = path.join(temp, '.gpu-render.lock');

    // 1. Dead PID stale lock
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ pid: 99999999, token: 'dead-token', taskName: 'crashed-proc', startedAt: new Date().toISOString() }),
      'utf8',
    );
    let insideToken = '';
    const r1 = await withGpuSerialLock(lockFile, 'takeover-dead', async () => {
      const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      insideToken = cur.token;
      assert.equal(cur.pid, process.pid);
      assert.notEqual(cur.token, 'dead-token');
      return 'taken-dead';
    }, { pollMs: 20, timeoutMs: 1000 });
    assert.equal(r1, 'taken-dead');
    assert.ok(insideToken);
    assert.equal(fs.existsSync(lockFile), false);

    // 2. Live PID whose startedAt exceeded staleMs
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        pid: process.pid,
        token: 'expired-live-token',
        taskName: 'hung-task',
        startedAt: new Date(Date.now() - 2000000).toISOString(),
      }),
      'utf8',
    );
    const r2 = await withGpuSerialLock(lockFile, 'takeover-expired', async () => {
      const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assert.notEqual(cur.token, 'expired-live-token');
      return 'taken-expired';
    }, { pollMs: 20, timeoutMs: 1000 });
    assert.equal(r2, 'taken-expired');
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
