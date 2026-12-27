import {签发依据} from './签发线索.mjs';
import {分章复核器} from './原文.mjs';
import {sourceRange,headerRange,restrictSource} from './取材范围.mjs';
import fs from 'node:fs';
import { rawTableCells, ledgerLines } from './卡片表格.mjs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { 本地路径, SHA, 写入派生文稿, 安全输出路径, 解析项目输入路径 } from './存储.mjs';
import { 登记, 保存, 精确版本, 采用版本 } from './资产.mjs';
import {
  analyzeLedgerRowLifecycle,
  collectUnlockedCampStages,
  compareAssetIds,
  containsFutureChapterRef,
  detectShadowSettingFiles,
  extractChapterRanges,
  isPreFilledUnshotStateRow,
  loadAdoptedStateLedger,
  matchesEpisodeBoundary,
  naturalCompare,
  parseEpisodeNumber,
  parseCardChapter,
  parseLedgerFirstChapter,
  parseZhOrArabicInt,
  resolvePrevEpisodeFromLedger,
  validateStateLedgerSchema,
  ZH_OR_ARABIC_NUM_PATTERN,
} from './连戏与批处理门禁.mjs';
import { parseScreenplayMarkdown } from './剧本解析.mjs';
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

function 解析知识卡编号列表(spec) {
  if (spec === undefined) return [];
  const nums = [];
  const seen = new Set();
  const normalized = String(spec)
    .replace(/卡\s+(?=\d)/gu, '卡')
    .replace(/(\d)\s*([—\-–~至])\s*(?:卡\s*)?(?=\d)/gu, '$1$2');
  for (const raw of normalized.split(/[,，、;；\s]+/u)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const clean = trimmed.replace(/^卡\s*/u, '');
    if (!clean) throw Error(`无效的知识卡编号: ${raw}`);
    const m = clean.match(/^0*(\d+)(?:[—\-–~至]0*(\d+))?$/u);
    if (!m) throw Error(`无效的知识卡编号: ${raw}`);
    const start = Number(m[1]);
    const end = m[2] !== undefined ? Number(m[2]) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start > 60) {
      throw Error(`无效的知识卡编号范围: ${raw}`);
    }
    for (let n = start; n <= end; n++) {
      const id = `卡 ${String(n).padStart(2, '0')}`;
      if (seen.has(id)) {
        throw Error(`显式 --挑卡 包含重复知识卡编号: ${id}`);
      }
      seen.add(id);
      nums.push({ num: n, label: id });
    }
  }
  if (!nums.length) throw Error('显式 --挑卡 不能为空。');
  return nums;
}

function 重写嵌入相对链接(markdown, sourceDirAbs, targetDirAbs) {
  if (!markdown || !sourceDirAbs || !targetDirAbs) return markdown;
  const srcRoot = path.resolve(sourceDirAbs);
  const dstRoot = path.resolve(targetDirAbs);
  if (srcRoot === dstRoot) return markdown;
  const crossDrive = path.parse(srcRoot).root.toLowerCase() !== path.parse(dstRoot).root.toLowerCase();

  return String(markdown).replace(
    /(```[\s\S]*?```|`[^`\n]+`)|(!?\[[^\]]*\])\((?:<([^>\n]+)>|((?:[^()\s\n]|\([^()\n]*\))+))(\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/gu,
    (full, codeSpan, prefix, angleTarget, plainTarget, titleSuffix = '') => {
      if (codeSpan) return full;
      const rawTarget = (angleTarget ?? plainTarget ?? '').trim();
      if (
        !rawTarget
        || rawTarget.startsWith('#')
        || rawTarget.startsWith('/')
        || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(rawTarget)
      ) {
        return full;
      }
      const hashIdx = rawTarget.indexOf('#');
      const filePartRaw = hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget;
      const anchorSuffix = hashIdx >= 0 ? rawTarget.slice(hashIdx) : '';
      if (!filePartRaw || /^[a-z]:[\\/]/iu.test(filePartRaw)) return full;
      let decoded = filePartRaw;
      try { decoded = decodeURIComponent(filePartRaw); } catch { /* keep raw */ }
      if (/^[a-z]:[\\/]/iu.test(decoded)) return full;
      const absTarget = path.resolve(srcRoot, decoded);
      let nextRel = crossDrive
        ? pathToFileURL(absTarget).href
        : path.relative(dstRoot, absTarget).replace(/\\/g, '/');
      if (!nextRel) nextRel = path.basename(absTarget);
      if (angleTarget !== undefined || /[\s()]/u.test(nextRel)) {
        return `${prefix}(<${nextRel}${anchorSuffix}>${titleSuffix})`;
      }
      return `${prefix}(${nextRel}${anchorSuffix}${titleSuffix})`;
    },
  );
}

// 只用围栏外的行定位索引和标题，切片仍从原文取，保留本卡示例和换行。
function* 知识卡结构行(raw, source) {
  let fence = null;
  for (const { 0: line, index } of raw.matchAll(/^[^\r\n]+/gmu)) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
    } else if (mark && (mark[1][0] === '~' || !mark[2].includes('`'))) {
      fence = mark[1];
    } else {
      yield { line, index };
    }
  }
  if (fence) throw Error('知识卡代码围栏未闭合：' + source);
}

function* 知识卡索引项(activeSection, wanted) {
  const link = /\[[^\]]+\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/gu;
  // 无卡号表的旧索引仅登记文件，兼容原取法。
  if (!/^\s*\|\s*卡(?:号|\s*\d)/mu.test(activeSection)) {
    for (const [, source] of activeSection.matchAll(link)) yield { source, ids: [] };
    return;
  }
  for (const [, spec, row] of activeSection.matchAll(/^\s*\|\s*(卡\s*\d[^|\r\n]*)\|(.+)$/gmu)) {
    const ids = 解析知识卡编号列表(spec).filter(t => wanted.has(t.num));
    if (!ids.length) continue;
    const source = [...row.matchAll(link)].at(-1)?.[1];
    if (source) yield { source, ids };
  }
}

export function 提取按需知识卡(ctxDir, spec, targetDirAbs = null, { strict = true } = {}) {
  const targets = 解析知识卡编号列表(spec);
  if (!targets.length) return { picked: [], missing: [], sections: [] };
  const kbRel = '工作室/资料来源/知识库';
  const root = [path.resolve(ctxDir, '../..'), REPO_ROOT, process.cwd(), path.resolve(process.cwd(), '../..')]
    .find(d => fs.existsSync(path.join(d, kbRel)));
  if (!root) {
    const missing = targets.map(t => t.label);
    if (strict && missing.length > 0) {
      throw Error(`显式 --挑卡 找不到知识库目录，未命中知识卡：${missing.join('、')}`);
    }
    return { picked: [], missing, sections: [] };
  }

  const ARCHIVE_KB_FILE_RE = /(?:^|[_-])(?:归档|历史|旧版|备份|淘汰|废弃|archive|old|bak)(?:[_.-]|$)/iu;
  const kbRoot = 本地路径(root, kbRel);
  const indexAbs = 本地路径(kbRoot, '00_index.md');
  const registeredEntries = [];
  const wanted = new Set(targets.map(t => t.num));
  const routes = new Map();
  if (fs.existsSync(indexAbs)) {
    const indexRaw = fs.readFileSync(indexAbs, 'utf8').replace(/^\uFEFF/u, '');
    // 仅扫描“已退役/合并记录”之前的路由表段落，严格区分 现役(active) / 冻结赛道可取(frozen_track) / 未登记或归档(ignored)
    const activeLines = [];
    for (const { line } of 知识卡结构行(indexRaw, '00_index.md')) {
      if (/^ {0,3}##[ \t]+已退役/u.test(line)) break;
      activeLines.push(line);
    }
    const seenRel = new Set();
    for (const { source, ids } of 知识卡索引项(activeLines.join('\n'), wanted)) {
      const relRaw = decodeURIComponent(source).replace(/\\/g, '/').trim();
      if (!relRaw || relRaw.startsWith('..') || path.isAbsolute(relRaw)) continue;
      if (relRaw === '00_index.md' || relRaw.endsWith('/README.md') || relRaw === 'README.md') continue;
      const resolved = 本地路径(kbRoot, relRaw);
      const relFromKb = path.relative(kbRoot, resolved).replace(/\\/g, '/');
      if (relFromKb.startsWith('..') || path.isAbsolute(relFromKb)) continue;
      for (const { num, label } of ids) {
        if (routes.has(num)) throw Error('00_index.md 重号登记：' + label);
        routes.set(num, relFromKb);
      }
      if (!fs.existsSync(resolved) || seenRel.has(relFromKb)) continue;
      seenRel.add(relFromKb);
      registeredEntries.push({
        fileAbs: resolved,
        relSource: relFromKb,
        status: relFromKb.startsWith('冻结卡片库/') ? 'frozen_track' : 'active',
      });
    }
  }
  if (!fs.existsSync(indexAbs)) {
    // 兼容无 00_index.md 的临时测试夹具：仅扫描规范编号现役文件及冻结赛道文件，跳过归档/旧版文件
    for (const ent of fs.readdirSync(kbRoot, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name === '00_index.md') continue;
      if (ARCHIVE_KB_FILE_RE.test(ent.name)) continue;
      registeredEntries.push({
        fileAbs: path.join(kbRoot, ent.name),
        relSource: ent.name,
        status: 'active',
      });
    }
    const frozenDir = 本地路径(kbRoot, '冻结卡片库');
    if (fs.existsSync(frozenDir)) {
      for (const ent of fs.readdirSync(frozenDir, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name === 'README.md') continue;
        if (ARCHIVE_KB_FILE_RE.test(ent.name)) continue;
        registeredEntries.push({
          fileAbs: path.join(frozenDir, ent.name),
          relSource: `冻结卡片库/${ent.name}`,
          status: 'frozen_track',
        });
      }
    }
  }

  const cardMap = new Map();
  const duplicateCards = new Map();
  for (const entry of registeredEntries.sort((a, b) => a.relSource.localeCompare(b.relSource))) {
    const { fileAbs, relSource, status } = entry;
    const raw = fs.readFileSync(fileAbs, 'utf8').replace(/^\uFEFF/u, '');
    const headings = [];
    for (const row of 知识卡结构行(raw, relSource)) {
      if (/^ {0,3}#{1,3}(?:[ \t]|$)/u.test(row.line)) headings.push(row);
    }
    for (const [i, { line, index }] of headings.entries()) {
      const hm = line.match(/^ {0,3}###[ \t]+卡\s*0*(\d+)\b/u);
      if (hm) {
        const num = Number(hm[1]);
        if (!wanted.has(num) || (routes.size && routes.get(num) !== relSource)) continue;
        if (cardMap.has(num)) {
          const prev = duplicateCards.get(num) || [cardMap.get(num).source];
          if (!prev.includes(relSource)) prev.push(relSource);
          duplicateCards.set(num, prev);
          continue;
        }
        cardMap.set(num, {
          fileAbs,
          source: relSource,
          status,
          content: raw.slice(index, headings[i + 1]?.index).trim(),
        });
      }
    }
  }

  const picked = [];
  const missing = [];
  const sections = [];
  for (const t of targets) {
    if (duplicateCards.has(t.num)) {
      throw Error(`知识库存在重号卡片定义：卡 ${String(t.num).padStart(2, '0')}（${duplicateCards.get(t.num).join(' 与 ')}）`);
    }
    const hit = cardMap.get(t.num);
    if (hit) {
      picked.push(t.label);
      const cardBody = targetDirAbs ? 重写嵌入相对链接(hit.content, path.dirname(hit.fileAbs), targetDirAbs) : hit.content;
      const statusLabel = hit.status === 'frozen_track' ? '（冻结赛道卡·显式挑取）' : '';
      sections.push(`> 来源：\`工作室/资料来源/知识库/${hit.source}\`${statusLabel}\n\n${cardBody}`);
    } else {
      missing.push(t.label);
      sections.push(`> [未找到知识卡：${t.label}]`);
    }
  }
  if (strict && missing.length > 0) {
    const details = targets.filter(t => !cardMap.has(t.num))
      .map(t => t.label + '（' + (routes.get(t.num) || '未登记或已退役') + '）');
    throw Error('显式 --挑卡 存在未命中知识卡：' + details.join('、'));
  }
  return { picked, missing, sections };
}

function 解析目标章列表(spec) {
  if (typeof spec !== 'string' || !spec.trim()) throw Error('请通过 --章 指定目标章节（如 "4"、"4-5" 或 "4,5,6"）。');
  const set = new Set();
  for (const raw of spec.trim().split(/[,，]/u)) {
    const part = raw.trim();
    if (!part) throw Error('无效的章节范围：' + spec);
    const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/u);
    if (!m) throw Error('章节范围格式错误：' + part);
    const start = Number(m[1]);
    const end = m[2] !== undefined ? Number(m[2]) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      throw Error('无效的章节号：' + part);
    }
    for (let n = start; n <= end; n++) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

function 解析分章正文文件(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/\r\n/gu, '\n');
  const marker = '<!-- ORIGINAL_BODY_START -->\n';
  const idx = raw.indexOf(marker);
  if (idx === -1) throw Error('分章文件缺少 ORIGINAL_BODY_START 标记：' + filePath);
  const fmBlock = raw.slice(0, idx);
  const body = raw.slice(idx + marker.length);
  const meta = {};
  for (const line of fmBlock.split(/\r?\n/u)) {
    const m = line.match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)$/u);
    if (!m) continue;
    let val = m[2].trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      try { val = JSON.parse(val); } catch { val = val.slice(1, -1); }
    } else if (/^\d+$/u.test(val)) {
      val = Number(val);
    }
    meta[m[1]] = val;
  }
  return { meta, body };
}

function 匹配文件前缀(dirAbs, pattern) {
  if (!fs.existsSync(dirAbs)) return [];
  return fs.readdirSync(dirAbs)
    .filter(name => pattern.test(name))
    .sort()
    .map(name => ({ name, abs: path.join(dirAbs, name) }));
}

function 选取最新版本文件(files) {
  const groups = new Map();
  const parseSemver = name => {
    const m = name.match(/_v?(\d+(?:\.\d+)*)\.md$/iu);
    return m ? m[1].split('.').map(Number) : [0];
  };
  const cmpVer = (a, b) => {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  };
  for (const f of files) {
    const idMatch = f.name.match(/^([A-Z]+-\d+)(?:_|\.|$)/iu);
    const key = idMatch ? idMatch[1].toUpperCase() : f.name.replace(/_v?\d+(?:\.\d+)*\.md$/iu, '').toUpperCase();
    const ver = parseSemver(f.name);
    const prev = groups.get(key);
    if (!prev || cmpVer(ver, prev.ver) > 0 || (cmpVer(ver, prev.ver) === 0 && f.name > prev.file.name)) {
      groups.set(key, { file: f, ver });
    }
  }
  return [...groups.values()].map(g => g.file).sort((a, b) => a.name.localeCompare(b.name));
}

