import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { 本地路径, SHA } from './存储.mjs';
import { 登记, 保存, 精确版本, 采用版本 } from './资产.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

function 解析知识卡编号列表(spec) {
  if (spec == null || String(spec).trim() === '') return [];
  const nums = [];
  const seen = new Set();
  for (const raw of String(spec).split(/[,，\s]+/u)) {
    const clean = raw.trim().replace(/^卡/u, '');
    if (!clean) continue;
    const m = clean.match(/^0*(\d+)$/u);
    if (!m) throw Error(`无效的知识卡编号: ${raw}`);
    const id = `卡 ${String(Number(m[1])).padStart(2, '0')}`;
    if (!seen.has(id)) {
      seen.add(id);
      nums.push({ num: Number(m[1]), label: id });
    }
  }
  return nums;
}

function 提取按需知识卡(ctxDir, spec) {
  const targets = 解析知识卡编号列表(spec);
  if (!targets.length) return { picked: [], missing: [], sections: [] };
  const candidateRoots = [
    path.join(path.resolve(ctxDir, '../..'), '工作室', '资料来源', '知识库'),
    path.join(REPO_ROOT, '工作室', '资料来源', '知识库'),
    path.join(process.cwd(), '工作室', '资料来源', '知识库'),
    path.join(path.resolve(process.cwd(), '../..'), '工作室', '资料来源', '知识库'),
  ];
  const kbRoot = candidateRoots.find(d => fs.existsSync(d));
  if (!kbRoot) return { picked: [], missing: targets.map(t => t.label), sections: [] };

  const files = [];
  for (const ent of fs.readdirSync(kbRoot, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.md') && ent.name !== '00_index.md') {
      files.push(path.join(kbRoot, ent.name));
    }
  }
  const frozenDir = path.join(kbRoot, '冻结卡片库');
  if (fs.existsSync(frozenDir)) {
    for (const ent of fs.readdirSync(frozenDir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith('.md') && ent.name !== 'README.md') {
        files.push(path.join(frozenDir, ent.name));
      }
    }
  }

  const cardMap = new Map();
  for (const fileAbs of files.sort()) {
    const raw = fs.readFileSync(fileAbs, 'utf8');
    const blocks = raw.split(/(?=^###\s+)/gmu);
    for (const block of blocks) {
      const hm = block.match(/^###\s+卡\s*0*(\d+)\b/u);
      if (hm) {
        const num = Number(hm[1]);
        if (!cardMap.has(num)) {
          // 截断至下一个 ## 章节标题前，避免带入后续分类头
          const cleanBlock = block.split(/\r?\n(?=##\s)/u)[0].trim();
          cardMap.set(num, {
            source: path.relative(kbRoot, fileAbs).replace(/\\/g, '/'),
            content: cleanBlock,
          });
        }
      }
    }
  }

  const picked = [];
  const missing = [];
  const sections = [];
  for (const t of targets) {
    const hit = cardMap.get(t.num);
    if (hit) {
      picked.push(t.label);
      sections.push(`> 来源：\`工作室/资料来源/知识库/${hit.source}\`\n\n${hit.content}`);
    } else {
      missing.push(t.label);
      sections.push(`> [未找到知识卡：${t.label}]`);
    }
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
  const raw = fs.readFileSync(filePath, 'utf8');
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

function 提取世界观阶段(worldText, maxCh) {
  const lines = worldText.split(/\r?\n/u);
  const out = [];
  const blocked = [];
  let inStageTable = false;
  let tableHeaderSeen = false;

  const hasChapterRef = text => /(?:第\s*)?\d+\s*章|\bCh\s*\d+\b/iu.test(text);
  const 句子包含未解锁章 = sentence => {
    for (const m of sentence.matchAll(/第\s*(\d+)(?:\s*[—\-–~至]\s*(\d+))?\s*章/gu)) {
      if (Number(m[1]) > maxCh) return true;
    }
    for (const m of sentence.matchAll(/(\d+)\s*章/gu)) {
      if (Number(m[1]) > maxCh) return true;
    }
    for (const m of sentence.matchAll(/\bCh\s*(\d+)(?:\s*[—\-–~-]\s*(\d+))?\b/giu)) {
      if (Number(m[1]) > maxCh) return true;
    }
    return false;
  };
  const 过滤散文段 = rawPara => {
    const sentences = rawPara.split('。');
    const kept = [];
    let strippedCount = 0;
    for (const s of sentences) {
      if (!s) continue;
      if (句子包含未解锁章(s)) {
        const clauses = s.split('；');
        const keptClauses = [];
        for (const c of clauses) {
          if (!c) continue;
          if (句子包含未解锁章(c)) {
            const subParts = c.split(/(\s*或\s*|、)/u);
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
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('|')) {
      const cells = trimmed.split('|').slice(1, -1).map(s => s.trim());
      if (cells.length >= 2 && /^(时点|起始章|章节|原著节点|节点)/u.test(cells[0])) {
        inStageTable = true;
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
        const first = cells[0] ?? '';
        const cleanFirst = first.replace(/\*\*/gu, '').trim();
        const cm = cleanFirst.match(/^第\s*0*(\d+)(?:\s*[—\-–~至]\s*(\d+))?\s*章/u)
          ?? cleanFirst.match(/^Ch\s*0*(\d+)(?:\s*[—\-–~+至-]\s*(\d+))?/iu)
          ?? cleanFirst.match(/^0*(\d+)(?:\s*[-–~]\s*(\d+))?$/u);
        if (cm) {
          const startCh = Number(cm[1]);
          if (startCh > maxCh) {
            blocked.push(cleanFirst);
            continue;
          }
        }
        out.push(line);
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

function 提取角色名称集合(fileName, content) {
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

function 筛选出场角色卡(roleDirAbs, combinedText, explicitRoles) {
  if (!fs.existsSync(roleDirAbs)) return { selected: [], allNames: [] };
  const files = fs.readdirSync(roleDirAbs).filter(n => n.endsWith('.md')).sort();
  const want = explicitRoles
    ? (Array.isArray(explicitRoles) ? explicitRoles : String(explicitRoles).split(/[,，]/u)).map(s => s.trim()).filter(Boolean)
    : null;

  const selected = [];
  const allNames = [];
  for (const name of files) {
    const content = fs.readFileSync(path.join(roleDirAbs, name), 'utf8').trim();
    const aliases = 提取角色名称集合(name, content);
    allNames.push(aliases[0] ?? name);
    const hit = want
      ? want.some(w => aliases.some(a => a === w || a.includes(w) || w.includes(a)) || name.includes(w))
      : aliases.some(a => a.length >= 2 && combinedText.includes(a));
    if (hit) selected.push({ file: name, aliases, content });
  }
  return { selected, allNames };
}

function 清洗角色卡正文(raw, maxCh = Infinity) {
  const stripped = raw
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, '')
    .replace(/^>[^\n]*STATE-001[^\n]*\n\n?/gmu, '')
    .trim();
  if (!Number.isFinite(maxCh)) return stripped;
  const out = [];
  for (const line of stripped.split(/\r?\n/u)) {
    const t = line.trim();
    if (t.startsWith('|')) {
      const cells = t.split('|').slice(1, -1).map(s => s.trim());
      if (cells.length >= 2 && !cells.every(c => /^:?-{2,}:?$/u.test(c))) {
        const nextCells = cells.map(c => {
          const parts = c.split(/<br\s*\/?>/giu);
          const cleanParts = parts
            .map(p => 过滤台账单元格未来剧透(p, maxCh))
            .filter(p => p && !p.startsWith(`[> 第 ${maxCh} 章已屏蔽]`));
          return cleanParts.length ? cleanParts.join('<br>') : `[> 第 ${maxCh} 章已屏蔽]`;
        });
        out.push(`| ${nextCells.join(' | ')} |`);
        continue;
      }
    } else if (含未来章节引用(line, maxCh)) {
      const filtered = 过滤台账单元格未来剧透(line, maxCh);
      if (filtered && !filtered.startsWith(`[> 第 ${maxCh} 章已屏蔽]`)) out.push(filtered);
      continue;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}

function 提取索引卡(indexDirAbs, minCh, maxCh) {
  if (!fs.existsSync(indexDirAbs)) return [];
  const windowMax = maxCh + 2;
  const cards = [];
  for (const name of fs.readdirSync(indexDirAbs).filter(n => n.endsWith('.md')).sort()) {
    const raw = fs.readFileSync(path.join(indexDirAbs, name), 'utf8').trim();
    const sections = raw.split(/(?=^###\s*第\s*0*\d+\s*章)/gm);
    const kept = [];
    const chNos = [];
    let foldedCount = 0;
    for (const sec of sections) {
      const hm = sec.match(/^###\s*第\s*0*(\d+)\s*章(.*)$/mu);
      if (!hm) {
        kept.push(sec.trimEnd());
        continue;
      }
      const ch = Number(hm[1]);
      if (ch <= windowMax) {
        chNos.push(ch);
        if (ch > maxCh) {
          const rest = sec.slice(hm[0].length);
          kept.push(`### 第${hm[1]}章${hm[2]}【下集衔接防撞车预警：严禁提前写出或透支道具】${rest.trimEnd()}`);
        } else {
          kept.push(sec.trimEnd());
        }
      } else {
        foldedCount++;
      }
    }
    if (!chNos.length) continue;
    const cMin = Math.min(...chNos);
    const cMax = Math.max(...chNos);
    const overlaps = cMax >= minCh && cMin <= windowMax;
    const adjacent = (minCh - cMax >= 1 && minCh - cMax <= 2) || (cMin - maxCh >= 1 && cMin - maxCh <= 2);
    if (overlaps || adjacent) {
      if (foldedCount > 0) {
        kept.push(`> [已自动折叠远期章节索引（>第 ${windowMax} 章）：共 ${foldedCount} 章，防止提前剧透]`);
      }
      cards.push({ file: name, range: [cMin, cMax], overlaps, content: kept.join('\n\n').trim() });
    }
  }
  return cards;
}

function 提取上集状态(stateText, prevEp, minCh = 1) {
  const lines = stateText.split(/\r?\n/u);
  const tables = [];
  let cur = null;
  for (const line of lines) {
    if (line.trim().startsWith('|')) {
      if (!cur) cur = [];
      cur.push(line);
    } else if (cur) {
      tables.push(cur);
      cur = null;
    }
  }
  if (cur) tables.push(cur);
  // 优先找包含「集末」的现行连续性表，其次「知情」，否则取最后一个非空表
  const targetTable = tables.find(t => t[0].includes('集末')) ?? tables.find(t => t[0].includes('知情')) ?? tables.at(-1);
  if (!targetTable || targetTable.length < 3) return stateText.trim();
  const header = targetTable.slice(0, 2);
  const dataRows = targetTable.slice(2);
  if (prevEp) {
    const epNumM = String(prevEp).match(/(\d+)/u);
    const epNum = epNumM ? Number(epNumM[1]) : null;
    const matched = dataRows.filter(row => {
      const firstCell = (row.split('|')[1] ?? '').replace(/\*\*/gu, '');
      const primary = firstCell.split(/[*(（]/u)[0].trim();
      if (primary.includes(prevEp)) return true;
      if (epNum !== null) {
        const rm = primary.match(/第\s*0*(\d+)\s*集|EP\s*0*(\d+)/iu);
        if (rm && Number(rm[1] ?? rm[2]) === epNum) return true;
      }
      return false;
    });
    if (matched.length) return [...header, ...matched].join('\n');
    const fallbackMatched = dataRows.filter(row => {
      const firstCell = (row.split('|')[1] ?? '').replace(/\*\*/gu, '').split(/[*(（]/u)[0];
      return firstCell.includes(prevEp);
    });
    if (fallbackMatched.length) return [...header, ...fallbackMatched].join('\n');
    return `> ⚠️ 未在 STATE 表主标题中精确匹配到上集「${prevEp}」（为防串集已拒绝静默兜底最后一行，请核对 \`--上集\` 参数或更新 STATE 表）。`;
  }
  if (minCh <= 1) return '> 本备稿从第 1 章开篇起步，无上集状态。';
  return '> ⚠️ 未提供 `--上集` 参数（为防串集已拒绝静默兜底 STATE 最后一行，请传入 `--上集` 如 `EP04` 或 `第4集`）。';
}

function 提取台账首现章号(cell) {
  const text = String(cell ?? '').replace(/\*\*/gu, '').trim();
  const explicit = text.match(/Ch\s*0*(\d+)|第\s*0*(\d+)\s*章/iu);
  if (explicit) return Number(explicit[1] ?? explicit[2]);
  const plain = text.match(/^\s*0*(\d+)\b/u) ?? text.match(/(\d+)/u);
  return plain ? Number(plain[1]) : null;
}

function 含未来章节引用(text, maxCh) {
  for (const m of String(text ?? '').matchAll(/Ch\s*0*(\d+)|第\s*0*(\d+)\s*章/giu)) {
    const n = Number(m[1] ?? m[2]);
    if (Number.isFinite(n) && n > maxCh) return true;
  }
  return false;
}

function 过滤台账单元格未来剧透(cell, maxCh) {
  if (!含未来章节引用(cell, maxCh)) return cell;
  // 1. 先剔除括号内指向未来章节的补充说明
  let cleaned = String(cell).replace(/[（(][^）)]*[）)]/gu, m => (含未来章节引用(m, maxCh) ? '' : m));
  // 2. 将跨未来范围（如 Ch16–Ch20 / 第16—20章，起点<=maxCh且终点>maxCh）截断为已解锁起点
  cleaned = cleaned.replace(
    /(Ch\s*0*(\d+)|第\s*0*(\d+)\s*章)\s*[—\-–~至]\s*(?:Ch\s*0*(\d+)|第?\s*0*(\d+)\s*章?)/giu,
    (full, startExpr, chA, zhA, chB, zhB) => {
      const s = Number(chA ?? zhA);
      const e = Number(chB ?? zhB);
      if (s <= maxCh && e > maxCh) return startExpr;
      return full;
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

function 提取按章过滤台账(tableText, maxCh, itemLabel = '道具/生物') {
  const lines = tableText.split(/\r?\n/u);
  const out = [];
  const blockedChapters = [];
  let inTable = false;
  let chColIdx = -1;
  let sepSeen = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('|')) {
      const cells = trimmed.split('|').slice(1, -1).map(s => s.trim());
      if (!inTable) {
        const idx = cells.findIndex(c => /首次|出现章|起始章/u.test(c));
        if (idx !== -1) {
          inTable = true;
          chColIdx = idx;
          sepSeen = false;
        }
        out.push(line);
        continue;
      }
      if (!sepSeen && cells.every(c => /^:?-{2,}:?$/u.test(c))) {
        sepSeen = true;
        out.push(line);
        continue;
      }
      if (inTable && chColIdx >= 0) {
        const cell = cells[chColIdx] ?? '';
        const chNum = 提取台账首现章号(cell);
        if (chNum !== null && chNum > maxCh) {
          blockedChapters.push(`第${chNum}章`);
          continue;
        }
        const filteredCells = cells.map(c => 过滤台账单元格未来剧透(c, maxCh));
        const changed = filteredCells.some((c, idx) => c !== cells[idx]);
        out.push(changed ? `| ${filteredCells.join(' | ')} |` : line);
        continue;
      }
      out.push(line);
    } else {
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
  if (inTable && blockedChapters.length) {
    const uniq = [...new Set(blockedChapters)];
    out.push('');
    out.push(`> [已自动屏蔽未出场后期${itemLabel}（>${maxCh}章）：共 ${blockedChapters.length} 项（自${uniq.join('、')}起）]`);
  }
  return out.join('\n').trim();
}

function 提取道具台账(propText, maxCh) {
  return 提取按章过滤台账(propText, maxCh, '道具/生物');
}

function 提取高潮预警(plotText, minCh, maxCh) {
  const warnings = [];
  const chPattern = /第\s*(\d+)(?:\s*[—\-–~至]\s*(\d+))?\s*章|\bCh\s*(\d+)(?:\s*[—\-–~-]\s*(\d+))?\b/giu;
  let colMap = null;
  let inAlertTable = false;
  for (const line of plotText.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      colMap = null;
      inAlertTable = false;
      continue;
    }
    const cells = trimmed.split('|').slice(1, -1).map(s => s.trim());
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
    let chIdx = colMap && colMap.ch >= 0 ? colMap.ch : -1;
    if (chIdx < 0 || !cells[chIdx] || ![...cells[chIdx].matchAll(chPattern)].length) {
      chIdx = cells.findIndex(c => [...c.matchAll(chPattern)].length > 0);
    }
    if (chIdx < 0) continue;
    const chCell = cells[chIdx] ?? '';
    const matches = [...chCell.matchAll(chPattern)];
    if (!matches.length) continue;
    let hit = false;
    for (const m of matches) {
      const s = Number(m[1] ?? m[3]);
      const e = Number(m[2] ?? m[4] ?? s);
      if ((e >= minCh && s <= maxCh) || s === maxCh + 1) hit = true;
    }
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

export function 生成备稿包(ctx, r) {
  const chapters = 解析目标章列表(r.章);
  const minCh = chapters[0];
  const maxCh = chapters[chapters.length - 1];

  const splitRootRel = '制作资料/原著分章';
  const bodyDirAbs = 本地路径(ctx.dir, splitRootRel + '/正文');
  if (!fs.existsSync(bodyDirAbs)) throw Error('未找到可读分章目录，请先执行：接入 导出分章');

  const chEntries = chapters.map(chNo => {
    const rel = `${splitRootRel}/正文/Ch${String(chNo).padStart(3, '0')}.md`;
    const abs = 本地路径(ctx.dir, rel);
    if (!fs.existsSync(abs)) throw Error(`找不到第 ${chNo} 章文件（${rel}），请确认章号或重新导出分章。`);
    const parsed = 解析分章正文文件(abs);
    return { chNo, rel, ...parsed };
  });

  const combinedText = chEntries.map(c => c.body).join('\n');
  const indexCards = 提取索引卡(本地路径(ctx.dir, splitRootRel + '/索引卡'), minCh, maxCh);

  const settingDirAbs = 本地路径(ctx.dir, '制作资料/剧情与设定');
  const worldFiles = 选取最新版本文件(匹配文件前缀(settingDirAbs, /^WORLD-.*\.md$/iu));
  const worldSections = [];
  const blockedWorldChapters = [];
  for (const wf of worldFiles) {
    const raw = fs.readFileSync(wf.abs, 'utf8');
    const { text, blocked } = 提取世界观阶段(raw, maxCh);
    worldSections.push(`### 来源：${wf.name}\n\n${text}`);
    blockedWorldChapters.push(...blocked);
  }

  const roleDirAbs = path.join(settingDirAbs, '角色');
  const { selected: roleCards, allNames: availableRoles } = 筛选出场角色卡(roleDirAbs, combinedText, r.角色);

  const stateFiles = 选取最新版本文件(匹配文件前缀(settingDirAbs, /^STATE-.*\.md$/iu));
  const stateSnippets = stateFiles.map(sf => `### 来源：${sf.name}\n\n${提取上集状态(fs.readFileSync(sf.abs, 'utf8'), r.上集, minCh)}`);

  const propFiles = 选取最新版本文件(匹配文件前缀(settingDirAbs, /^PROP.*\.md$/iu));
  const propSnippets = propFiles.map(pf => `### 来源：${pf.name}\n\n${提取道具台账(fs.readFileSync(pf.abs, 'utf8'), maxCh)}`);

  const locFiles = 选取最新版本文件(匹配文件前缀(settingDirAbs, /^LOC_.*\.md$/iu));
  const locSnippets = locFiles.map(lf => `### 来源：${lf.name}\n\n${提取按章过滤台账(fs.readFileSync(lf.abs, 'utf8'), maxCh, '场景/营地阶段')}`);

  const plotFiles = 选取最新版本文件(匹配文件前缀(settingDirAbs, /^PLOT-.*\.md$/iu));
  const warnings = [];
  for (const pf of plotFiles) {
    warnings.push(...提取高潮预警(fs.readFileSync(pf.abs, 'utf8'), minCh, maxCh));
  }

  const parts = [
    `# ${ctx.id} 编剧精准备稿包｜第 ${chapters.join('、')} 章`,
    '',
    `- **目标章节**：第 ${chapters.join('、')} 章（共 ${chapters.length} 章）`,
    `- **衔接上集**：${r.上集 ?? '最新现行状态'}`,
    `- **命中角色卡（${roleCards.length}）**：${roleCards.length ? roleCards.map(c => c.aliases[0]).join('、') : '未自动命中'}`,
    `- **防剧透屏蔽（>${maxCh}章规则）**：${blockedWorldChapters.length ? blockedWorldChapters.join('、') : '无'}`,
    '',
  ];

  if (warnings.length) {
    parts.push('## 【必看预警】命中「先问后写」关键高潮/大场面', '');
    for (const w of warnings) {
      const cleanId = w.编号.replaceAll('**', '').trim();
      const cleanEp = String(w.集数锚点 || '').replaceAll('**', '').trim();
      const cleanTitle = w.章节与高潮.replaceAll('**', '').trim();
      parts.push(`> **[${cleanId}${cleanEp ? ` · ${cleanEp}` : ''}] ${cleanTitle}**`);
      if (w.已有资产) parts.push(`> - 已有资产基础：${w.已有资产}`);
      if (w.待定调问题) parts.push(`> - 须主动提请用户定调：${w.待定调问题}`);
      parts.push('');
    }
  }

  parts.push('## 一、上集末态结余（STATE）', '');
  parts.push(stateSnippets.length ? stateSnippets.join('\n\n') : '> 暂缺 `STATE-*.md` 文件。', '');

  parts.push('## 二、已生效世界观规则（≤ 第 ' + maxCh + ' 章）', '');
  parts.push(worldSections.length ? worldSections.join('\n\n') : '> 暂缺 `WORLD-*.md` 文件。', '');

  parts.push('## 三、本场出场角色静态卡', '');
  if (roleCards.length) {
    for (const rc of roleCards) parts.push(清洗角色卡正文(rc.content, maxCh), '');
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

  parts.push(`## ${hasLoc ? '六' : '五'}、卷级逐章事实与伏笔索引卡（截取至第 ` + (maxCh + 2) + ' 章）', '');
  if (indexCards.length) {
    parts.push(`> ⚠️ 注意：第 ${maxCh + 1}–${maxCh + 2} 章索引仅供下集衔接防撞车，严禁在本集提前写出或透支道具！`, '');
    for (const ic of indexCards) {
      parts.push(`### ${ic.file}（Ch${ic.range[0]}–Ch${ic.range[1]}）`, '', ic.content, '');
    }
  } else {
    parts.push('> 暂缺对应卷索引卡，建议按 `工作室/模板/逐章索引卡.md` 补齐。', '');
  }

  parts.push(`## ${hasLoc ? '七' : '六'}、目标章节无损原文（含原著精确行号）`, '');
  for (const ch of chEntries) {
    parts.push(`### 第 ${ch.chNo} 章｜${ch.meta.title ?? ''}（原著行号 L${ch.meta.start_line}–L${ch.meta.end_line}｜来源：\`${ch.rel}\`）`, '');
    const startLine = Number(ch.meta.start_line ?? 1);
    const numbered = ch.body.trimEnd().split(/\r?\n/u).map((line, idx) =>
      line.trim() ? `[L${startLine + idx}] ${line}` : ''
    ).join('\n');
    parts.push(numbered, '');
  }

  const pickedKb = r.挑卡 ? 提取按需知识卡(ctx.dir, r.挑卡) : { picked: [], missing: [], sections: [] };
  if (pickedKb.sections.length) {
    parts.push('## 附：按需挑卡切片', '');
    parts.push(...pickedKb.sections.flatMap(s => [s, '']));
  }

  const markdown = parts.join('\n');
  if (r.输出) {
    const outAbs = 本地路径(ctx.dir, r.输出);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, markdown, 'utf8');
  }

  return {
    项目编号: ctx.id,
    目标章节: chapters,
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

export function 同步设定入库(ctx, r) {
  if (!Array.isArray(r.条目) || !r.条目.length) throw Error('条目须为非空数组。');
  const results = [];
  for (const entry of r.条目) {
    const fileRel = String(entry.文件 ?? '').replaceAll('\\', '/');
    const bytes = fs.readFileSync(本地路径(ctx.dir, fileRel));
    const sha256 = SHA(bytes);
    const content = bytes.toString('utf8');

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
      const body = {
        schema_version: 1,
        project_id: ctx.id,
        asset_id: assetId,
        version: ver,
        type: assetRow.类型,
        title: entry.标题 ?? assetRow.标题,
        source_kind: '制作设定',
        refs: entry.refs ?? [],
        data: { format: 'markdown', source_file: fileRel, sha256, content },
      };
      保存(ctx, { 资产编号: assetId, 版本号: ver, 资产正文对象: body });
    }

    let adoptedState = '未变更采用';
    if (entry.采用) {
      const adopted = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(assetId);
      if (adopted?.版本号 === ver) {
        adoptedState = '已采用(幂等)';
      } else {
        采用版本(ctx, { 资产编号: assetId, 版本号: ver, 依据: entry.依据 ?? '设定同步入库采用' });
    adoptedState = '已采用';
      }
    }
    results.push({ 资产编号: assetId, 版本号: ver, 新登记: newlyRegistered, 保存状态: saveState, 采用状态: adoptedState });
  }
  return { 处理条数: results.length, 明细: results };
}

/**
 * 仅用于只读设定快照 --最大章 截断：按行过滤 STATE-*.md 中大于 maxCh 的后续记录与单元格剧透。
 */
function 过滤状态表至最大章(stateText, maxCh) {
  const lines = stateText.split(/\r?\n/u);
  const out = [];
  let inTable = false;
  let headerSeen = false;
  let sepSeen = false;
  let chColIdx = -1;
  let maskedRows = 0;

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
      const cells = trimmed.split('|').slice(1, -1).map(s => s.trim());
      if (!inTable) {
        inTable = true;
        headerSeen = true;
        sepSeen = false;
        chColIdx = cells.findIndex(c => /原著覆盖|原著章节|章节|原著出现|首次出现|出现章|起始章|\bCh\b/iu.test(c));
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
      const probeCells = chColIdx >= 0 ? [cells[chColIdx] ?? '', cells[0] ?? ''] : cells;
      let rowStartCh = null;
      for (const pc of probeCells) {
        const clean = String(pc).replace(/\*\*/gu, '').trim();
        const m = clean.match(/Ch\s*0*(\d+)(?:\s*[—\-–~至]\s*(?:Ch\s*)?0*\d+)?|第\s*0*(\d+)(?:\s*[—\-–~至]\s*0*\d+)?\s*章/iu);
        if (m) {
          rowStartCh = Number(m[1] ?? m[2]);
          break;
        }
      }
      if (rowStartCh !== null && rowStartCh > maxCh) {
        maskedRows += 1;
        continue;
      }
      const nextCells = cells.map(c => 过滤台账单元格未来剧透(c, maxCh));
      out.push(`| ${nextCells.join(' | ')} |`);
      continue;
    }

    if (inTable) {
      inTable = false;
      headerSeen = false;
      sepSeen = false;
      chColIdx = -1;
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
    ORDER BY a.类型, a.编号
  `).all();

  const settingDirAbs = 本地路径(ctx.dir, '制作资料/剧情与设定');
  const voiceDirAbs = 本地路径(ctx.dir, '制作资料/声音');
  const docEntries = [];
  const blockedChaptersSet = new Set();

  const collectLatest = (dirAbs, regex, label, transform) => {
    const files = 选取最新版本文件(匹配文件前缀(dirAbs, regex));
    for (const f of files) {
      const raw = fs.readFileSync(f.abs, 'utf8').replace(/^\uFEFF/u, '').trim();
      const body = transform ? transform(raw, f) : raw;
      docEntries.push({
        label,
        rel: path.relative(ctx.dir, f.abs).replace(/\\/g, '/'),
        name: f.name,
        body,
      });
    }
  };

  collectLatest(settingDirAbs, /^WORLD-.*\.md$/iu, '世界观与公私规则', raw => {
    if (maxCh === null) return raw;
    const { text, blocked } = 提取世界观阶段(raw, maxCh);
    for (const b of blocked) blockedChaptersSet.add(b);
    return text;
  });
  collectLatest(settingDirAbs, /^PLOT-.*\.md$/iu, '主线剧情与高潮规划', raw => {
    if (maxCh === null) return raw;
    const rowFiltered = 过滤状态表至最大章(raw, maxCh);
    const { text, blocked } = 提取世界观阶段(rowFiltered, maxCh);
    for (const b of blocked) blockedChaptersSet.add(b);
    return text;
  });
  collectLatest(settingDirAbs, /^STATE-.*\.md$/iu, '分集状态与数值结余', raw => (
    maxCh === null ? raw : 过滤状态表至最大章(raw, maxCh)
  ));
  collectLatest(settingDirAbs, /^PROP.*\.md$/iu, '道具装备与生物台账', raw => (
    maxCh === null ? raw : 提取道具台账(raw, maxCh)
  ));
  collectLatest(settingDirAbs, /^LOC_.*\.md$/iu, '场景与营地台账', raw => (
    maxCh === null ? raw : 提取按章过滤台账(raw, maxCh, '场景/营地阶段')
  ));

  const roleDirAbs = path.join(settingDirAbs, '角色');
  if (fs.existsSync(roleDirAbs)) {
    const roleFiles = fs.readdirSync(roleDirAbs, { withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith('.md') && !/^00/.test(e.name))
      .map(e => ({ name: e.name, abs: path.join(roleDirAbs, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    for (const rf of roleFiles) {
      const raw = fs.readFileSync(rf.abs, 'utf8').replace(/^\uFEFF/u, '').trim();
      docEntries.push({
        label: '角色静态设定卡',
        rel: path.relative(ctx.dir, rf.abs).replace(/\\/g, '/'),
        name: rf.name,
        body: maxCh === null ? raw : 清洗角色卡正文(raw, maxCh),
      });
    }
  }

  collectLatest(voiceDirAbs, /声线.*\.md$/iu, '角色声线绑定表', raw => raw);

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

  const outRel = r.输出 ? String(r.输出).trim() : '生产过程/制作准备/网页端同步/项目只读设定快照.md';
  const outAbs = path.isAbsolute(outRel) ? path.resolve(outRel) : 本地路径(ctx.dir, outRel);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, fullMarkdown, 'utf8');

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
