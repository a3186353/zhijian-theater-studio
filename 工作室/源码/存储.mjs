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
  const rawRel = 文字(relative, '相对路径').trim();
  if (/^[\\/]/u.test(rawRel) || /^[A-Za-z]:/u.test(rawRel)) {
    throw Error('无效的项目内相对路径：' + relative);
  }
  const cleaned = rawRel.replace(/^(?:\.[\\/])+/u, '');
  if (!cleaned) throw Error('无效的项目内相对路径：' + relative);
  const parts = cleaned.split(/[\\/]/u);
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
function 校验绝对路径无链接(absTarget, stopAtDir = null) {
  const resolved = path.resolve(absTarget);
  const stopLower = stopAtDir ? path.resolve(stopAtDir).toLowerCase() : null;
  const chain = [];
  let cur = resolved;
  while (true) {
    chain.push(cur);
    if (stopLower && cur.toLowerCase() === stopLower) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (let i = chain.length - 1; i >= 0; i--) {
    const st = fs.lstatSync(chain[i], { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) throw Error('路径经过链接：' + chain[i]);
  }
  return resolved;
}

export function 安全输出路径(projectDir, outSpec, { studioRoot = null } = {}) {
  if (outSpec === null || outSpec === undefined || outSpec === '') return null;
  const raw = String(outSpec).trim();
  if (!raw) throw Error('输出路径不能为空白字符。');
  if (/^\\(?!\\)/u.test(raw)) {
    throw Error(`输出路径禁止使用无盘符根相对路径：${raw}`);
  }
  if (!path.isAbsolute(raw)) {
    const relNorm = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/u, '').replace(/^\/+/u, '');
    if (/^(?:冻结快照(?:\/|$)|项目数据库\.sqlite)/iu.test(relNorm)) {
      throw Error(`输出路径禁止覆写项目主源或冻结快照：${raw}`);
    }
    return 本地路径(projectDir, relNorm);
  }
  const isOutsideRel = (rel) => rel === '..' || rel.startsWith('../') || path.isAbsolute(rel);
  const abs = 校验绝对路径无链接(raw);
  const normProj = projectDir ? path.resolve(projectDir) : null;
  if (normProj) {
    const relToProj = path.relative(normProj, abs).replace(/\\/g, '/');
    if (!relToProj || relToProj === '.') {
      throw Error(`输出路径禁止直接指向项目根目录：${abs}`);
    }
    if (!isOutsideRel(relToProj)) {
      const firstSeg = (relToProj.split('/').filter(Boolean)[0] || '').toLowerCase();
      if (firstSeg === '冻结快照' || firstSeg.startsWith('项目数据库.sqlite')) {
        throw Error(`输出路径禁止覆写项目主源或冻结快照：${relToProj}`);
      }
      return abs;
    }
  }
  const checkRootContainment = (rootBase, isRepoRoot) => {
    const relToRoot = path.relative(rootBase, abs).replace(/\\/g, '/');
    if (isOutsideRel(relToRoot)) return;
    const parts = relToRoot.split('/').filter(Boolean);
    const topLower = (parts[0] || '').toLowerCase();
    if (
      isRepoRoot
      && (parts.length <= 1 || ['.git', '.agents', '工作室', '配置', 'docs', 'studio-workbench'].includes(topLower))
    ) {
      throw Error(`输出路径禁止覆写仓库受控代码或规则目录：${relToRoot}`);
    }
    if (topLower === '项目') {
      if (parts.length <= 1) {
        throw Error(`输出路径禁止直接指向项目总目录：${relToRoot}`);
      }
      if ((parts[2] || '').toLowerCase() === '冻结快照' || (parts[2] || '').toLowerCase().startsWith('项目数据库.sqlite')) {
        throw Error(`输出路径禁止覆写项目主源或冻结快照：${relToRoot}`);
      }
      // 走到此处时 abs 已确定位于当前项目目录 normProj 之外；凡落入任何 STUDIO_ROOT/项目/* 均属跨项目越界写入
      if (normProj && parts[1]) {
        throw Error(`输出路径禁止跨项目写入其他剧目目录：${relToRoot}`);
      }
    }
  };
  checkRootContainment(STORAGE_REPO_ROOT, true);
  const extraRoots = new Set();
  if (normProj && path.basename(path.dirname(normProj)) === '项目') {
    extraRoots.add(path.resolve(path.dirname(path.dirname(normProj))));
  }
  if (studioRoot) {
    extraRoots.add(path.resolve(studioRoot));
  }
  const repoLower = path.resolve(STORAGE_REPO_ROOT).toLowerCase();
  for (const rBase of extraRoots) {
    if (rBase.toLowerCase() !== repoLower) {
      checkRootContainment(rBase, false);
    }
  }
  return abs;
}

// 旁边的校验文件只存文件名、标题和全文摘要，报告字节不变。
export function 写入派生文稿(file, markdown, 校验旧稿) {
  if (!/\.(?:md|txt|markdown)$/iu.test(file)) throw Error('派生文稿输出只接受 .md、.txt 或 .markdown，禁止覆盖其他类型');
  const fail = () => { throw Error('禁止覆盖原稿、链接或已改动的报告，请另选输出文件：' + file); };
  const dir = path.dirname(file), name = path.basename(file);
  const key = SHA(process.platform === 'win32' ? name.toLowerCase() : name);
  const stamp = path.join(dir, '.studio-' + key + '.sha256');
  const stage = stamp + '.tmp', doc = path.join(stage, 'doc'), proof = path.join(stage, 'hash');
  const title = markdown.split('\n', 1)[0].trimEnd();
  if (!title) fail();
  const data = Buffer.from(markdown), digest = SHA(data);
  function read(p, limit = Infinity) {
    const st = fs.lstatSync(p, { bigint: true, throwIfNoEntry: false });
    if (!st) return null;
    if (!st.isFile() || st.nlink !== 1n || st.size > limit) fail();
    const fd = fs.openSync(p, 'r');
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (st.ino !== opened.ino || st.dev !== opened.dev || opened.nlink !== 1n || opened.size !== st.size) fail();
      return fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
  }
  const held = [];
  function hold(p, slot, expected) {
    const backup = path.join(stage, slot);
    fs.renameSync(p, backup);
    held.push({ p, backup, expected });
    if (!read(backup)?.equals(expected)) fail();
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(stage);
  let published = false;
  try {
    const prior = read(stamp, 240), old = read(file);
    const oldHash = old && SHA(old);
    let adopt = false;
    if (prior) {
      const [version, target, heading, content, extra] = prior.toString().split('\n');
      if (version !== 'studio-v1' || target !== key || extra !== undefined ||
          ![heading, content].every(h => /^[a-f0-9]{64}$/u.test(h)) ||
          (old && (heading !== SHA(title) || content !== oldHash))) fail();
      if (oldHash === digest) return;
    } else if (old) {
      // 仅接管能复现的旧稿，或由导出方核实原有的完整摘要。
      const norm = b => b.toString('utf8').replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n');
      if (!Buffer.from(old.toString('utf8')).equals(old)) fail();
      const legacy = norm(old);
      adopt = legacy === norm(data);
      if (!adopt && (!legacy.startsWith(title + '\n') || 校验旧稿?.(legacy) !== true)) fail();
    }
    const options = { flag: 'wx', flush: true };
    if (!adopt) fs.writeFileSync(doc, data, options);
    fs.writeFileSync(proof, ['studio-v1', key, SHA(title), adopt ? oldHash : digest].join('\n'), options);
    // 移出旧稿再验一次，发布和恢复都用独占链接。绝不向用户刚保存的新文件换名覆盖。
    if (old && !adopt) hold(file, 'old', old);
    if (prior) hold(stamp, 'previous', prior);
    if (adopt) {
      if (!read(file)?.equals(old)) fail();
    } else fs.linkSync(doc, file);
    fs.linkSync(proof, stamp);
    published = true;
  } finally {
    const saved = [];
    for (const { p, backup, expected } of held) {
      try {
        if (!published) fs.linkSync(backup, p);
        else if (!read(backup)?.equals(expected)) fail();
        fs.unlinkSync(backup);
      } catch { saved.push(backup); }
    }
    for (const temp of [doc, proof]) {
      try { fs.unlinkSync(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    if (saved.length) throw Error('出现并发写入或恢复失败，禁止覆盖。保留原件：' + saved.join('、'));
    fs.rmdirSync(stage);
  }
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
  if (path.isAbsolute(raw)) return 校验绝对路径无链接(raw);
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
      let manifest = JSON.stringify(files);
      if (已登记清单 !== undefined && manifest !== 已登记清单) {
        let sameEntries = false;
        try {
          const regObj = JSON.parse(已登记清单);
          const regKeys = Object.keys(regObj || {});
          const curKeys = Object.keys(files);
          sameEntries = regKeys.length === curKeys.length
            && curKeys.every(k => regObj[k]?.sha256 === files[k]?.sha256 && regObj[k]?.size === files[k]?.size);
        } catch { sameEntries = false; }
        if (!sameEntries) throw Error('已登记的版本号对应不同内容。');
        manifest = 已登记清单;
      }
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