function 提取世界观阶段(worldText, maxCh, { forScreenwriter = false, minCh = 1 } = {}) {
  const lines = ledgerLines(worldText);
  const out = [];
  const blocked = [];
  let inStageTable = false;
  let stageColumn = 0;
  let isScheduleTable = false;
  let tableHeaderSeen = false;
  let skipScreenwriterSection = false;

  const hasChapterRef = text => extractChapterRanges(text, { stripNegated: true }).length > 0;
  const 句子包含未解锁章 = sentence => containsFutureChapterRef(sentence, maxCh);
  const 预清理未解锁括号块 = rawText => {
    let stripped = 0;
    let cur = String(rawText ?? '');
    // 先由内向外剥离含未解锁章号的嵌套/带句号圆括号块，防止 split('。') 从括号中间劈断留下半截“每块能量20发...）。"
    const parenRe = /（(?:[^（）]|（[^（）]*）)*）|\((?:[^()]|\([^()]*\))*\)/gu;
    cur = cur.replace(parenRe, full => {
      if (!句子包含未解锁章(full)) return full;
      const inner = full.slice(1, -1);
      const parts = inner.split(/[；;]/u);
      if (parts.length > 1) {
        const kept = parts.filter(p => {
          if (句子包含未解锁章(p)) {
            stripped++;
            return false;
          }
          return Boolean(p.trim());
        });
        return kept.length ? `${full[0]}${kept.join('；')}${full[full.length - 1]}` : '';
      }
      stripped++;
      return '';
    });
    return { text: cur, stripped };
  };
  const 按顶层顿号或拆分 = clause => {
    const outParts = [];
    let depth = 0;
    let buf = '';
    for (let idx = 0; idx < clause.length; idx++) {
      const ch = clause[idx];
      if (ch === '（' || ch === '(') {
        depth++;
        buf += ch;
      } else if (ch === '）' || ch === ')') {
        depth = Math.max(0, depth - 1);
        buf += ch;
      } else if (depth === 0 && ch === '、') {
        if (buf) outParts.push(buf);
        outParts.push('、');
        buf = '';
      } else if (depth === 0 && ch === '或' && (idx === 0 || /\s/u.test(clause[idx - 1]) || /\s/u.test(clause[idx + 1] || ''))) {
        if (buf) outParts.push(buf);
        outParts.push('或');
        buf = '';
      } else {
        buf += ch;
      }
    }
    if (buf) outParts.push(buf);
    return outParts;
  };
  const 过滤散文段 = rawPara => {
    const pre = 预清理未解锁括号块(rawPara);
    const sentences = pre.text.split('。');
    const kept = [];
    let strippedCount = pre.stripped;
    for (const s of sentences) {
      if (!s) continue;
      if (句子包含未解锁章(s)) {
        const clauses = s.split('；');
        const keptClauses = [];
        for (const c of clauses) {
          if (!c) continue;
          if (句子包含未解锁章(c)) {
            const subParts = 按顶层顿号或拆分(c);
            const keptSubs = [];
            let subStripped = false;
            let skipNextSep = false;
            for (const part of subParts) {
              if (!part) continue;
              if (/^(?:\s*或\s*|、)$/u.test(part)) {
                if (!skipNextSep && keptSubs.length > 0) keptSubs.push(part);
                skipNextSep = false;
                continue;
              }
              if (句子包含未解锁章(part)) {
                strippedCount++;
                subStripped = true;
                if (keptSubs.length && /^(?:\s*或\s*|、)$/u.test(keptSubs[keptSubs.length - 1])) {
                  keptSubs.pop();
                } else {
                  skipNextSep = true;
                }
              } else {
                keptSubs.push(part);
                skipNextSep = false;
              }
            }
            if (!subStripped) strippedCount++;
            else if (keptSubs.length) keptClauses.push(keptSubs.join('').trim());
          } else {
            keptClauses.push(c);
          }
        }
        if (keptClauses.length) kept.push(keptClauses.join('；'));
      } else {
        kept.push(s);
      }
    }
    const text = kept.length ? kept.join('。') + (rawPara.includes('。') && kept.length ? '。' : '') : '';
    return { text, strippedCount };
  };

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const trimmed = line.trim();
    if (forScreenwriter) {
      const hm = trimmed.match(/^(#{2,3})\s+(.+)$/u);
      if (hm) {
        skipScreenwriterSection = /(?:^画风取用|^UI四类权限与声音|^1\.\s*三档分级标准表|五层人声.*单核接力|听感分层|乒乓球式.*剪辑)/u.test(hm[2].trim());
      }
      if (skipScreenwriterSection) continue;
      if (trimmed === '---' || /^(?:<a\s+id=|> \*\*20\d{2}-\d{2}-\d{2}\s*升级为|文学设定取自冻结候选)/u.test(trimmed)) continue;
      if (/(?:highpass=f=|lowshelf=g=|track_vo_danmaku|\|\s*\*\*视觉色系\*\*\s*\||\|\s*\*\*前期核验账本\*\*\s*\||^\s*-\s*\*(?:样例|示例)（)/u.test(trimmed)) continue;
      line = line
        .replace(/[（(]`[^`\n]+\.(?:wav|png|mp4)`[^）)\n]*[）)]/giu, '')
        .replace(/（\*\*注\*\*：[^）]*已最终裁定[^）]*）/gu, '')
        .replace(/[（(][^）)\n]*(?:HUD|L-Cut|低通漏音|送模模糊|四视图)[^）)\n]*[）)]/gu, '');
    }
    if (trimmed.startsWith('|')) {
      const cells = rawTableCells(trimmed);
      const labels = cells.map(s => s.replace(/[*\x60]/gu, '').trim());
      const chapterColumn = labels.findIndex(s => /^起始章(?:节)?(?:$|[（(])/u.test(s));
      const isHeader = !inStageTable || /^\s*\|[\s:-]*-[\s:|-]*$/u.test(lines[i + 1] ?? '');
      if (isHeader && cells.length >= 2 && (chapterColumn >= 0 || /^(时点|起始章|章节|原著节点|节点)/u.test(labels[0]))) {
        stageColumn = Math.max(0, chapterColumn);
        inStageTable = true;
        isScheduleTable = cells.some(c => /排期|视觉拍法|返还内容/u.test(c));
        tableHeaderSeen = false;
        out.push(line);
        continue;
      }
      if (inStageTable && !tableHeaderSeen && cells.every(c => /^:?-{2,}:?$/u.test(c))) {
        tableHeaderSeen = true;
        out.push(line);
        continue;
      }
      if (inStageTable) {
        const cleanFirst = (labels[stageColumn] ?? '').normalize('NFKC');
        const zhStageRe = new RegExp(`^第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})(?:\\s*[—\\-–~至]\\s*第?\\s*(${ZH_OR_ARABIC_NUM_PATTERN}))?\\s*章`, 'u');
        const zhM = cleanFirst.match(zhStageRe);
        const cm = cleanFirst.match(/^Ch\s*0*(\d+)(?:\s*[—\-–~+至-]\s*(?:Ch\s*)?0*(\d+))?/iu)
          ?? cleanFirst.match(/^0*(\d+)(?:\s*[-–~]\s*0*(\d+))?$/u);
        const single = parseCardChapter(cleanFirst);
        if (single > maxCh) {
          blocked.push(cleanFirst);
          continue;
        }
        if (zhM || cm) {
          const startCh = zhM ? parseZhOrArabicInt(zhM[1]) : Number(cm[1]);
          const rawEnd = zhM ? (zhM[2] !== undefined ? parseZhOrArabicInt(zhM[2]) : undefined) : (cm[2] !== undefined ? Number(cm[2]) : undefined);
          const endCh = rawEnd !== undefined && rawEnd !== null ? rawEnd : (/\+/u.test(cleanFirst) ? Infinity : startCh);
          if (startCh !== null && startCh > maxCh) {
            blocked.push((zhM ?? cm)[0]);
            continue;
          }
          if (forScreenwriter && isScheduleTable && endCh !== null && endCh < minCh) {
            continue;
          }
        }
        const visible = cells.map((cell, idx) => idx === stageColumn ? cell : 过滤台账单元格未来剧透(cell, maxCh));
        out.push(visible.some((v, i) => v !== cells[i]) ? '| ' + visible.join(' | ') + ' |' : line);
        continue;
      }
      if (cells.length >= 2 && hasChapterRef(line)) {
        let cellStripped = 0;
        const nextCells = cells.map(c => {
          if (!hasChapterRef(c)) return c;
          const r = 过滤散文段(c);
          cellStripped += r.strippedCount;
          return r.text.trim() || `[> 第 ${maxCh} 章已屏蔽]`;
        });
        if (cellStripped > 0) {
          out.push(`| ${nextCells.join(' | ')} |`);
          continue;
        }
      }
      out.push(line);
      continue;
    } else if (inStageTable) {
      inStageTable = false;
      if (blocked.length) {
        out.push('');
        out.push(`> [已自动屏蔽未解锁后期规则：${blocked.join('、')}，严禁提前剧透]`);
      }
    }

    // 过滤非表格正文与列表项中含后期明确章号的剧透句（支持按「。」和「；」分段，兼顾 [第N章] / ChN 标签）
    if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('<a ') && hasChapterRef(line)) {
      if (/^\s*(?:[-*]|\d+\.)\s+/u.test(trimmed) && 句子包含未解锁章(line)) {
        out.push(`> [已自动过滤本条 > 第 ${maxCh} 章能力/物种样例]`);
        continue;
      }
      const { text: rejoined, strippedCount } = 过滤散文段(line);
      if (strippedCount > 0) {
        if (rejoined.trim()) out.push(rejoined);
        out.push(`> [已自动过滤本段内 ${strippedCount} 条 > 第 ${maxCh} 章能力/装备说明]`);
        continue;
      }
    }
    out.push(line);
  }
  if (inStageTable && blocked.length) {
    out.push('');
    out.push(`> [已自动屏蔽未解锁后期规则：${blocked.join('、')}，严禁提前剧透]`);
  }
  return { text: out.join('\n').trim(), blocked };
}

export function 提取角色名称集合(fileName, content) {
  const names = new Set();
  const base = fileName.replace(/\.md$/u, '').replace(/^\d+_/u, '');
  for (const part of base.split('_')) {
    const clean = part.trim();
    if (clean) names.add(clean);
  }
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/u);
  if (fm) {
    for (const line of fm[1].split(/\r?\n/u)) {
      const m = line.match(/^(?:name|aliases)\s*:\s*(.+)$/u);
      if (!m) continue;
      let val = m[1].trim().replace(/^\[|\]$/gu, '');
      for (const piece of val.split(/[,，、/]/u)) {
        const clean = piece.trim().replace(/^["']|["']$/gu, '');
        if (clean) names.add(clean);
      }
    }
  }
  const h1 = content.match(/^#\s+(.+)$/mu);
  if (h1) {
    const head = h1[1].split(/[｜|（(·]/u)[0].trim();
    if (head && head.length <= 12) names.add(head);
  }
  return [...names];
}

function 提取角色首现章号(content) {
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
  // 旧卡可未填首现章。有声明却读不出唯一章号时，只能在未限章的全量快照里查原卡。
  if (!fm) return content.startsWith('---') && /first_chapter/iu.test(content) ? Infinity : null;
  const rows = fm[1].split(/\r?\n/u).filter(s => /^\s*["']?first_chapter\b/iu.test(s));
  if (!rows.length) return null;
  const m = rows.length === 1 && /^first_chapter\s*:\s*(\d+)\s*$/u.exec(rows[0]);
  return m && Number.isSafeInteger(+m[1]) && +m[1] > 0 ? +m[1] : Infinity;
}

function 显式匹配名(name, content) {
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u);
  if (!fm) {
    if (content.startsWith('---')) return [];
    return [...new Set([...提取角色名称集合('',content), name.replace(/\.md$/iu,'').replace(/^\d+_/u,'')])];
  }
  const rows = fm[1].split(/\r?\n/u);
  const names = rows.filter(s=>/^\s*["']?name\b/iu.test(s));
  const lists = rows.filter(s=>/^\s*["']?aliases\b/iu.test(s));
  const main = names.length === 1 && /^name\s*:\s*([^,，、/[\]]+)$/u.exec(names[0]);
  if (!main || lists.length > 1 || (lists.length && !/^aliases\s*:\s*\[.*\]\s*$/u.test(lists[0]))) return [];
  return 提取角色名称集合('', ['---',...names,...lists,'---'].join('\n'));
}

function 统计角色去重出场次数(aliases, combinedText, isCreatureCard = false) {
  const valid = [...new Set((aliases || []).filter(a => a && a.length >= 2))]
    .sort((a, b) => b.length - a.length);
  if (!valid.length) return 0;
  const parts = valid.map(alias => {
    const esc = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (isCreatureCard) {
      return `(?<!比)${esc}(?!(?:的)?(?:熏|烤|冻|生|熟|卤|腌)?[肉皮油骨血牙汤排干膏筋肚肝肠腿]|(?:还|更)[大小重快猛])`;
    }
    return esc;
  });
  const unionRe = new RegExp(`(?:${parts.join('|')})`, 'gu');
  return [...combinedText.matchAll(unionRe)].length;
}

// 只交回当前章内可认出的名字。体检不展开卡片正文，更不能凭文件名猜人。
export function adoptedCastIndex(ctx,maxCh) {
  const dir=本地路径(ctx.dir,'制作资料/剧情与设定/角色');
  return 解析主源设定文件列表(ctx,dir,'CHAR',/\.md$/iu).flatMap(({name,content,abs})=>{
    const text=content??fs.readFileSync(abs,'utf8');
    const chapter=提取角色首现章号(text);
    if (chapter===Infinity || (chapter && chapter>maxCh)) return [];
    const names=显式匹配名(name,text);
    return names.length ? [names] : [];
  });
}

function 筛选出场角色卡(roleEntries, combinedText, explicitRoles, maxCh = Infinity) {
  const entries = roleEntries.map(e => ({ ...e, content: String(e.content ?? '').trim() }))
    .sort((a,b) => a.name.localeCompare(b.name));
  // 显式点名是交接清单，禁止用文件名片段或同名的未来角色补位。
  if (explicitRoles !== undefined) {
    const want = Array.isArray(explicitRoles) ? explicitRoles :
      typeof explicitRoles === 'string' ? explicitRoles.split(/[,，]/u) : [];
    if (!want.length || want.some(s => typeof s !== 'string' || !s.trim())) throw Error('显式角色须为非空名称或资产号列表');
    const visible = [];
    for (const { name, assetId, abs, content } of entries) {
      if (!content || 提取角色首现章号(content) > maxCh) continue;
      const aliases = 显式匹配名(name, content);
      if (!aliases.length) continue;
      visible.push({ assetId, file:name, abs, aliases, content, compact:false });
    }
    const selected = new Set();
    for (const [i,token] of want.entries()) {
      const key = token.trim();
      const explicitId = /-CHAR-\d+$/iu.test(key) || entries.some(c=>c.assetId===key);
      const matches = visible.filter(c => explicitId ? c.assetId === key : c.aliases.includes(key));
      if (matches.length !== 1) throw Error('显式角色第 '+(i+1)+' 项未能唯一匹配当前章内已采用的角色卡，请核对建卡、采用和首现章，重名时用资产号');
      selected.add(matches[0]);
    }
    return {selected:visible.filter(c=>selected.has(c)), allNames:visible.map(c=>c.aliases[0])};
  }
  const mentionsBothParents = /(?:爸妈|父母|爹娘|二老|老两口|一家三口|一家四口)/u.test(combinedText);

  const selected = [];
  const allNames = [];
  for (const { name, abs, content } of entries) {
    const aliases = 提取角色名称集合(name, content);
    const firstCh = 提取角色首现章号(content);
    if (Number.isFinite(maxCh) && firstCh !== null && firstCh > maxCh) {
      continue;
    }
    const isCreatureCard = /重要生物静态卡|\|\s*\*\*生物定位\*\*\s*\|/u.test(content);
    const isSystemMechCard = /^(?:系统|系统向导|系统提示|世界广播|全服公告)$/u.test(aliases[0] ?? '') || /系统角色|机械播报/u.test(content.slice(0, 200));
    allNames.push(aliases[0] ?? name);
    // 系统/机械角色不跳过，改为只保留其口吻与禁句红线，避免丢失核心台词规范
    const isParentCard = mentionsBothParents && aliases.some(a => /(?:父|母|爸|妈)$/u.test(a));
    const isLeadCard = /^01_/u.test(name);
    const mentionCount = 统计角色去重出场次数(aliases, combinedText, isCreatureCard);
    if (isParentCard || mentionCount > 0) {
      const compact = !isLeadCard && (isSystemMechCard || mentionCount < 15);
      selected.push({ file: name, abs, aliases, content, mentionCount, compact });
    }
  }
  return { selected, allNames };
}

function 清洗角色卡正文(raw, maxCh = Infinity, { forScreenwriter = false, compact = false } = {}) {
  const stripped = raw
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, '')
    .replace(/^>(?!\s*(?:⚠️|注意|\*\*原著笔误|.*笔误|.*\d{4}-\d{2}-\d{2}.*本名))[^\n]*STATE-001[^\n]*\n\n?/gmu, '')
    .replace(/^(>[^\n]*?(?:⚠️|注意|笔误|本名)[^\n]*?)[\s。；，]*[^。；，\n]*STATE-001[^\n]*$/gmu, '$1')
    .trim();
  if (!Number.isFinite(maxCh) && !forScreenwriter) return stripped;
  const out = [];
  for (const line of stripped.split(/\r?\n/u)) {
    const t = line.trim();
    if (t.startsWith('|')) {
      const cells = rawTableCells(t);
      if (cells.length === 2 && forScreenwriter && (/^字段$/u.test(cells[0].replace(/\*\*/gu, '')) || cells.every(c => /^:?-{2,}:?$/u.test(c)))) {
        continue;
      }
      if (cells.length >= 2 && !cells.every(c => /^:?-{2,}:?$/u.test(c))) {
        const cleanField = cells[0].replace(/\*\*/gu, '').trim();
        if (forScreenwriter && /(?:分阶段)?定妆|声线\s*ID|资产\s*ID|视觉参考|视觉定妆/iu.test(cleanField)) {
          continue;
        }
        // 即使 compact 次要角色也必须保留「互称与关系」「物理与行为底线」「绝不说的话」，防止配角工具人化与 OOC
        if (forScreenwriter && compact && /外貌特征|体态与身形|服装与配饰/u.test(cleanField)) {
          continue;
        }
        const nextCells = cells.map((c, idx) => {
          if (idx === 0) return c;
          const parts = c.split(/<br\s*\/?>/giu);
          const cleanParts = parts
            .map(p => (Number.isFinite(maxCh) ? 过滤台账单元格未来剧透(p, maxCh) : p))
            .map(p => (forScreenwriter
              ? p
                .replace(/：\s*(?:EP\d+|新?\s*第\s*\d+\s*集)[^<]*$/u, '')
                .trim()
              : p))
            .filter(p => p && !/^[①②③④⑤⑥⑦⑧⑨\s。；，、]*$/u.test(p) && (!Number.isFinite(maxCh) || !p.startsWith(`[> 第 ${maxCh} 章已屏蔽]`)));
          if (!cleanParts.length) return Number.isFinite(maxCh) ? `[> 第 ${maxCh} 章已屏蔽]` : '';
          return forScreenwriter ? cleanParts.join('；') : cleanParts.join('<br>');
        });
        if (forScreenwriter && cells.length === 2) {
          out.push(`- ${nextCells[0]}：${nextCells[1]}`);
        } else {
          out.push(`| ${nextCells.join(' | ')} |`);
        }
        continue;
      }
    } else if (Number.isFinite(maxCh) && 含未来章节引用(line, maxCh)) {
      const filtered = 过滤台账单元格未来剧透(line, maxCh);
      if (filtered && !filtered.startsWith(`[> 第 ${maxCh} 章已屏蔽]`)) out.push(filtered);
      continue;
    }
    if (forScreenwriter && /首季禁用/u.test(t) && t.startsWith('-')) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

function 提取索引卡(indexDirAbs, chapters, partial=new Set()) {
  if (!fs.existsSync(indexDirAbs)) return [];
  const target = new Set(chapters);
  const minCh = chapters[0], maxCh = chapters.at(-1);
  const windowMin = Math.max(1, minCh - 1);
  const windowMax = maxCh;
  const cards = [];
  const splitHeadingRe = new RegExp(`(?=^ {0,3}###\\s*第\\s*${ZH_OR_ARABIC_NUM_PATTERN}\\s*章)`, 'gmu');
  const matchHeadingRe = new RegExp(`^ {0,3}###\\s*第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章(.*)$`, 'mu');
  for (const name of fs.readdirSync(indexDirAbs).filter(n => n.endsWith('.md')).sort(naturalCompare)) {
    const raw = fs.readFileSync(path.join(indexDirAbs, name), 'utf8').trim();
    const sections = raw.split(splitHeadingRe);
    const kept = [];
    const chNos = [];
    let foldedPastCount = 0;
    let foldedCount = 0;
    for (const sec of sections) {
      const hm = sec.match(matchHeadingRe);
      if (!hm) {
        const cleanHead = sec
          .split(/\r?\n/u)
          .filter(l => !/^>\s*覆盖原著第/u.test(l.trim()))
          .join('\n')
          .trimEnd();
        if (cleanHead) kept.push(cleanHead);
        continue;
      }
      const ch = parseZhOrArabicInt(hm[1]);
      if (ch === null) continue;
      if (partial.has(ch)) continue;
      if (ch < windowMin) {
        foldedPastCount++;
      } else if (ch <= windowMax) {
        if (!target.has(ch) && !target.has(ch + 1)) continue;
        chNos.push(ch);
        const clipBullet = s => (s.length > 220 ? s.slice(0, 218)+'…' : s);
        if (!target.has(ch)) {
          const restLines = sec.slice(hm[0].length).trim().split(/\r?\n/u).filter(Boolean).slice(0, 2).map(clipBullet);
          const briefRest = restLines.length ? `\n${restLines.join('\n')}` : '';
          const label = ch < minCh ? '上集已拍前情锚点' : '相邻章前情参考';
          kept.push(`### 第${hm[1]}章${hm[2]}【${label}】${briefRest}`);
        } else {
          // 目标章保留金句、知情变化、伏笔与禁区（最多 4 行），避免遗失原著金句与认知差
          const allRest = sec.slice(hm[0].length).trim().split(/\r?\n/u).filter(Boolean);
          const keyLines = allRest.filter(l => /金句|弹幕|知情|认知差|伏笔|暗线|状态|锚点|禁区|注意|结余|道具/u.test(l));
          const picked = (keyLines.length ? keyLines : allRest).slice(0, 4).map(clipBullet);
          const briefRest = picked.length ? `\n${picked.join('\n')}` : '';
          kept.push(`### 第${hm[1]}章${hm[2]}${briefRest}`);
        }
      } else {
        foldedCount++;
      }
    }
    if (!chNos.length) continue;
    const cMin = Math.min(...chNos);
    const cMax = Math.max(...chNos);
    if (foldedPastCount > 0) {
      kept.splice(1, 0, `> [已自动折叠早期已拍章节索引（<第 ${windowMin} 章）：共 ${foldedPastCount} 章]`);
    }
    if (foldedCount > 0) {
      kept.push(`> [已自动折叠远期章节索引（>第 ${windowMax} 章）：共 ${foldedCount} 章，防止提前剧透]`);
    }
    cards.push({ file: name, range: [cMin, cMax], overlaps: true, content: kept.join('\n\n').trim() });
  }
  return cards;
}

function 格式化已校验上集状态表(parsedLedger, matchedRow, { forScreenwriter = false } = {}) {
  const dropVerColIdx = forScreenwriter
    ? parsedLedger.headerCells.findIndex(c => /现行剧本版本|剧本版本|工程状态/u.test(c))
    : -1;
  const rows = [...parsedLedger.rawHeaderLines, matchedRow.raw];
  if (dropVerColIdx < 0) return rows.join('\n');
  return rows.map(r => {
    const cells = rawTableCells(r).filter((_, idx) => idx !== dropVerColIdx);
    return `| ${cells.join(' | ')} |`;
  }).join('\n');
}

function 提取台账首现章号(cell) {
  const first = parseLedgerFirstChapter(cell);
  if (first > 0) return first;
  const text = String(cell ?? '').replace(/\*\*/gu, '').trim();
  const ranges = extractChapterRanges(text, { stripNegated: false });
  if (ranges.length) return ranges[0][0];
  const plain = text.match(/^\s*0*(\d+)\b/u) ?? text.match(/(\d+)/u);
  if (plain) return Number(plain[1]);
  const zhPlain = parseZhOrArabicInt(text);
  return zhPlain && zhPlain > 0 ? zhPlain : null;
}

function 含未来章节引用(text, maxCh) {
  return containsFutureChapterRef(text, maxCh);
}

function 过滤台账单元格未来剧透(cell, maxCh) {
  if (!含未来章节引用(cell, maxCh)) return cell;
  // 1. 先剔除括号内指向未来章节的补充说明
  let cleaned = String(cell).replace(/[（(][^）)]*[）)]/gu, m => (含未来章节引用(m, maxCh) ? '' : m));
  // 2. 将跨未来范围（如 Ch16–20 / 第十六—二十章，起点<=maxCh且终点>maxCh）截断为已解锁起点
  const zhSpanRe = new RegExp(`第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章?\\s*[—\\-–~至-]\\s*第?\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章`, 'gu');
  cleaned = cleaned
    .replace(
      /\b(Ch\s*0*(\d+))\s*[—\-–~至-]\s*(?:Ch\s*)?0*(\d+)\b/giu,
      (full, startExpr, chA, chB) => (Number(chA) <= maxCh && Number(chB) > maxCh ? startExpr : full),
    )
    .replace(
      zhSpanRe,
      (full, zhA, zhB) => {
        const a = parseZhOrArabicInt(zhA);
        const b = parseZhOrArabicInt(zhB);
        return a !== null && b !== null && a <= maxCh && b > maxCh ? `第${a}章` : full;
      },
    );
  if (!含未来章节引用(cleaned, maxCh)) {
    return cleaned.trim() || `[> 第 ${maxCh} 章已屏蔽]`;
  }
  // 3. 按大句（。；;）与小分句（、，,→/）剔除指向未来章节的剧透分句及其后置延续
  const majorParts = cleaned.split(/([。；;])/u);
  const keptMajors = [];
  for (let i = 0; i < majorParts.length; i += 2) {
    const clause = majorParts[i] ?? '';
    const sep = majorParts[i + 1] ?? '';
    if (!clause.trim()) continue;
    if (!含未来章节引用(clause, maxCh)) {
      keptMajors.push(clause.trim() + sep);
      continue;
    }
    const subParts = clause.split(/([、，,→]|->|\s*\/\s*)/u);
    const keptSubs = [];
    for (let j = 0; j < subParts.length; j += 2) {
      const sub = subParts[j] ?? '';
      const subSep = subParts[j + 1] ?? '';
      if (!sub.trim()) continue;
      if (含未来章节引用(sub, maxCh)) break;
      keptSubs.push(sub.trim() + subSep);
    }
    const rebuilt = keptSubs.join('').replace(/[、，,→/\-\s]+$/u, '').trim();
    if (rebuilt) keptMajors.push(rebuilt + sep);
  }
  const result = keptMajors.join('').replace(/[。；;、，,→/\-\s]+$/u, '').trim();
  return result || `[> 第 ${maxCh} 章已屏蔽]`;
}

function 解析伏笔列(cells) {
  const headers = cells.map(c => c.replace(/[*\x60]/gu, '').trim());
  const planted = headers.findIndex(c => /^埋设章/u.test(c));
  if (planted < 0) return null;
  const payoff = headers.findIndex(c => /^(?:计划)?回收章/u.test(c));
  const outcome = headers.map((c, i) => i === payoff || /^(?:状态|回收代价|反转设计)/u.test(c));
  return { planted, payoff, outcome };
}

function 过滤台账行(cells, maxCh, foreshadow) {
  const pending = foreshadow && foreshadow.payoff >= 0 && 含未来章节引用(cells[foreshadow.payoff] ?? '', maxCh);
  return cells.map((cell, i) => pending && foreshadow.outcome[i]
    ? '[未到回收章]'
    : 过滤台账单元格未来剧透(cell, maxCh));
}

function 提取按章过滤台账(tableText, maxCh, itemLabel = '道具/生物', { forScreenwriter = false, minCh = 1, combinedText = '' } = {}) {
  const lines = ledgerLines(tableText);
  const out = [];
  const blockedChapters = [];
  let inTable = false;
  let chColIdx = -1;
  let nameColIdx = -1;
  let foreshadow = null;
  let dropColSet = new Set();
  let sepSeen = false;
  const foldedEarlyNames = [];
  const retiredEarlyNames = [];
  let unlockedCampStages = new Map();

  const dropMarkedCols = arr => (dropColSet.size ? arr.filter((_, idx) => !dropColSet.has(idx)) : arr);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const trimmed = line.trim();
    if (forScreenwriter && /^>\s*本台账为/u.test(trimmed)) continue;
    if (trimmed.startsWith('|')) {
      const cells = rawTableCells(trimmed);
      if (!inTable) {
        foreshadow = 解析伏笔列(cells);
        const idx = foreshadow?.planted ?? cells.findIndex(c => /首次|首现章|出现章|起始章/u.test(c));
        if (idx !== -1) {
          inTable = true;
          chColIdx = idx;
          nameColIdx = cells.findIndex(c => /名称|道具|场景/u.test(c));
          sepSeen = false;
          foldedEarlyNames.length = 0;
          retiredEarlyNames.length = 0;
          let tableEnd = lineIdx + 1;
          while (tableEnd < lines.length && lines[tableEnd].trim().startsWith('|')) tableEnd++;
          unlockedCampStages = collectUnlockedCampStages(lines.slice(lineIdx + 1, tableEnd), {
            chColIdx,
            nameColIdx,
            upToCh: minCh,
          });
          dropColSet = new Set();
          if (forScreenwriter) {
            cells.forEach((c, cIdx) => {
              if (/视觉参考|视觉资产|资产号|定妆参考|参考图|镜头可用面/iu.test(c)) dropColSet.add(cIdx);
            });
          }
        }
        out.push(dropColSet.size ? `| ${dropMarkedCols(cells).join(' | ')} |` : line);
        continue;
      }
      if (!sepSeen && cells.every(c => /^:?-{2,}:?$/u.test(c))) {
        sepSeen = true;
        out.push(dropColSet.size ? `| ${dropMarkedCols(cells).join(' | ')} |` : line);
        continue;
      }
      if (inTable && chColIdx >= 0) {
        const cell = cells[chColIdx] ?? '';
          // 埋设章/集可能只填了 EP，不能把集号当作章号。
          const chNum = foreshadow ? extractChapterRanges(cell)[0]?.[0] ?? null : 提取台账首现章号(cell);
        if (chNum !== null && chNum > maxCh) {
          blockedChapters.push(`第${chNum}章`);
          continue;
        }
        // 必须先剥离 >maxCh 的未来剧透，再评估当前生命周期（严防“已在第25章耗尽”在第10集提前杀死现役道具）
          const filteredCells = 过滤台账行(cells, maxCh, foreshadow);
        if (forScreenwriter && minCh >= 5 && chNum !== null && chNum < minCh) {
          const fullNameCell = (nameColIdx >= 0 ? filteredCells[nameColIdx] : '').replace(/\*\*/gu, '').trim();
          const rawName = fullNameCell.split(/[（(/]/u)[0].trim();
          const isCreatureRow = /异兽|猛兽|生物/u.test(fullNameCell);
          const mentionedNow = rawName && rawName.length >= 2 && 统计角色去重出场次数([rawName], combinedText, isCreatureRow) > 0;
          if (!mentionedNow) {
            const lifecycle = analyzeLedgerRowLifecycle({
              rawName,
              fullNameCell,
              filteredCells,
              minCh,
              maxCh,
              unlockedCampStages,
            });
            if (rawName) {
              if (lifecycle.isRetired) {
                // 仅把确属已迁离营地或淘汰武器的防穿帮项放入退场提醒（忽略纯一次性食材/过场野兽免撑长上下文）
                if (!isCreatureRow && /迁离|弃离|阶段|退居备用|搬前|折断|损毁|报废|淘汰/u.test(lifecycle.retireReason)) {
                  retiredEarlyNames.push(`${rawName}（${lifecycle.retireReason}）`);
                }
              } else {
                foldedEarlyNames.push(rawName);
              }
            }
            continue;
          }
        }
        const keptCells = dropMarkedCols(filteredCells);
        const changed = dropColSet.size > 0 || filteredCells.some((c, idx) => c !== cells[idx]);
        out.push(changed ? `| ${keptCells.join(' | ')} |` : line);
        continue;
      }
      out.push(line);
    } else {
      if (inTable && foldedEarlyNames.length) {
        out.push('');
        out.push(`> 早期已解锁常驻${itemLabel}速查：${foldedEarlyNames.join('；')}`);
        foldedEarlyNames.length = 0;
      }
      if (inTable && retiredEarlyNames.length) {
        out.push('');
        out.push(`> ⛔ 已退场/禁混用历史${itemLabel}（严禁在当前集复活穿帮）：${retiredEarlyNames.join('；')}`);
        retiredEarlyNames.length = 0;
      }
      if (inTable && blockedChapters.length) {
        const uniq = [...new Set(blockedChapters)];
        out.push('');
        out.push(`> [已自动屏蔽未出场后期${itemLabel}（>${maxCh}章）：共 ${blockedChapters.length} 项（自${uniq.join('、')}起）]`);
        blockedChapters.length = 0;
      }
      inTable = false;
      chColIdx = -1;
      out.push(line);
    }
  }
  if (inTable && foldedEarlyNames.length) {
    out.push('');
    out.push(`> 早期已解锁常驻${itemLabel}速查：${foldedEarlyNames.join('；')}`);
  }
  if (inTable && retiredEarlyNames.length) {
    out.push('');
    out.push(`> ⛔ 已退场/禁混用历史${itemLabel}（严禁在当前集复活穿帮）：${retiredEarlyNames.join('；')}`);
  }
  if (inTable && blockedChapters.length) {
    const uniq = [...new Set(blockedChapters)];
    out.push('');
    out.push(`> [已自动屏蔽未出场后期${itemLabel}（>${maxCh}章）：共 ${blockedChapters.length} 项（自${uniq.join('、')}起）]`);
  }
  return out.join('\n').trim();
}

function 提取道具台账(propText, maxCh, opts = {}) {
  return 提取按章过滤台账(propText, maxCh, '道具/生物', opts);
}

function 提取高潮预警(plotText, chapters) {
  const warnings = [];
  let colMap = null;
  let inAlertTable = false;
  for (const line of plotText.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      colMap = null;
      inAlertTable = false;
      continue;
    }
    const cells = rawTableCells(trimmed);
    if (cells.length < 3) continue;
    if (cells.every(c => /^:?-{2,}:?$/u.test(c))) continue;
    if (!inAlertTable) {
      if (cells.some(c => /篇章|阶段|原著覆盖|国家叙事/u.test(c))) {
        colMap = null;
        continue;
      }
      if (!cells.some(c => /(?:第\s*)?\d+\s*章|\bCh\s*\d+\b/iu.test(c))
        && (cells[0] === '编号' || cells.some(c => /原著章节与|高潮|大场面|定调|预警/u.test(c)))) {
        inAlertTable = true;
        colMap = {
          id: Math.max(0, cells.findIndex(c => /编号/.test(c))),
          ep: cells.findIndex(c => /集数|锚点/.test(c)),
          ch: cells.findIndex(c => /原著章节|章节|高潮|大场面/.test(c)),
          asset: cells.findIndex(c => /已有资产|资产/.test(c)),
          question: cells.findIndex(c => /定调|问题/.test(c)),
        };
      }
      continue;
    }
    const chIdx = colMap?.ch >= 0 ? colMap.ch :
      cells.findIndex((c,i) => i !== colMap?.asset && i !== colMap?.question && extractChapterRanges(c).length);
    if (chIdx < 0) continue;
    const chCell = cells[chIdx] ?? '';
    const hit = extractChapterRanges(chCell).some(([s,e]) => chapters.some(ch => (ch >= s && ch <= e) || ch + 1 === s));
    if (hit) {
      const idIdx = colMap ? colMap.id : 0;
      const epIdx = colMap && colMap.ep >= 0 ? colMap.ep : (chIdx > 1 ? 1 : -1);
      const assetIdx = colMap && colMap.asset >= 0 ? colMap.asset : chIdx + 1;
      const qIdx = colMap && colMap.question >= 0 ? colMap.question : chIdx + 2;
      warnings.push({
        编号: cells[idIdx] ?? cells[0],
        集数锚点: epIdx >= 0 ? (cells[epIdx] ?? '') : '',
        章节与高潮: chCell,
        已有资产: cells[assetIdx] ?? '',
        待定调问题: cells[qIdx] ?? '',
      });
    }
  }
  return warnings;
}

function 判定高潮定调状态(问题) {
  const text = 问题.trim().replace(/^\*\*\s*/u, '');
  const unquoted = text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/gu, '');
  const hasRuling = /【[^】]*(?:裁定|已拍板|已定调)[^】]*】|最终裁定|已裁定|已拍板|已定调/u.test(text);
  const startsWithRuling = /^(?:【[^】]*(?:裁定|已拍板|已定调)[^】]*】|(?:最终裁定|已裁定|已拍板|已定调))/u.test(text);
  const hasPending = /[？?]|部分(?:已)?(?:裁定|拍板|定调)|待定|待拍板|待确认|待裁定|未定|是否/u.test(unquoted);
  if (startsWithRuling && !hasPending) {
    return '已锁定';
  }
  if (hasRuling) {
    return '部分已裁定';
  }
  return '待定调';
}

