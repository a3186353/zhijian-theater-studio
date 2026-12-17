import fs from 'node:fs';
import path from 'node:path';
import { runExec } from './环境与锁.mjs';

export const OPENFILM_LOOK_VERSION = '0.5.5';

export async function runOpenfilmFilmCli(bins, subArgs, { cwd, markDirs = [], timeout } = {}) {
  const guards = [];
  const env = { ...(bins.env || process.env), OPENFILM_NO_BROWSER: '1' };
  try {
    for (const dir of new Set([cwd, ...markDirs].filter(Boolean).map(value => path.resolve(value)))) {
      const dotDir = path.join(dir, '.openfilm');
      const opened = path.join(dotDir, 'opened');
      const existed = fs.existsSync(dotDir);
      fs.mkdirSync(dotDir, { recursive: true });
      try {
        fs.writeFileSync(opened, '', { flag: 'wx' });
        guards.push({ dotDir, opened, existed });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    return await runExec(bins.openfilmCmd, [...(bins.openfilmArgsPrefix || []), 'film', ...subArgs], { cwd, env, timeout });
  } finally {
    for (const { dotDir, opened, existed } of guards) {
      fs.rmSync(opened, { force: true });
      if (!existed) {
        try { fs.rmdirSync(dotDir); } catch { /* Look may have written evidence here. */ }
      }
    }
  }
}

export async function requireOpenFilmLookVersion(bins, cwd) {
  const result = await runExec(bins.openfilmCmd, [...(bins.openfilmArgsPrefix || []), '--version'], {
    cwd,
    timeout: 45_000,
    env: { ...(bins.env || process.env), OPENFILM_NO_BROWSER: '1' },
  });
  const version = result.stdout.trim().match(/^(?:openfilm\s+|v)?(\d+\.\d+\.\d+)$/iu)?.[1];
  if (version !== OPENFILM_LOOK_VERSION) {
    throw new Error('OpenFilm Look 要求 0.5.5，实际版本为 ' + (version || '未知') + '。');
  }
  return version;
}

/**
 * 将工程目录注册并推送到运行中的 OpenFilm Studio 工作台（通过 node + npx-cli.js 绕开 Windows PowerShell 执行策略拦截）。
 */
export async function openOpenFilmStudio(bins, projDir, { timeout = 45_000 } = {}) {
  const absDir = path.resolve(projDir);
  if (bins?.skipStudioOpen || process.env.OPENFILM_SKIP_STUDIO_OPEN === '1') {
    return { opened: false, skipped: true, projectDir: absDir, stdout: '', stderr: '' };
  }
  const env = { ...(bins.env || process.env) };
  delete env.OPENFILM_NO_BROWSER;
  const result = await runExec(
    bins.openfilmCmd,
    [...(bins.openfilmArgsPrefix || []), 'open', absDir],
    { cwd: absDir, env, timeout },
  );
  const stdout = String(result.stdout || '').trim();
  const studioUrl = stdout.match(/^Studio\s+(https?:\/\/\S+)/mu)?.[1] || null;
  return {
    opened: true,
    skipped: false,
    projectDir: absDir,
    ...(studioUrl ? { studioUrl } : {}),
    stdout,
    stderr: String(result.stderr || '').trim(),
  };
}
