import { execFile } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertDraftCommand } from './草稿命令.mjs';

const RETRYABLE_ERR = /NETWORK_ERROR|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|HttpRequestTimeoutError|AbortError|timed?\s*out|EBUSY|EPERM|ELOCKED/iu;

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function execOne(cliJs, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [cliJs, ...args], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      timeout: timeoutMs,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (parseErr) {
        parseErr.stdout = stdout;
        parseErr.stderr = stderr;
        reject(parseErr);
      }
    });
  });
}

function formatCliError(e) {
  const detail = String(e?.stderr || '').trim() || String(e?.stdout || '').trim();
  if (detail) return detail.slice(0, 800);
  const code = e?.killed ? 'ETIMEDOUT' : (e?.code || e?.signal || '');
  return code ? `OiiOii CLI execution failed (${code})` : 'OiiOii CLI execution failed';
}

async function runOneWithRetry(args, { cliJs, maxTries = 6, timeoutMs = 45000 }) {
  const checked = assertDraftCommand(args);
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      return await execOne(cliJs, checked, timeoutMs);
    } catch (e) {
      const msg = [e?.stdout, e?.stderr, e?.message, e?.code].filter(Boolean).join('\n');
      if (attempt < maxTries && RETRYABLE_ERR.test(msg)) {
        await delay(1500 * attempt);
        continue;
      }
      throw new Error(formatCliError(e));
    }
  }
  throw new Error('OiiOii CLI retry exhausted');
}

export async function runOiioiiBatchAsync(calls, { cliJs, concurrency = 4, maxTries = 6, timeoutMs = 45000 } = {}) {
  const list = Array.isArray(calls) ? calls.map(args => assertDraftCommand(args)) : [];
  const results = new Array(list.length);
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, list.length || 1));
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= list.length) return;
      try {
        const value = await runOneWithRetry(list[idx], { cliJs, maxTries, timeoutMs });
        results[idx] = { ok: true, value };
      } catch (err) {
        results[idx] = { ok: false, error: err?.message || String(err) };
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const payload = JSON.parse(raw);
  const results = await runOiioiiBatchAsync(payload.calls, {
    cliJs: payload.cliJs,
    concurrency: payload.concurrency,
    maxTries: payload.maxTries,
    timeoutMs: payload.timeoutMs,
  });
  process.stdout.write(JSON.stringify({ results }));
}