class 未登记设定错误 extends Error {}

export function 解析主源设定文件列表(ctxOrDir, settingDirAbs, assetType, fallbackPattern) {
  const isCtx = Boolean(ctxOrDir && typeof ctxOrDir === 'object' && ctxOrDir.dir);
  const projectDir = isCtx ? ctxOrDir.dir : String(ctxOrDir);
  const diskCandidates = 匹配文件前缀(settingDirAbs, fallbackPattern);
  const dbPath = path.join(projectDir, '项目数据库.sqlite');

  let activeDb = isCtx && ctxOrDir.db ? ctxOrDir.db : null;
  let ownedDb = null;
  if (!activeDb && fs.existsSync(dbPath)) {
    ownedDb = new DatabaseSync(dbPath, { readOnly: true });
    activeDb = ownedDb;
  }

  if (!activeDb) {
    if (diskCandidates.length > 0) {
      throw Error(
        `项目尚未建立或连接 SQLite 主源，禁止绕过数据库直接按文件名读取磁盘 ${assetType} 设定（${diskCandidates.map(f => f.name).join('、')}）！`,
      );
    }
    return [];
  }

  try {
    const queryCtx = isCtx && ctxOrDir.db ? ctxOrDir : { id: isCtx ? ctxOrDir.id : path.basename(projectDir), dir: projectDir, db: activeDb };
    const adoptedMap = new Map();
    const rows = activeDb.prepare(`
      SELECT c.资产编号, c.版本号, a.类型
      FROM 采用 c
      JOIN 资产 a ON a.编号 = c.资产编号
      WHERE a.类型 = ?
      ORDER BY c.资产编号
    `).all(assetType);

    for (const row of rows) {
      const snap = 精确版本(queryCtx, row.资产编号, row.版本号);
      const sf = snap.body?.data?.source_file ? String(snap.body.data.source_file).replace(/\\/g, '/') : null;
      const snapSha = snap.body?.data?.sha256 || null;
      let content = typeof snap.body?.data?.content === 'string' ? snap.body.data.content : null;
      if (sf && !fallbackPattern.test(path.posix.basename(sf))) continue;
      // 历史迁入的非 Markdown 结构化 LOC/PROP/CHAR 资产（既无 source_file 也无正文文本）跳过，避免阻断备稿包
      if (!sf && content === null && (assetType === 'LOC' || assetType === 'PROP' || assetType === 'CHAR')) {
        continue;
      }
      const abs = sf ? 本地路径(projectDir, sf) : path.join(settingDirAbs, `${row.资产编号}@${row.版本号}.md`);
      if (sf && settingDirAbs) {
        const relToDir = path.relative(path.resolve(settingDirAbs), path.resolve(abs)).replace(/\\/g, '/');
        if (!relToDir || relToDir === '..' || relToDir.startsWith('../') || path.isAbsolute(relToDir)) continue;
      }
      if (sf && fs.existsSync(abs)) {
        const diskBytes = fs.readFileSync(abs);
        if (snapSha && SHA(diskBytes) !== snapSha) {
          throw Error(`已采用 ${assetType} 设定磁盘与冻结快照漂移 (${row.资产编号}@${row.版本号}: ${sf})，请先显式运行 接入 同步设定 --请求`);
        }
        if (content === null) content = diskBytes.toString('utf8');
      }
      if (content === null) {
        throw Error(`已采用 ${assetType} 冻结快照缺少正文 (${row.资产编号}@${row.版本号})`);
      }
      adoptedMap.set(row.资产编号, {
        assetId: row.资产编号,
        version: row.版本号,
        name: sf ? path.posix.basename(sf) : `${row.资产编号}@${row.版本号}`,
        abs,
        rel: sf || `冻结快照/${row.资产编号}/${row.版本号}`,
        content,
      });
    }

    if (adoptedMap.size === 0) {
      if (diskCandidates.length > 0) {
        throw new 未登记设定错误(
          `检测到磁盘存在未显式登记采用的 ${assetType} 设定文件（${diskCandidates.map(f => f.name).join('、')}）：新剧首次登记须显式通过「接入 同步设定 --请求」入库采用，已禁用磁盘回退与按文件名猜最新版！`,
        );
      }
      return [];
    }

    const srcRelMap = new Map(
      [...adoptedMap.entries()]
        .filter(([, info]) => info.rel && !info.rel.startsWith('冻结快照/'))
        .map(([id, info]) => [id, info.rel]),
    );
    if (srcRelMap.size > 0) {
      const shadowErrs = detectShadowSettingFiles(projectDir, srcRelMap, { strictAllGroups: false });
      if (shadowErrs.length > 0) {
        throw Error(shadowErrs.join('；'));
      }
    }
    return [...adoptedMap.values()];
  } finally {
    if (ownedDb) {
      try { ownedDb.close(); } catch { /* ignore */ }
    }
  }
}

