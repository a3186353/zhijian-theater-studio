import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const STORAGE_REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export class 工作室错误 extends Error {
  constructor(代码, 消息, 详情 = {}) {
    super(消息);
    this.代码 = 代码;
    this.上下文 = 详情.上下文;
  }
}

export const SHA = bytes => createHash('sha256').update(bytes).digest('hex');
export const JSON字节 = object => Buffer.from(JSON.stringify(object, null, 2) + '\n');
export function 文字(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw Error(name + '需要非空文字。');
  return value;
}

// 逐级检查，含 Windows 目录联接、设备名、NTFS 数据流和盘符相对路径。
export function 本地路径(base, relative) {
  const parts = 文字(relative, '相对路径').split(/[\\/]/u);
  let current = base;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[<>:"|?*\u0000-\u001f]/u.test(part)
        || /[. ]$/u.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)) {
      throw Error('无效的项目内相对路径：' + relative);
    }
    current = path.join(current, part);
    const state = fs.lstatSync(current, { throwIfNoEntry: false });
    if (state?.isSymbolicLink()) throw Error('项目路径经过链接：' + current);
  }
  return current;
}
export function 安全输出路径(projectDir, outSpec) {
  const raw = String(outSpec ?? '').trim();
  if (!raw) return null;
  if (!path.isAbsolute(raw)) return 本地路径(projectDir, raw);
  const abs = path.resolve(raw);
  const relToRepo = path.relative(STORAGE_REPO_ROOT, abs).replace(/\\/g, '/');
  if (!relToRepo.startsWith('..') && !path.isAbsolute(relToRepo)) {
    const parts = relToRepo.split('/').filter(Boolean);
    const topLower = (parts[0] || '').toLowerCase();
    if (parts.length <= 1 || ['.git', '.agents', '工作室', '配置', 'docs'].includes(topLower)) {
      throw Error(`输出路径禁止覆写仓库受控代码或规则目录：${relToRepo}`);
    }
  }
  return abs;
}

export function 读JSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
}

/**
 * 统一解析项目内相对输入路径（自动兼容绝对路径、`./` 前缀与 `项目/<编号>/...` 带前缀相对路径）。
 */
export function 解析项目输入路径(projectDir, inputPath, emptyMessage = '请指定有效的文件路径。') {
  if (!inputPath || !String(inputPath).trim()) throw Error(emptyMessage);
  const raw = String(inputPath).trim();
  if (path.isAbsolute(raw)) return path.resolve(raw);
  const norm = raw.replace(/\\/g, '/').replace(/^\.\//u, '');
  const projPrefix = `项目/${path.basename(projectDir)}/`;
  if (norm.toLowerCase().startsWith(projPrefix.toLowerCase())) {
    return 本地路径(projectDir, norm.slice(projPrefix.length));
  }
  return 本地路径(projectDir, raw);
}

/**
 * 无状态提取文本中所有匹配正则的去重结果（自动补齐 `g` 标志，不污染原正则 `lastIndex`）。
 */
export function collectUniqueMatches(text, re) {
  const src = String(text ?? '');
  if (!src || !re) return [];
  const seen = new Set();
  const out = [];
  const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of src.matchAll(globalRe)) {
    const s = m[0].trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/**
 * 统一读取 `项目/<编号>/配置/同步规则.json`（`strict: true` 时 JSON 语法损坏直接抛错）。
 */
export function 读取项目同步规则(projectDir, { strict = false } = {}) {
  if (!projectDir) return {};
  const policyPath = path.join(projectDir, '配置', '同步规则.json');
  if (!fs.existsSync(policyPath)) return {};
  try {
    const parsed = 读JSON(policyPath);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    if (strict) {
      throw new Error(`项目同步规则 JSON 解析失败 (${policyPath}): ${err.message}`);
    }
    return {};
  }
}
export function 文件摘要(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('需要普通文件：' + file);
  const fd = fs.openSync(file, 'r');
  const hash = createHash('sha256');
  const block = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    let count;
    while ((count = fs.readSync(fd, block)) > 0) {
      hash.update(block.subarray(0, count));
      size += count;
    }
  } finally { fs.closeSync(fd); }
  return { sha256: hash.digest('hex'), size };
}

// 构建完毕才发布目录。同输入重试逐文件核对；正式文件一律不覆盖。
export function 发布文件组(base, relative, entries, { 按清单存放 = false, 已登记清单, 本次新目录 } = {}) {
  let target = 本地路径(base, relative);
  const parent = 按清单存放 ? target : path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, '.写入-'));
  const files = Object.create(null);
  try {
    const names = new Set();
    for (const { 名称, 来源, 来源SHA256, 内容 } of entries) {
      const key = 名称.replaceAll('\\', '/');
      if (names.has(key.toLowerCase())) throw Error('重复的输出文件名：' + key);
      names.add(key.toLowerCase());
      const file = 本地路径(staging, key);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (来源) fs.copyFileSync(来源, file, fs.constants.COPYFILE_EXCL);
      else if (Buffer.isBuffer(内容)) fs.writeFileSync(file, 内容, { flag: 'wx' });
      else {
        const fd = fs.openSync(file, 'wx');
        try {
          for (const block of 内容) {
            if (!Buffer.isBuffer(block)) throw Error('生成物必须输出 Buffer。');
            let offset = 0;
            while (offset < block.length) {
              const written = fs.writeSync(fd, block, offset);
              if (!written) throw Error('写入交付文件中断。');
              offset += written;
            }
          }
        } finally { fs.closeSync(fd); }
      }
      files[key] = 文件摘要(file);
      if (来源SHA256 !== undefined && files[key].sha256 !== 来源SHA256)
        throw Error('交付附件与冻结版本不符：' + key);
    }
    if (按清单存放) {
      const manifest = JSON.stringify(files);
      if (已登记清单 !== undefined && manifest !== 已登记清单) throw Error('已登记的版本号对应不同内容。');
      target = 本地路径(parent, SHA(manifest));
    }
    if (fs.existsSync(target)) {
      const existing = fs.readdirSync(target, { recursive: true, withFileTypes: true });
      if (existing.some(x => x.isSymbolicLink()) || existing.filter(x => x.isFile()).length !== names.size)
        throw Error('已存在的正式目录与本次内容不同：' + relative);
      for (const [name, expected] of Object.entries(files)) {
        if (文件摘要(本地路径(target, name)).sha256 !== expected.sha256)
          throw Error('已存在的正式文件与本次内容不同：' + name);
      }
    } else {
      fs.renameSync(staging, target);
      本次新目录?.push(path.relative(base, target));
    }
    return files;
  } finally {
    // mkdtemp 在已核对的 parent 下创建唯一目录；发布成功后原路径已不存在。
    if (path.dirname(staging) === parent && path.basename(staging).startsWith('.写入-'))
      fs.rmSync(staging, { force: true, recursive: true });
  }
}