function 冻结剧本原文({ body, dir, files }) {
  const attachments = Object.keys(files).filter(p => /\.md$/iu.test(p));
  return body.data?.content ?? (attachments.length === 1 ? fs.readFileSync(本地路径(dir, attachments[0]), 'utf8') : null);
}

function 备稿题头(ctx, row) {
  const raw = 冻结剧本原文(精确版本(ctx, row.资产编号, row.版本号));
  return typeof raw === 'string' ? raw.split('\n', 12).join('\n') : '';
}

// 编剧和导演共用集号、冻结正文和上集来源校验。章节号不能直接当集号。
export function 读取冻结剧本(ctx, id, version, episode, policy = {}) {
  const snap = 精确版本(ctx, id, version);
  const { body } = snap;
  if (body.project_id !== ctx.id || body.asset_id !== id || body.version !== version || body.type !== 'SC') throw Error('剧本快照身份不符');
  const raw = 冻结剧本原文(snap);
  if (typeof raw !== 'string' || !raw.trim()) throw Error('剧本正文不明');
  const parsed = parseScreenplayMarkdown(raw, { syncPolicy: policy });
  if (parseEpisodeNumber(parsed.title) !== episode) throw Error('剧本标题集号不符');
  return parsed;
}

export function 分集剧本登记(ctx) {
  return ctx.db?.prepare("SELECT 编号 AS 资产编号, 版本号, 标题 FROM 资产 LEFT JOIN 采用 ON 编号=资产编号 WHERE 类型='SC'")
    .all().map(row => ({ ...row, 集号: parseEpisodeNumber(row.标题) })) || [];
}

// 只取已采用剧本的主改编范围，排除调序旁注。多集共用一章时由明确的上集消歧。
function 备稿集号(ctx, chapter, plot, prev, requested, endLine) {
  const from = Number(chapter.meta.start_line), to = Number(chapter.meta.end_line);
  const adopted = 分集剧本登记(ctx).filter(row => row.版本号 && row.集号);
  const matches = new Set();
  const sameChapter = [];
  let laterOverlap = false;
  if (from > 0 && to >= from) {
    for (const row of adopted) {
      const header = 备稿题头(ctx, row);
      const range = headerRange(header);
      if (range && range[0] <= to && range[1] >= from) {
        if (parseEpisodeNumber(header.match(/^#\s+(.+)$/mu)?.[1]) !== row.集号) throw Error('采用稿标题与登记集号不符，无法定位本集。');
        sameChapter.push({ ep: row.集号, start: range[0], end: range[1] });
        if (!requested || (range[0] <= requested[1] && range[1] >= requested[0])) matches.add(row.集号);
      } else if (range && range[0] > to && range[0] <= endLine) {
        laterOverlap = true;
      }
    }
  }
  // 同章续写时，裁掉的上集仍是承接依据。已采用的本集优先，未开写时才取指定章内的剩余行。
  const [last, second] = sameChapter.filter(x => !requested || x.end < requested[0]).sort((a, b) => b.end - a.end);
  const continueChapter = !requested && last && last.ep === prev && last.end < to
    && !adopted.some(row => row.集号 === prev + 1) && sameChapter.every(x => x.ep <= prev);
  if (requested && !matches.size && sameChapter.some(x => x.ep === prev && x.end >= requested[0])) {
    throw Error('同章续写行号须在上集采用稿的取材范围之后，请核对 --上集 和 --行号。');
  }
  if (continueChapter || (last && requested && !matches.size)) {
    if (last.end === second?.end || adopted.filter(row => row.集号 === last.ep).length !== 1) {
      throw Error('上集采用稿范围有歧义，请核对剧本与行号。');
    }
    if (prev !== last.ep) throw Error(`上集集号不符，本章续写须核对 --上集 EP${last.ep}。`);
    if (laterOverlap || adopted.some(row => row.集号 === prev + 1)) {
      throw Error('本集取材与采用稿不符，请核对已采用的剧本与行号。');
    }
    const plan = 提取集数到起始章映射(plot);
    const planned = plan.get(prev + 1);
    if (planned !== undefined && planned !== chapter.chNo) throw Error('本集起始章与分集规划不符，请核对上集和取材行号。');
    if (continueChapter && [...plan].some(([ep, ch]) => ep > prev + 1 && ch === chapter.chNo)) {
      throw Error('本章还规划了后续集，请用 --行号 限定本集取材。');
    }
    return { episode: prev + 1, tail: continueChapter ? [last.end + 1, endLine] : null };
  }
  // 集号能消除共章歧义，不能据此把相邻两集的行段合成一段。两集复用的行须仍在本集范围内。
  if (requested && (matches.size > 1 || (matches.size && laterOverlap))
      && !sameChapter.some(x => x.ep === prev + 1 && x.start <= requested[0] && x.end >= requested[1])) {
    throw Error('取材行号跨越多集采用稿，请用 --行号 限定在本集范围内。');
  }
  if (!matches.size) {
    for (const [ep, ch] of 提取集数到起始章映射(plot)) if (ch === chapter.chNo) matches.add(ep);
  }
  if (matches.size === 1) return { episode: [...matches][0] };
  if (matches.size > 1) {
    if (prev !== null && matches.has(prev + 1)) return { episode: prev + 1 };
    throw Error('目标章横跨多集，请用 --集 或 --上集 明确本次承接的集号。');
  }
  return { episode: chapter.chNo === 1 ? 1 : null };
}


export function 核对上集承接(ctx, r, currentEpNum, minCh) {
  const explicit = String(r.上集 ?? '').trim();
  const given = parseEpisodeNumber(explicit);
  const expected = currentEpNum === null ? given : currentEpNum - 1;
  if (explicit && (given === null || given !== expected)) {
    throw Error('上集集号不符，当前集应衔接 EP' + expected + '，已拒绝静默兜底最后一行。');
  }
  const hint = explicit || (expected > 0 ? 'EP' + expected : null);
  const fallback = r.上集剧本 ? 提取上集剧本末态(ctx.dir, r.上集剧本, expected) : null;
  const notes = [];
  let locked = null;
  if (fallback) {
    if (expected === null) throw Error('无法确认本集与上集的关系，请用 --上集 标明上集集号。');
    const rows = 分集剧本登记(ctx).filter(x => x.集号 === expected);
    const active = rows.filter(x => x.版本号);
    if (rows.length && active.length !== 1) throw Error('上集剧本未唯一采用，禁止用工作稿替代锁稿。');
    if (active.length) {
      const { 资产编号: id, 版本号: version } = active[0];
      if (读取冻结剧本(ctx, id, version, expected).baseSha256 !== fallback.sha256) throw Error('上集剧本与采用快照不符，禁止用工作稿替代锁稿。');
      locked = id + '@' + version;
    }
  }
  const bundle = loadAdoptedStateLedger(ctx, { allowLegacyCompact: true });
  const hasState = fallback && bundle.entries.some(e => e.parsed.rows.some(row =>
    !row.isPreFilled && matchesEpisodeBoundary((row.cells[0] || '').replace(/\*\*/gu, ''), hint)));
  const ledger = !fallback || hasState
    ? resolvePrevEpisodeFromLedger(bundle, { prevEpHint: hint, currentEpNum, minCh }) : null;
  const script = ledger ? null : fallback;
  if (script && !locked) notes.push('上集无可比对的采用快照，所给剧本仅暂接，须复核锁稿。');
  const row = ledger?.matchedRow;
  const signoff = 签发依据(ctx, expected, notes);
  if (script && signoff.length) throw Error('上集已有签发单，缺少有效 STATE 时不能用剧本代替成片结余。');
  const proof = {
    上集: hint, 来源: row ? 'STATE' : script ? '剧本暂接' : expected===0 ? '首集' : '待核',
    成片依据:expected===0?'首集': signoff.length===1 && signoff[0].终审 ? '已定位签发工程' : signoff.length || notes.length ? '签发线索待核' : '未见已核签发',
    版本: row ? ledger.entry.assetId + '@' + ledger.entry.version : locked,
    摘要: row ? SHA(row.raw) : script?.sha256 ?? null, 签发: signoff, 待核: notes,
  };
  return { ledger, script, proof };
}

export function 提取上集剧本末态(ctxDir, prevScriptRel, expectedEpisode = null) {
  const prevAbs = 解析项目输入路径(ctxDir, prevScriptRel, '请通过 --上集剧本 指定上集已锁定剧本路径。');
  if (!fs.existsSync(prevAbs) || !fs.statSync(prevAbs).isFile()) {
    throw Error(`找不到 --上集剧本 指定文件：${prevScriptRel}`);
  }
  const raw = fs.readFileSync(prevAbs, 'utf8');
  const parsed = parseScreenplayMarkdown(raw);
  const endLines = (parsed.endStateLines || []).filter(line => line.trim() && !/^-{3,}$/u.test(line.trim()));
  if (!endLines.length) {
    throw Error(`上集剧本缺少「## 集末状态」区块，无法作为并行连写连续性锚点：${prevScriptRel}`);
  }
  const expected = parseEpisodeNumber(expectedEpisode);
  const actual = parseEpisodeNumber(parsed.title);
  const named = parseEpisodeNumber(path.basename(prevAbs));
  if (actual === null || (named !== null && named !== actual)) throw Error('上集剧本集号不明或文件名与标题冲突，不能作为连续性锚点。');
  if (expected !== null && expected !== actual) {
    throw Error(`上集剧本集号不符：预期第 ${expected} 集，实际第 ${actual} 集。请核对上集锁稿。`);
  }
  const rel = path.relative(ctxDir, prevAbs).replace(/\\/g, '/');
  return {
    rel,
    abs: prevAbs,
    title: parsed.title || path.basename(prevAbs, '.md'),
    sha256: parsed.baseSha256,
    markdown: endLines.join('\n').trim(),
  };
}

export function recommendScreenwriterCard(combinedText, { minCh = null, currentEp = null } = {}) {
  const text = String(combinedText || '');
  if (minCh === 1 || currentEp === 1 || /开局|第\s*1\s*章|开篇变局|降临倒计时/u.test(text)) {
    return { id: '51', name: '开篇 0–5 秒物理变局钩子五式', cue: '首章/开局变局' };
  }
  const rules = [
    ['32', '克制写饥饿与亲情（藏饿让粮）', /(?:饥饿|挨饿|断粮|分食|让粮|让食)|(?:亲人|家人|妹妹|弟弟|父母|父亲|母亲)[^。！？\n]{0,16}(?:半碗|一碗|碗|粮|食|饿|推给|留给|让给)/u, '饥饿/让粮'],
    ['03', '桌下炸弹（戏剧反讽与多方信息差）', /直播|演播|指挥|暗算|潜伏|对峙|隐瞒|不知情|隔墙/u, '多方信息差'],
    ['43', '三拍攻防拆招（先吃亏→找破绽→借力逆转）', /巨兽|凶兽|怪兽|猎杀|反杀|扑杀|獠牙|搏杀|拼刀|格挡|拆招/u, '搏杀/拆招'],
    ['02', '集尾高信息差反转与新危机悬念', /陷阱|悬念|反转|尾钩|脚步逼近|黑影逼近|新危机/u, '反转/新危机'],
    ['51', '开篇 0–5 秒物理变局钩子五式', /降临|危机|逼近|倒计时/u, '物理变局'],
  ];
  const hit = rules.find(([, , re]) => re.test(text));
  return hit ? { id: hit[0], name: hit[1], cue: hit[3] } : null;
}

export function 生成备稿包(ctx, r) {
  const chapters = 解析目标章列表(r.章);
  const minCh = chapters[0];
  const maxCh = chapters[chapters.length - 1];
  const outAbs = r.输出 ? 安全输出路径(ctx.dir, r.输出) : null;
  const outDirAbs = outAbs ? path.dirname(outAbs) : ctx.dir;

  const splitRootRel = '制作资料/原著分章';
  const bodyDirAbs = 本地路径(ctx.dir, splitRootRel + '/正文');
  if (!fs.existsSync(bodyDirAbs)) throw Error('未找到可读分章目录，请先执行：接入 导出分章');

  const verify=分章复核器(ctx);
  const chEntries = chapters.map(chNo => {
    const rel = `${splitRootRel}/正文/Ch${String(chNo).padStart(3, '0')}.md`;
    const abs = 本地路径(ctx.dir, rel);
    if (!fs.existsSync(abs)) throw Error(`找不到第 ${chNo} 章文件（${rel}），请确认章号或重新导出分章。`);
    const parsed = 解析分章正文文件(abs);
    return { chNo, rel, ...parsed, verified:verify(chNo,parsed.meta,parsed.body) };
  });

  const requested=sourceRange(r.行号);
  if(r.行号!=null && !requested)throw Error('取材范围待核，请按全书行号填写 --行号 L起-L止');
  const firstChapter = { chNo: minCh, meta: { ...chEntries[0].meta } };
  restrictSource(chEntries,requested);
  const plotFiles = 解析主源设定文件列表(ctx, 本地路径(ctx.dir,'制作资料/剧情与设定'), 'PLOT', /^PLOT-.*\.md$/iu);
  const plotTexts = plotFiles.map(pf => pf.content ?? fs.readFileSync(pf.abs, 'utf8'));
  const target = parseEpisodeNumber(r.集);
  if (r.集 != null && !(Number.isSafeInteger(target) && target > 0)) throw Error('目标集无效，请用 --集 EP03 这样的集号。');
  const prev = parseEpisodeNumber(r.上集);
  if (target && r.上集 != null && prev !== target - 1) throw Error('上集集号不符，请核对 --集 和 --上集。');
  const { episode, tail } = 备稿集号(ctx, firstChapter, plotTexts, target ? target - 1 : prev, requested, chEntries.at(-1).meta.end_line);
  if (target && episode && episode !== target) throw Error('目标集与取材范围或分集规划不符，请核对 --集 和 --行号。');
  const currentEp = target ?? episode;
  if (tail) restrictSource(chEntries, tail);
  if (!tail && !requested && currentEp) {
    const matches=分集剧本登记(ctx).filter(x=>x.集号===currentEp && x.版本号);
    if (matches.length > 1) throw Error('本集有多份采用稿，不能自动确定取材范围，请核对后显式指定 --行号。');
    if(matches.length===1) {
      const header = 备稿题头(ctx, matches[0]);
      const bound=headerRange(header);
      if(bound)restrictSource(chEntries,[Math.max(chEntries[0].meta.start_line,bound[0]),Math.min(chEntries.at(-1).meta.end_line,bound[1])]);
      else if (/原著(?:章段)?(?:起止)?行号/u.test(header))throw Error('采用稿原著范围待核，请显式指定 --行号');
    }
  }
  const combinedText = chEntries.map(c => c.body).join('\n');
  const indexDirAbs = 本地路径(ctx.dir, splitRootRel + '/索引卡');
  const indexCards = 提取索引卡(indexDirAbs, chapters,new Set(chEntries.filter(c=>c.partial).map(c=>c.chNo)));

  const settingDirAbs = 本地路径(ctx.dir, '制作资料/剧情与设定');
  const worldFiles = 解析主源设定文件列表(ctx, settingDirAbs, 'WORLD', /^WORLD-.*\.md$/iu);
  const worldSections = [];
  const blockedWorldChapters = [];
  for (const wf of worldFiles) {
    const raw = wf.content ?? fs.readFileSync(wf.abs, 'utf8');
    const { text, blocked } = 提取世界观阶段(raw, maxCh, { forScreenwriter: true, minCh });
    worldSections.push(`### 来源：${wf.name}\n\n${重写嵌入相对链接(text, path.dirname(wf.abs), outDirAbs)}`);
    blockedWorldChapters.push(...blocked);
  }

  const roleDirAbs = path.join(settingDirAbs, '角色');
  const adoptedRoleFiles = 解析主源设定文件列表(ctx, roleDirAbs, 'CHAR', /\.md$/iu);
  const { selected: roleCards, allNames: availableRoles } = 筛选出场角色卡(adoptedRoleFiles, combinedText, r.角色, maxCh);

  const warnings = [];
  for (let idx = 0; idx < plotFiles.length; idx++) {
    const pf = plotFiles[idx];
    const plotDir = path.dirname(pf.abs);
    for (const w of 提取高潮预警(plotTexts[idx], chapters)) {
      warnings.push({
        ...w,
        已有资产: 重写嵌入相对链接(w.已有资产, plotDir, outDirAbs),
        待定调问题: 重写嵌入相对链接(w.待定调问题, plotDir, outDirAbs),
      });
    }
  }

  const { script: prevScriptFallback, ledger: prevStateResolved, proof } = 核对上集承接(ctx, r, currentEp, minCh);
  const inferredPrevEpHint = proof.上集;
  const stateSnippets = [];
  if (prevScriptFallback) {
    stateSnippets.push(
      `### 来源：${prevScriptFallback.rel}（并行连写只读直取上集锁定剧本末态，未改写 STATE-001）\n\n> 上集标题：${prevScriptFallback.title} ｜ SHA-256：\`${prevScriptFallback.sha256.slice(0, 12)}\`\n\n${重写嵌入相对链接(prevScriptFallback.markdown, path.dirname(prevScriptFallback.abs), outDirAbs)}`,
    );
  } else {
    if (prevStateResolved.hasLedger) {
      if (prevStateResolved.isFirstEpisode) {
        stateSnippets.push(`### 来源：${prevStateResolved.entry.name}\n\n> 本备稿从第 1 章开篇起步，无上集状态。`);
      } else if (prevStateResolved.matchedRow) {
        const formatted = 格式化已校验上集状态表(prevStateResolved.entry.parsed, prevStateResolved.matchedRow, { forScreenwriter: true });
        stateSnippets.push(
          `### 来源：${prevStateResolved.entry.name}\n\n${重写嵌入相对链接(formatted, prevStateResolved.entry.sourceDirAbs, outDirAbs)}`,
        );
      }
    }
  }

  const propFiles = 解析主源设定文件列表(ctx, settingDirAbs, 'PROP', /^PROP.*\.md$/iu);
  const propSnippets = propFiles.map(pf => (
    `### 来源：${pf.name}\n\n${重写嵌入相对链接(提取道具台账(pf.content ?? fs.readFileSync(pf.abs, 'utf8'), maxCh, { forScreenwriter: true, minCh, combinedText }), path.dirname(pf.abs), outDirAbs)}`
  ));

  const locFiles = 解析主源设定文件列表(ctx, settingDirAbs, 'LOC', /^LOC_.*\.md$/iu);
  const locSnippets = locFiles.map(lf => (
    `### 来源：${lf.name}\n\n${重写嵌入相对链接(提取按章过滤台账(lf.content ?? fs.readFileSync(lf.abs, 'utf8'), maxCh, '场景/营地阶段', { forScreenwriter: true, minCh, combinedText }), path.dirname(lf.abs), outDirAbs)}`
  ));

  const parts = [
    `# ${ctx.id} 编剧精准备稿包｜第 ${chapters.join('、')} 章`,
    '',
    `- **目标章节**：第 ${chapters.join('、')} 章（共 ${chapters.length} 章）`,
    `- **衔接上集**：${prevScriptFallback ? `${r.上集 || prevScriptFallback.title}（只读直取 \`${prevScriptFallback.rel}\` 集末状态）` : (inferredPrevEpHint || '首集，无上集')}`,
    '- **承接与兑现**　先核上集留下的动作、持物与知情范围，在本集改变处标出原因和可见结果，未兑现的接点沿用集末结余。并行锁稿只作暂接，待成片后复核。',
    ...proof.待核.map(s => '- **待核**　' + s),
    '- **上集成片**　'+proof.成片依据,
    ...proof.签发.map(x => '- '+[x.版本,x.路径,x.终审,x.终审范围,x.末镜?'末镜 '+x.末镜:x.末个保护画面?'末个保护画面 '+x.末个保护画面+'，片尾待核':''].filter(Boolean).join(' · ')+'，另核收尾实帧和声音。'),
    `- **命中角色卡（${roleCards.length}）**：${roleCards.length ? roleCards.map(c => c.aliases[0]).join('、') : '未自动命中'}`,
    `- **防剧透屏蔽（>${maxCh}章规则）**：${blockedWorldChapters.length ? blockedWorldChapters.join('、') : '无'}`,
    '',
  ];

  if (warnings.length) {
    const labeledWarnings = warnings.map(w => ({ ...w, 定调状态: 判定高潮定调状态(w.待定调问题) }));
    const 全部锁定 = labeledWarnings.every(w => w.定调状态 === '已锁定');
    const 定调标签 = {
      已锁定: '已锁定拍板裁定（直接按此执行，勿重复请示）',
      部分已裁定: '部分已裁定／其余待定调（已裁定项直接执行，未裁定项须提请用户定调）',
      待定调: '须主动提请用户定调',
    };
    parts.push(全部锁定
      ? '## 【必看基准】已锁定拍板关键高潮/大场面'
      : '## 【必看预警】命中「先问后写」关键高潮/大场面', '');
    for (const w of labeledWarnings) {
      const cleanId = w.编号.replaceAll('**', '').trim();
      const cleanEp = String(w.集数锚点 || '').replaceAll('**', '').trim();
      const cleanTitle = w.章节与高潮.replaceAll('**', '').trim();
      parts.push(`> **[${cleanId}${cleanEp ? ` · ${cleanEp}` : ''}] ${cleanTitle}**`);
      if (w.已有资产) parts.push(`> - 已有资产基础：${w.已有资产}`);
      if (w.待定调问题) parts.push(`> - ${定调标签[w.定调状态]}：${w.待定调问题}`);
      parts.push('');
    }
  }

  parts.push(prevScriptFallback ? '## 一、上集剧本暂接（成片后复核）' : '## 一、上集末态结余（STATE）', '');
  parts.push(stateSnippets.length ? stateSnippets.join('\n\n') : '> 暂缺 `STATE-*.md` 文件。', '');

  parts.push('## 二、已生效世界观规则（≤ 第 ' + maxCh + ' 章）', '');
  parts.push(worldSections.length ? worldSections.join('\n\n') : '> 暂缺 `WORLD-*.md` 文件。', '');

  parts.push('## 三、本场出场角色静态卡', '');
  if (roleCards.length) {
    const fullCards = roleCards.filter(rc => !rc.compact || !/^\|/mu.test(rc.content));
    const cameoCards = roleCards.filter(rc => rc.compact && /^\|/mu.test(rc.content));
    for (const rc of fullCards) {
      const body = 清洗角色卡正文(rc.content, maxCh, { forScreenwriter: true, compact: false });
      if (r.角色 !== undefined && !body.trim()) throw Error('显式角色缺少当前章可用的角色卡正文');
      parts.push(重写嵌入相对链接(body, rc.abs ? path.dirname(rc.abs) : roleDirAbs, outDirAbs), '');
    }
    if (cameoCards.length) {
      parts.push('### 本章次要登场/提及角色速查（完整保留声口、禁句与互称底线）', '');
      const safeTrimBalanced = (text, maxLen = 220) => {
        const clean = String(text || '').replace(/\s+/gu, ' ').trim();
        if (clean.length <= maxLen) return clean;
        let cut = clean.slice(0, maxLen);
        const openParen = (cut.match(/[（(]/gu) || []).length;
        const closeParen = (cut.match(/[）)]/gu) || []).length;
        if (openParen > closeParen) {
          const lastOpen = Math.max(cut.lastIndexOf('（'), cut.lastIndexOf('('));
          if (lastOpen > maxLen * 0.4) cut = cut.slice(0, lastOpen).replace(/[，、；：,\s]+$/u, '');
        }
        return `${cut}…`;
      };
      for (const rc of cameoCards) {
        const cleaned = 重写嵌入相对链接(清洗角色卡正文(rc.content, maxCh, { forScreenwriter: true, compact: true }), rc.abs ? path.dirname(rc.abs) : roleDirAbs, outDirAbs);
        const lines = cleaned.split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
        const title = (lines.find(l => l.startsWith('#')) || rc.aliases[0] || rc.file).replace(/^#+\s*/u, '').split(/[｜|]/u)[0].trim();
        const note = lines.find(l => l.startsWith('>'));
        const bullets = lines
          .filter(l => l.startsWith('- '))
          .map((l) => {
            const normalized = l.replace(/^-\s*\*\*([^*]+)\*\*：/u, '$1：');
            // 说话习惯/绝不说的话/互称与关系/底线完整保留，不按第一个句号截飞红线
            if (/说话|口吻|声口|绝不说|互称|关系|底线/u.test(normalized)) {
              return safeTrimBalanced(normalized, 260);
            }
            return safeTrimBalanced(normalized, 120);
          });
        parts.push(`- **${title}**${note ? `（${note.replace(/^>\s*/u, '')}）` : ''}：${bullets.join(' ｜ ')}`);
      }
      parts.push('');
    }
  } else {
    parts.push(`> 目标章正文未自动匹配到角色名，可通过 \`--角色\` 指定。可用静态卡：${availableRoles.join('、') || '暂无'}。`, '');
  }

  parts.push('## 四、已出场道具与关键生物台账（≤ 第 ' + maxCh + ' 章）', '');
  parts.push(propSnippets.length ? propSnippets.join('\n\n') : '> 暂缺 `PROP*.md` 文件。', '');

  const hasLoc = locSnippets.length > 0;
  if (hasLoc) {
    parts.push('## 五、已出场场景与营地阶段台账（≤ 第 ' + maxCh + ' 章）', '');
    parts.push(locSnippets.join('\n\n'), '');
  }

  parts.push(`## ${hasLoc ? '六' : '五'}、已取材章索引卡（部分取材章略去整章摘要）`, '');
  if (indexCards.length) {
    for (const ic of indexCards) {
      parts.push(`### ${ic.file}（Ch${ic.range[0]}–Ch${ic.range[1]}）`, '', 重写嵌入相对链接(ic.content, indexDirAbs, outDirAbs), '');
    }
  } else {
    parts.push('> 暂缺对应卷索引卡，建议按 `工作室/模板/逐章索引卡.md` 补齐。', '');
  }

  parts.push(`## ${hasLoc ? '七' : '六'}、目标章节无损原文（含原著精确行号）`, '');
  for (const ch of chEntries) {
    if (!ch.verified)parts.push('> 本地分章未登记原文，只供草拟，待核来源。','');
    parts.push(`### 第 ${ch.chNo} 章｜${ch.meta.title ?? ''}（原著行号 L${ch.meta.start_line}–L${ch.meta.end_line}｜来源：\`${ch.rel}\`）`, '');
    const startLine = Number(ch.meta.start_line ?? 1);
    const numbered = ch.body.trimEnd().split(/\r?\n/u).map((line, idx) =>
      line.trim() ? `[L${startLine + idx}] ${line}` : ''
    ).join('\n');
    parts.push(numbered, '');
  }

  // 读取单剧专属制作补充（如有：完整保留私有词表/涉外脱敏对照段，并过滤工程参数词）及跨集伏笔账本 FORESHADOW*.md（如有：按 maxCh 防剧透截断）
  const extraGuideAbs = path.join(ctx.dir, '制作资料', `${ctx.id}专属制作补充.md`);
  if (fs.existsSync(extraGuideAbs)) {
    const rawSuppLines = fs.readFileSync(extraGuideAbs, 'utf8').split(/\r?\n/u);
    const engTermRe = /\b(?:OpenFilm|Toonflow|OiiOii|Magi-2|Seedance|live_hud|loc_badge|sys_bar|parallax_25d|tvai_up|prob-4|UI\d+|timeline\.json|film\.html)\b/iu;
    const lexiconLines = [];
    const dramaRuleLines = [];
    let inLexiconSection = false;
    for (const l of rawSuppLines) {
      const t = l.trim();
      const hm = t.match(/^(#{2,4})\s+(.+)$/u);
      if (hm) {
        inLexiconSection = /私有词|脱敏|译名|禁词|词表|口吻|称谓/u.test(hm[2]);
        if (inLexiconSection) lexiconLines.push(l);
        continue;
      }
      if (!t) continue;
      if (inLexiconSection) {
        if (!engTermRe.test(t) || t.startsWith('|')) lexiconLines.push(l);
      } else if (!t.startsWith('#') && !engTermRe.test(t) && /编剧|剧本|节奏|口吻|弹幕|禁|红线|主线|钩子/u.test(t) && dramaRuleLines.length < 10) {
        dramaRuleLines.push(l);
      }
    }
    const combinedGuideLines = [...dramaRuleLines, ...(lexiconLines.length ? ['', ...lexiconLines] : [])];
    if (combinedGuideLines.length > 0) {
      const rewrittenGuide = 重写嵌入相对链接(combinedGuideLines.join('\n'), path.dirname(extraGuideAbs), outDirAbs);
      parts.push(`## 附：单剧专属制作补充（编剧核心与脱敏词表摘录）`, '', rewrittenGuide, '');
    }
  }
  const foreshadowPattern = /^FORESHADOW.*\.md$/iu;
  let foreshadowEntries;
  try {
    foreshadowEntries = 解析主源设定文件列表(ctx, settingDirAbs, 'PLOT', foreshadowPattern);
  } catch (err) {
    if (!(err instanceof 未登记设定错误)) throw err;
    parts.push('> 伏笔表未登记为采用资产，仅作查找线索，须对照原著或采用记录。','');
    foreshadowEntries = 匹配文件前缀(settingDirAbs, foreshadowPattern).sort((a, b) => naturalCompare(a.name, b.name));
  }
  if (foreshadowEntries.length > 0) {
    parts.push('## 附：跨集伏笔与认知差账本（到期必兑，远期未解锁章已防剧透屏蔽）', '');
    for (const fe of foreshadowEntries) {
      const raw = (fe.content ?? fs.readFileSync(fe.abs, 'utf8')).trim();
      const filteredForeshadow = Number.isFinite(maxCh)
        ? 提取按章过滤台账(raw, maxCh, '伏笔与认知差', { forScreenwriter: true })
        : raw;
      if (filteredForeshadow) {
        parts.push(重写嵌入相对链接(filteredForeshadow, path.dirname(fe.abs), outDirAbs), '');
      }
    }
  }

  // 自动编剧知识卡推荐（与 00_index.md 精确对齐，全题材中性词，按本章文本信号自动荐卡）
  const primaryCard = recommendScreenwriterCard(combinedText, { minCh, currentEp });
  if (primaryCard) {
    parts.push(`- **按需推荐编剧卡**：\`--挑卡 ${primaryCard.id}\`（${primaryCard.name}｜候选线索，场面已清楚就跳过）`, '');
  }

  const pickedKb = 提取按需知识卡(ctx.dir, r.挑卡, outDirAbs);
  if (pickedKb.sections.length) {
    parts.push('## 附：按需挑卡切片', '');
    parts.push(...pickedKb.sections.flatMap(s => [s, '']));
  }

  const markdown = parts.join('\n');
  if (outAbs) {
    写入派生文稿(outAbs, markdown);
  }

  return {
    项目编号: ctx.id,
    目标章节: chapters,
    取材范围:chEntries.map(c=>({章:c.chNo,起:c.meta.start_line,止:c.meta.end_line,已验源:c.verified})),
    承接核对: proof,
    最大章号: maxCh,
    命中角色: roleCards.map(c => c.aliases[0] ?? c.file),
    ...(r.挑卡 ? { 命中知识卡: pickedKb.picked, 未命中知识卡: pickedKb.missing } : {}),
    已屏蔽后期规则章: blockedWorldChapters,
    命中高潮预警: warnings.map(w => {
      const cleanId = w.编号.replaceAll('**', '').trim();
      const cleanEp = String(w.集数锚点 || '').replaceAll('**', '').trim();
      const cleanTitle = w.章节与高潮.replaceAll('**', '').trim();
      return cleanEp ? `[${cleanId} · ${cleanEp}] ${cleanTitle}` : `${cleanId} ${cleanTitle}`;
    }),
    输出文件: r.输出 ?? null,
    字符数: markdown.length,
    ...(r.输出 ? {} : { 备稿正文: markdown }),
  };
}

function bumpNextUnusedPatchVersion(ctx, assetId, currentVer) {
  const existing = new Set(
    ctx.db.prepare('SELECT 版本号 FROM 版本 WHERE 资产编号=?').all(assetId).map((v) => String(v.版本号)),
  );
  const m = String(currentVer || '1.0.0').match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!m) {
    let n = 1;
    while (existing.has(`${currentVer}.${n}`)) n += 1;
    return `${currentVer}.${n}`;
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  let patch = Number(m[3]) + 1;
  const suffix = m[4] || '';
  while (existing.has(`${major}.${minor}.${patch}${suffix}`)) patch += 1;
  return `${major}.${minor}.${patch}${suffix}`;
}

const AUTO_SYNC_SETTING_TYPES = new Set(['WORLD', 'PLOT', 'STATE', 'PROP', 'LOC', 'CHAR']);

export function 同步设定入库(ctx, r = {}) {
  const entries = r?.条目;
  if (!Array.isArray(entries) || !entries.length) {
    throw Error(
      '接入 同步设定 必须显式提供非空 条目 数组（指定设定文件、类型、版本号与采用依据；已移除无参扫盘自动采用与空采用表假一致）！',
    );
  }
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('条目 ' + index + ' 必须为对象');
    for (const key of ['采用', '允许回退']) {
      if (Object.hasOwn(entry, key) && typeof entry[key] !== 'boolean') throw Error('条目 ' + index + ' 的 ' + key + ' 必须为布尔值');
    }
  }
  const existingAdoptedRows = ctx.db.prepare(`
    SELECT c.资产编号, c.版本号
    FROM 采用 c
    JOIN 资产 a ON a.编号 = c.资产编号
    WHERE a.类型 IN ('WORLD', 'PLOT', 'STATE', 'PROP', 'LOC', 'CHAR')
  `).all();
  const adoptedSrcForShadow = new Map();
  for (const row of existingAdoptedRows) {
    const snap = 精确版本(ctx, row.资产编号, row.版本号);
    const sf = snap.body?.data?.source_file;
    if (sf) adoptedSrcForShadow.set(row.资产编号, sf);
  }
  for (const entry of entries) {
    if (!entry?.文件) continue;
    const targetId = entry.资产编号
      || (entry.类型 && entry.标题
        ? ctx.db.prepare('SELECT 编号 FROM 资产 WHERE 类型=? AND 标题=?').get(entry.类型, entry.标题)?.编号
        : null);
    if (targetId) {
      adoptedSrcForShadow.set(targetId, String(entry.文件).replaceAll('\\', '/'));
    }
  }
  if (adoptedSrcForShadow.size > 0) {
    const shadowErrs = detectShadowSettingFiles(ctx.dir, adoptedSrcForShadow, { strictAllGroups: false });
    if (shadowErrs.length > 0) throw Error(shadowErrs.join('；'));
  }
  const results = [];
  for (const entry of entries) {
    const fileRel = String(entry.文件 ?? '').replaceAll('\\', '/');
    const bytes = fs.readFileSync(本地路径(ctx.dir, fileRel));
    const sha256 = SHA(bytes);
    const content = bytes.toString('utf8');
    const isStateSetting = entry.类型 === 'STATE' || /^STATE-/iu.test(path.posix.basename(fileRel)) || (entry.资产编号 && /-STATE-\d+$/iu.test(entry.资产编号));
    if (isStateSetting) {
      const stateCheck = validateStateLedgerSchema(content);
      if (!stateCheck.ok) {
        throw Error(`STATE 状态库入库拦截 (${fileRel})：${stateCheck.errors.join('；')}`);
      }
    }

    let assetId = entry.资产编号 ?? null;
    let newlyRegistered = false;
    if (assetId) {
      const exists = ctx.db.prepare('SELECT 编号 FROM 资产 WHERE 编号=?').get(assetId);
      if (!exists) throw Error('指定的资产编号不存在：' + assetId);
    } else {
      const existing = ctx.db.prepare('SELECT 编号 FROM 资产 WHERE 类型=? AND 标题=?').get(entry.类型, entry.标题);
      if (existing) {
        assetId = existing.编号;
      } else {
        assetId = 登记(ctx, { 类型: entry.类型, 标题: entry.标题 }).资产编号;
        newlyRegistered = true;
      }
    }

    const ver = entry.版本号;
    const verRow = ctx.db.prepare('SELECT 清单 FROM 版本 WHERE 资产编号=? AND 版本号=?').get(assetId, ver);
    let saveState = '新保存版本';
    if (verRow) {
      const snap = 精确版本(ctx, assetId, ver);
      if (snap.body?.data?.sha256 === sha256 && snap.body?.data?.source_file === fileRel) {
        saveState = '幂等跳过';
      } else {
        throw Error(`版本 ${assetId}@${ver} 已存在且文件内容已变更，请升级版本号后保存。`);
      }
    } else {
      const assetRow = ctx.db.prepare('SELECT 类型, 标题 FROM 资产 WHERE 编号=?').get(assetId);
      const prevBody = entry._prevBody && typeof entry._prevBody === 'object' ? entry._prevBody : null;
      const prevData = prevBody?.data && typeof prevBody.data === 'object' && !Array.isArray(prevBody.data)
        ? prevBody.data
        : {};
      const body = {
        ...(prevBody || {}),
        schema_version: prevBody?.schema_version ?? 1,
        project_id: ctx.id,
        asset_id: assetId,
        version: ver,
        type: assetRow.类型,
        title: entry.标题 ?? prevBody?.title ?? assetRow.标题,
        source_kind: prevBody?.source_kind ?? '制作设定',
        refs: entry.refs ?? entry.依赖 ?? entry.引用 ?? prevBody?.refs ?? [],
        data: { ...prevData, format: 'markdown', source_file: fileRel, sha256, content },
      };
      保存(ctx, { 资产编号: assetId, 版本号: ver, 资产正文对象: body });
    }

    let adoptedState = '未变更采用';
    if (entry.采用 === true) {
      const adopted = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(assetId);
      const hasBase = Object.hasOwn(entry, '基于版本') || Object.hasOwn(entry, '原版本') || Object.hasOwn(entry, 'expectedVersion');
      if (adopted?.版本号 === ver && !hasBase) {
        adoptedState = '已采用(幂等)';
      } else {
        采用版本(ctx, {
          资产编号: assetId,
          版本号: ver,
          ...(hasBase ? { 基于版本: entry.基于版本 ?? entry.原版本 ?? entry.expectedVersion } : {}),
          允许回退: entry.允许回退 === true,
          依据: entry.依据 ?? '设定同步入库采用',
        });
        adoptedState = adopted?.版本号 === ver ? '已采用(幂等)' : '已采用';
      }
    }
    results.push({ 资产编号: assetId, 版本号: ver, 新登记: newlyRegistered, 保存状态: saveState, 采用状态: adoptedState });
  }

  // 当显式传入 条目 推进了某项采用设定时，自动级联推进引用了该设定旧版的下游采用制作设定，同时单列已冻结分集 EP/SHOT 影响清单（绝不静默篡改已采用冻结分集）
  const cascadeImpact = {
    自动级联设定: [],
    受影响冻结分集或镜头: [],
  };
  const adoptedUpdates = new Map(
    results.filter(x => x.采用状态 === '已采用').map(x => [x.资产编号, x.版本号]),
  );
  if (r?.条目 !== undefined && adoptedUpdates.size > 0) {
    const allAdopted = ctx.db.prepare('SELECT a.编号 AS 资产编号, a.类型 AS 类型, c.版本号 AS 版本号 FROM 采用 c JOIN 资产 a ON a.编号 = c.资产编号 ORDER BY a.编号').all();
    const downstream = new Map();
    for (const row of allAdopted) {
      if (adoptedUpdates.has(row.资产编号)) continue;
      const snap = 精确版本(ctx, row.资产编号, row.版本号);
      const refs = Array.isArray(snap.body?.refs) ? snap.body.refs : [];
      const hitUpstream = refs.filter(ref => adoptedUpdates.has(ref?.asset_id) && adoptedUpdates.get(ref.asset_id) !== ref?.version);
      if (hitUpstream.length > 0 && (row.类型 === 'EP' || row.类型 === 'SHOT')) {
        cascadeImpact.受影响冻结分集或镜头.push({
          资产编号: row.资产编号,
          类型: row.类型,
          冻结采用版本: row.版本号,
          保持原绑定上游: hitUpstream.map(ref => `${ref.asset_id}@${ref.version} (新采用 ${adoptedUpdates.get(ref.asset_id)})`),
          保护策略: '已冻结分集/镜头不自动改写历史快照；如需在新集生效请在下一版 EP 显式引用新版设定',
        });
      }
      const sf = snap.body?.data?.source_file;
      if (!sf || snap.body?.data?.format !== 'markdown') continue;
      if (snap.body?.source_kind && snap.body.source_kind !== '制作设定') continue;
      const abs = 本地路径(ctx.dir, sf);
      if (!fs.existsSync(abs)) continue;
      downstream.set(row.资产编号, { row, snap, sf });
    }
    const needCascade = new Set();
    let more = true;
    while (more) {
      more = false;
      for (const [aid, item] of downstream.entries()) {
        if (needCascade.has(aid)) continue;
        const refs = Array.isArray(item.snap.body?.refs) ? item.snap.body.refs : [];
        if (refs.some(ref => (adoptedUpdates.has(ref?.asset_id) && adoptedUpdates.get(ref.asset_id) !== ref?.version) || needCascade.has(ref?.asset_id))) {
          needCascade.add(aid);
          more = true;
        }
      }
    }
    if (needCascade.size > 0) {
      const nextVerById = new Map(adoptedUpdates);
      for (const aid of needCascade) {
        nextVerById.set(aid, bumpNextUnusedPatchVersion(ctx, aid, downstream.get(aid).row.版本号));
      }
      const ordered = [];
      const visiting = new Set();
      const visited = new Set();
      const visit = aid => {
        if (visited.has(aid)) return;
        if (visiting.has(aid)) throw Error(`设定引用存在循环依赖：${aid}`);
        visiting.add(aid);
        for (const ref of downstream.get(aid)?.snap.body?.refs || []) {
          if (needCascade.has(ref?.asset_id)) visit(ref.asset_id);
        }
        visiting.delete(aid);
        visited.add(aid);
        ordered.push(aid);
      };
      for (const aid of needCascade) visit(aid);
      for (const aid of ordered) {
        const item = downstream.get(aid);
        const bytes = fs.readFileSync(本地路径(ctx.dir, item.sf));
        const newVer = nextVerById.get(aid);
        const nextRefs = (item.snap.body?.refs || []).map(ref => (
          nextVerById.has(ref?.asset_id) ? { ...ref, version: nextVerById.get(ref.asset_id) } : ref
        ));
        const body = {
          ...item.snap.body,
          version: newVer,
          refs: nextRefs,
          data: { ...(item.snap.body?.data || {}), format: 'markdown', source_file: item.sf, sha256: SHA(bytes), content: bytes.toString('utf8') },
        };
        保存(ctx, { 资产编号: aid, 版本号: newVer, 资产正文对象: body });
        采用版本(ctx, { 资产编号: aid, 版本号: newVer, 基于版本: item.row.版本号, 依据: '上游采用设定变更自动级联同步' });
        cascadeImpact.自动级联设定.push({ 资产编号: aid, 原版本: item.row.版本号, 新版本: newVer, 文件: item.sf });
        results.push({ 资产编号: aid, 版本号: newVer, 新登记: false, 保存状态: '新保存版本(级联)', 采用状态: '已采用' });
      }
    }
  }

  return { 处理条数: results.length, 明细: results, 级联影响清单: cascadeImpact };
}

function 提取集数到起始章映射(plotTexts = []) {
  const epMap = new Map();
  const inlinePairRe = /(?:新\s*)?(?:EP\s*0*(\d+)|第\s*0*(\d+)\s*集)[`'"]*\s*[=：:]\s*[`'"]*(?:Ch\s*0*(\d+)|第\s*0*(\d+))/giu;
  for (const txt of plotTexts) {
    for (const line of String(txt || '').split(/\r?\n/u)) {
      const t = line.trim();
      if (!t.startsWith('|')) continue;
      for (const pm of t.matchAll(inlinePairRe)) {
        const pEp = Number(pm[1] ?? pm[2]);
        const pCh = Number(pm[3] ?? pm[4]);
        if (Number.isFinite(pEp) && Number.isFinite(pCh)) {
          const prev = epMap.get(pEp);
          if (prev === undefined || pCh < prev) epMap.set(pEp, pCh);
        }
      }
      const cells = rawTableCells(t).map(s => s.replace(/\*\*/gu, '').trim());
      if (cells.length < 3) continue;
      let epNum = null;
      let startCh = null;
      for (const c of cells) {
        if (epNum === null) {
          const em = c.match(/(?:新\s*)?第\s*0*(\d+)\s*集|\bEP\s*0*(\d+)\b/iu);
          if (em && !/[—\-–~至]/u.test(c.slice(em.index, em.index + em[0].length + 4))) {
            epNum = Number(em[1] ?? em[2]);
          }
        }
        if (startCh === null) {
          const cm = c.match(/Ch\s*0*(\d+)|第\s*0*(\d+)\s*(?:[—\-–~至]\s*0*\d+\s*)?章/iu);
          if (cm) startCh = Number(cm[1] ?? cm[2]);
        }
      }
      if (epNum !== null && startCh !== null) {
        const prev = epMap.get(epNum);
        if (prev === undefined || startCh < prev) epMap.set(epNum, startCh);
      }
    }
  }
  return epMap;
}

/**
 * 仅用于只读设定快照 --最大章 截断：按行过滤 STATE-*.md 中大于 maxCh 的后续记录与单元格剧透。
 */
function 过滤状态表至最大章(stateText, maxCh, { epStartChMap = null } = {}) {
  const lines = stateText.split(/\r?\n/u);
  const out = [];
  let foreshadow = null;
  let inTable = false;
  let headerSeen = false;
  let sepSeen = false;
  let chColIdx = -1;
  let maskedRows = 0;
  let lastEpNum = null;
  let lastRowCh = 0;

  const flushMaskedNote = () => {
    if (maskedRows > 0) {
      out.push('');
      out.push(`> [已自动屏蔽 > 第 ${maxCh} 章后续状态记录：共 ${maskedRows} 条]`);
      maskedRows = 0;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('|')) {
      const cells = rawTableCells(trimmed);
      if (!inTable) {
        inTable = true;
        headerSeen = true;
        sepSeen = false;
        lastEpNum = null;
        lastRowCh = 0;
        foreshadow = 解析伏笔列(cells);
        chColIdx = foreshadow?.planted ?? cells.findIndex(c => /原著覆盖|原著章节|章节|原著出现|首次出现|出现章|起始章|\bCh\b/iu.test(c));
        if (chColIdx === -1) {
          chColIdx = cells.findIndex(c => /节点|时点/iu.test(c));
        }
        out.push(line);
        continue;
      }
      if (headerSeen && !sepSeen && cells.every(c => /^:?-{2,}:?$/u.test(c))) {
        sepSeen = true;
        out.push(line);
        continue;
      }
      const firstPrimary = String(cells[0] ?? '').replace(/\*\*/gu, '').split(/[*(（]/u)[0].trim();
      const rowEpNum = foreshadow ? null : parseEpisodeNumber(firstPrimary);

      const probeCells = foreshadow
        ? [cells[foreshadow.planted] ?? '']
        : chColIdx >= 0 ? [cells[chColIdx] ?? '', cells[0] ?? ''] : [cells[0] ?? '', cells[1] ?? ''];
      let rowStartCh = null;
      for (const pc of probeCells) {
        const ranges = extractChapterRanges(String(pc).replace(/\*\*/gu, ''), { stripNegated: true });
        if (ranges.length) {
          rowStartCh = ranges[0][0];
          break;
        }
      }
      if (rowStartCh === null && rowEpNum !== null) {
        if (epStartChMap && epStartChMap.has(rowEpNum)) {
          rowStartCh = epStartChMap.get(rowEpNum);
        } else if (lastEpNum !== null && rowEpNum > lastEpNum) {
          rowStartCh = Math.max(rowEpNum, lastRowCh + (rowEpNum - lastEpNum));
        } else {
          rowStartCh = rowEpNum;
        }
      }
      if (rowEpNum !== null) lastEpNum = rowEpNum;
      if (rowStartCh !== null) lastRowCh = Math.max(lastRowCh, rowStartCh);

      if (rowStartCh !== null && rowStartCh > maxCh) {
        maskedRows += 1;
        continue;
      }
        const nextCells = 过滤台账行(cells, maxCh, foreshadow);
      out.push(`| ${nextCells.join(' | ')} |`);
      continue;
    }

    if (inTable) {
      inTable = false;
      headerSeen = false;
      sepSeen = false;
      chColIdx = -1;
      lastEpNum = null;
      lastRowCh = 0;
      flushMaskedNote();
    }
    if (trimmed && 含未来章节引用(line, maxCh)) {
      const cleaned = 过滤台账单元格未来剧透(line, maxCh);
      if (cleaned && !cleaned.startsWith(`[> 第 ${maxCh} 章已屏蔽]`)) {
        out.push(cleaned);
      } else {
        out.push(`> [已自动屏蔽 > 第 ${maxCh} 章状态说明]`);
      }
      continue;
    }
    out.push(line);
  }
  if (inTable) flushMaskedNote();
  return out.join('\n').trim();
}

/**
 * 方案 A 单向导出：将 SQLite 主库采用清单与现行设定汇总为唯一一份只读 Markdown 快照，
 * 供单向覆写导入单一固定 Google Doc 或 Gemini Notebook，严禁反向写回本地 SSOT。
 */
export function 导出设定快照(ctx, r = {}) {
  let maxCh = null;
  if (r.最大章 !== undefined && r.最大章 !== null && String(r.最大章).trim() !== '') {
    const parsed = Number(r.最大章);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw Error(`无效的 --最大章 参数: ${r.最大章}`);
    }
    maxCh = parsed;
  }

  const adoptedRows = ctx.db.prepare(`
    SELECT a.编号 AS asset_id, a.类型 AS type, a.标题 AS title, c.版本号 AS version, c.时间UTC AS adopted_at
    FROM 采用 c
    JOIN 资产 a ON a.编号 = c.资产编号
  `).all().sort((a, b) => naturalCompare(a.type, b.type) || compareAssetIds(a.asset_id, b.asset_id));

  const settingDirAbs = 本地路径(ctx.dir, '制作资料/剧情与设定');
  const voiceDirAbs = 本地路径(ctx.dir, '制作资料/声音');
  const docEntries = [];
  const blockedChaptersSet = new Set();

  const collectLatest = (dirAbs, regex, label, transform, assetType = null) => {
    const files = assetType
      ? 解析主源设定文件列表(ctx, dirAbs, assetType, regex)
      : 选取最新版本文件(匹配文件前缀(dirAbs, regex));
    for (const f of files) {
      const raw = (f.content ?? fs.readFileSync(f.abs, 'utf8')).replace(/^\uFEFF/u, '').trim();
      const body = transform ? transform(raw, f) : raw;
      docEntries.push({
        label,
        rel: f.rel || path.relative(ctx.dir, f.abs).replace(/\\/g, '/'),
        name: f.name,
        body,
      });
    }
  };

  const latestPlotsForMap = maxCh === null
    ? []
    : 解析主源设定文件列表(ctx, settingDirAbs, 'PLOT', /^PLOT-.*\.md$/iu).map(f => f.content ?? fs.readFileSync(f.abs, 'utf8'));
  const epStartChMap = maxCh === null ? null : 提取集数到起始章映射(latestPlotsForMap);

  collectLatest(settingDirAbs, /^WORLD-.*\.md$/iu, '世界观与公私规则', raw => {
    if (maxCh === null) return raw;
    const { text, blocked } = 提取世界观阶段(raw, maxCh);
    for (const b of blocked) blockedChaptersSet.add(b);
    return text;
  }, 'WORLD');
  collectLatest(settingDirAbs, /^PLOT-.*\.md$/iu, '主线剧情与高潮规划', raw => {
    if (maxCh === null) return raw;
    const rowFiltered = 过滤状态表至最大章(raw, maxCh, { epStartChMap });
    const { text, blocked } = 提取世界观阶段(rowFiltered, maxCh);
    for (const b of blocked) blockedChaptersSet.add(b);
    return text;
  }, 'PLOT');
  const stateLedger = loadAdoptedStateLedger(ctx);
  for (const st of stateLedger.entries) {
    const raw = String(st.content || '').replace(/^\uFEFF/u, '').trim();
    docEntries.push({
      label: '分集状态与数值结余',
      rel: st.rel || `制作资料/剧情与设定/${st.name}`,
      name: st.name,
      body: maxCh === null ? raw : 过滤状态表至最大章(raw, maxCh, { epStartChMap }),
    });
  }
  collectLatest(settingDirAbs, /^PROP.*\.md$/iu, '道具装备与生物台账', raw => (
    maxCh === null ? raw : 提取道具台账(raw, maxCh)
  ), 'PROP');
  collectLatest(settingDirAbs, /^LOC_.*\.md$/iu, '场景与营地台账', raw => (
    maxCh === null ? raw : 提取按章过滤台账(raw, maxCh, '场景/营地阶段')
  ), 'LOC');

  const roleDirAbs = path.join(settingDirAbs, '角色');
  const hiddenRoles = new Set(), hiddenNames = new Set(), visibleNames = new Set();
  const adoptedRoleFiles = 解析主源设定文件列表(ctx, roleDirAbs, 'CHAR', /\.md$/iu)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  for (const rf of adoptedRoleFiles) {
    const raw = String(rf.content ?? fs.readFileSync(rf.abs, 'utf8')).replace(/^\uFEFF/u, '').trim();
    if (maxCh !== null && 提取角色首现章号(raw) > maxCh) {
      hiddenRoles.add(rf.assetId);
      for (const name of 提取角色名称集合('', raw)) hiddenNames.add(name);
      continue;
    }
    if (/^00/u.test(rf.name)) continue;
    if (maxCh !== null) for (const name of 提取角色名称集合('', raw)) visibleNames.add(name);
    docEntries.push({
      label: '角色静态设定卡',
      rel: rf.rel || path.relative(ctx.dir, rf.abs).replace(/\\/g, '/'),
      name: rf.name,
      body: maxCh === null ? raw : 清洗角色卡正文(raw, maxCh),
    });
  }

  for (const name of visibleNames) hiddenNames.delete(name);
  collectLatest(voiceDirAbs, /声线.*\.md$/iu, '角色声线绑定表', raw => {
    if (maxCh === null) return raw;
    const body = 提取按章过滤台账(raw, maxCh, '角色声线');
    if (!hiddenNames.size) return body;
    return body.split('\n').filter(row => {
      if (!row.trimStart().startsWith('|')) return true;
      const name = rawTableCells(row)[0]?.replace(/[*\x60]/gu, '').split(/[（(/｜]/u)[0].trim();
      return !hiddenNames.has(name);
    }).join('\n');
  });

  const blockedWorldChapters = [...blockedChaptersSet];

  const lines = [
    `# ${ctx.id}｜${ctx.name || ctx.id} 项目只读设定快照（单向导出给网页端 Notebook）`,
    '',
    '> **⚠️ SSOT 只读边界声明（严禁反向写回）**：',
    '> 1. 本项目唯一主源（SSOT）仍为本地 `项目/' + ctx.id + '/项目数据库.sqlite` 与 `冻结快照/`；',
    '> 2. 本文件由本地 CLI 自动单向汇总生成，仅供**整体覆盖更新至单一固定 Google Doc 或 Gemini Notebook 信源**（切勿重复上传 `_v1/_v2` 多份副本造成检索串版）；',
    '> 3. 网页端如发现吃书或建议修订，一律以文字诊断形式返回本地，严禁将网页端当作设定主库。',
    '',
    `- **导出时间（UTC）**：${new Date().toISOString()}`,
    `- **防剧透章节上限**：${maxCh === null ? '全量（未截断，适用于全卷宏观体检）' : `≤ 第 ${maxCh} 章`}`,
    `- **SQLite 已采用资产数**：${adoptedRows.length}`,
    `- **汇总设定文件数**：${docEntries.length}`,
    ...(blockedWorldChapters.length ? [`- **已屏蔽后期规则章**：${blockedWorldChapters.join('、')}`] : []),
    '',
    '## 一、SQLite 主库当前已采用资产总览',
    '',
  ];

  if (adoptedRows.length) {
    lines.push('| 资产编号 | 类型 | 标题 | 当前采用版本 | 采用时间 (UTC) |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const row of adoptedRows) {
      if (hiddenRoles.has(row.asset_id)) continue;
      lines.push(`| \`${row.asset_id}\` | \`${row.type}\` | ${row.title} | \`${row.version}\` | ${row.adopted_at} |`);
    }
  } else {
    lines.push('> 当前主库暂无已采用资产记录。');
  }
  lines.push('');

  lines.push('## 二、现行制作设定正文汇总', '');
  if (!docEntries.length) {
    lines.push('> 暂未在 `制作资料/剧情与设定/` 扫描到设定 Markdown 文件。', '');
  } else {
    for (const entry of docEntries) {
      lines.push(`### [${entry.label}] \`${entry.rel}\``, '', entry.body || '> （空）', '');
    }
  }

  const bodyWithoutHash = lines.join('\n');
  const snapshotSha = SHA(bodyWithoutHash);
  const fullMarkdown = `${bodyWithoutHash}\n---\n\n- **快照内容 SHA-256**：\`${snapshotSha}\`\n`;

  const outRel = String(r.输出 ?? '').trim() || '生产过程/制作准备/网页端同步/项目只读设定快照.md';
  const outAbs = 安全输出路径(ctx.dir, outRel);
  写入派生文稿(outAbs, fullMarkdown, old => {
    const tail = /\n---\n\n- \*\*快照内容 SHA-256\*\*：`([a-f0-9]{64})`\n$/u.exec(old);
    return Boolean(tail && SHA(old.slice(0,tail.index)) === tail[1]);
  });

  return {
    状态: 'ok',
    项目编号: ctx.id,
    最大章: maxCh,
    已采用资产数: adoptedRows.length,
    汇总文件数: docEntries.length,
    已屏蔽后期规则章: blockedWorldChapters,
    输出文件: path.relative(ctx.dir, outAbs).replace(/\\/g, '/'),
    字符数: fullMarkdown.length,
    SHA256: snapshotSha,
  };
}
