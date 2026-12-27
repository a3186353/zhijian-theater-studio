import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { openSync, readSync, closeSync, existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { 文件摘要, 本地路径, SHA } from './存储.mjs';
import { isIgnoredPreviewSubdir } from './画布预览.mjs';
import { parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { classifyReleaseMaster } from './后期/交付编码.mjs';
import { scanAbstractMoralCensorship } from './合规刻度2026.mjs';
import { OPENFILM_CARD_SOURCE, parseOpenFilmCards } from './后期/工程技能.mjs';

export function contextLimits(opts = {}) {
  return {
    skillMaxBytes: opts.skillMaxBytes ?? 6500,
    refMaxBytes: opts.refMaxBytes ?? 6500,
    assetsMaxBytes: opts.assetsMaxBytes ?? 5500,
    totalMaxBytes: opts.totalMaxBytes ?? 55000,
    agentsMaxBytes: opts.agentsMaxBytes ?? 5000,
    recordMaxBytes: opts.recordMaxBytes ?? 10240,
    dupMinLen: opts.dupMinLen ?? 26,
  };
}

const REQUIRED_SKILLS = [
  'comic-studio',
  'comic-image-assets',
  'jimeng-video-prompts',
  'openfilm',
  'comic-media-review',
];

const RETIRED_SKILL_FILES = [
  'jimeng-video-prompts/references/输入方式与成稿.md',
  'comic-image-assets/references/母版与视角.md',
  'comic-studio/references/GPT-6.2可视化剧本.md',
  'jimeng-video-prompts/references/提示词预算表.md',
  'jimeng-video-prompts/references/体积核对与回片反查.md',
  'jimeng-video-prompts/references/节点读回与交接核对.md',
  'comic-image-assets/references/生图纹理与局部返修.md',
  'comic-image-assets/references/转绘多视图与拼板.md',
  'comic-image-assets/references/角色服化道设计.md',
  'comic-image-assets/references/参考选择与阶段连续.md',
];

const GITIGNORED_TOP_DIRS = new Set(['任务记录', '项目', '素材库']);

// 嵌套 AGENTS.md 扫描时跳过的第三方/大体积目录（相对仓库根，/ 分隔）。
const NESTED_AGENTS_SKIP_DIRS = new Set(['.git', '.ref_repos', '.scratch', 'node_modules', '工作室/本地模型', '工作室/工具/安装包', '工作室/工具/中转部署包']);

/** 查找仓库根以外的嵌套 AGENTS.md（Agent 进入子目录会自动叠加加载，易与根规则冲突）。 */
export function findNestedAgentsFiles(rootDir) {
  const found = [];
  const walk = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (!NESTED_AGENTS_SKIP_DIRS.has(rel) && entry.name !== 'node_modules' && !entry.name.startsWith('.审计测试-')) walk(full);
      } else if (entry.name === 'AGENTS.md' && rel !== 'AGENTS.md') {
        found.push(rel);
      }
    }
  };
  walk(rootDir);
  return found.sort();
}

const normalizeNumberText = text => String(text).replace(/(\d),(?=\d{3}\b)/g, '$1');

/**
 * 核对网页盲审提示词 工作室/源码/红队网页桥/prompts/*助手_提示词.md 的核心阈值是否与 配置/提示词策略.json 同步，并拦截 docs/ 下残留旧 *_SKILL.md。
 * @returns {string[]} 问题列表
 */
export function checkWebHelperThresholds(rootDir, policy) {
  const problems = [];
  const shortBand = policy.短镜推荐甜区 || [];
  const longBand = policy.长镜推荐甜区 || [];
  const speech = policy.语速档位字每秒 || {};
  const breath = policy.对白气口上限 || {};
  const rate = [
    [/([\d.]+)–([\d.]+)字[\/／]秒提醒/u, [speech.偏快提醒,speech.爆窗阻断]],
    [/[且，]>([\d.]+)字[\/／]秒判P0/u, [speech.爆窗阻断]],
  ];
  const promptsRelDir = '工作室/源码/红队网页桥/prompts';
  const promptsDir = join(rootDir,promptsRelDir);
  const specs = [
    {
      file: '漫剧分镜质检助手_提示词.md',
      metadata: [/字速预算（([^)）]+)）/u, [...shortBand,...longBand,policy.创作提醒线,policy.目标长度上限,policy.本地长度上限,policy.参考音频总长上限秒]],
      values: [
        [/短镜甜区([\d.]+)–([\d.]+)字/u,shortBand],
        [/长段(?:甜区)?([\d.]+)–([\d.]+)字/u,longBand],
        [/创作提醒线([\d.]+)(?![\d.])/u,[policy.创作提醒线]],
        [/展开预警([\d.]+)(?![\d.])/u,[policy.目标长度上限]],
        [/本地硬阻断([\d.]+)(?![\d.])/u,[policy.本地长度上限]],
        [/参考音频≤([\d.]+)(?:s|秒)/u,[policy.参考音频总长上限秒]],
        [/<([\d.]+)(?:s|秒)碎秒/u,[policy.碎秒最小跨度秒]],
        ...rate,
      ],
    },
    {
      file: '漫剧剧本审校助手_提示词.md',
      metadata: [/气口语速（([^)）]+)）/u,[breath.画内开口,breath['画外与OS'],speech.慢抒情?.[0],speech.爆窗阻断]],
      values: [
        [/画内[^，。；\n]*?≤([\d.]+)字/u,[breath.画内开口]],
        [/画外[^，。；\n]*?≤([\d.]+)字/u,[breath['画外与OS']]],
        [/慢(?:抒情)?([\d.]+)–([\d.]+)/u,speech.慢抒情 || []],
        [/常态([\d.]+)–([\d.]+)/u,speech.常态 || []],
        ...rate,
      ],
    },
  ];

  const obsolete = [/(?<!\d)1800(?!\d)/u, /(?<!\d)2600(?!\d)/u, /(?<!\d)3600(?!\d)/u, /(?<!\d)600\s*[–—~～-]\s*1000(?!\d)/u, /(?<!\d)1200\s*[–—~～-]\s*2400(?!\d)/u];
  const checkedFiles = new Set();
  for (const spec of specs) {
    checkedFiles.add(spec.file);
    const abs = join(promptsDir, spec.file);
    if (!existsSync(abs)) continue;
    const text = normalizeNumberText(readFileSync(abs, 'utf8'));
    const [format,limits] = spec.metadata;
    const summary = parseFrontmatter(text).description?.match(format)?.[1];
    if (summary && limits.every(Number.isFinite)) {
      const values = [...summary.matchAll(/\d+(?:\.\d+)?/gu)].map(m=>Number(m[0]));
      if (limits.length !== values.length || limits.some((n,i)=>n!==values[i]) ||
          (spec.file.includes('分镜') && !/(?:s|秒)$/u.test(summary))) {
        problems.push(promptsRelDir+'/'+spec.file+' 的说明摘要与提示词策略.json 阈值不一致');
      }
    }
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---/u,'')
      .replace(/[\x60* \t]/gu,'').replace(/(?<=\d)[—~～-](?=\d)/gu,'–');
    for (const [pattern,expected] of spec.values) {
      if (!expected.length || expected.some(n => n === undefined)) continue;
      const values = body.match(pattern)?.slice(1).map(Number);
      if (values?.length !== expected.length || expected.some((n,i) => n !== values[i])) {
        problems.push(promptsRelDir+'/'+spec.file+' 缺少与 提示词策略.json 一致的阈值 '+expected.join('–'));
      }
    }

    for (const re of obsolete) {
      const m = text.match(re);
      if (m) problems.push(`${promptsRelDir}/${spec.file} 仍含已废止的旧提示词预算口径: ${m[0]}`);
    }
  }
  if (existsSync(promptsDir)) {
    for (const ent of readdirSync(promptsDir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('助手_提示词.md') || checkedFiles.has(ent.name)) continue;
      const text = normalizeNumberText(readFileSync(join(promptsDir, ent.name), 'utf8'));
      for (const re of obsolete) {
        const m = text.match(re);
        if (m) problems.push(`${promptsRelDir}/${ent.name} 仍含已废止的旧提示词预算口径: ${m[0]}`);
      }
    }
  }
  const docsDir = join(rootDir, 'docs');
  if (existsSync(docsDir)) {
    for (const ent of readdirSync(docsDir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith('助手_SKILL.md')) {
        problems.push(`docs/${ent.name} 已降级迁入 ${promptsRelDir}/，严禁在 docs/ 下残留伪 *_SKILL.md`);
      }
    }
  }
  return problems;
}

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

/** 提取 Markdown 文件的全部标题锚点与显式 HTML id 锚点（小写）。 */
export function extractMarkdownAnchors(text) {
  const anchors = new Set();
  for (const line of text.split(/\r?\n/)) {
    const hm = line.match(/^#{1,6}\s+(.+)$/);
    if (hm) {
      const slug = hm[1].trim().toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .replace(/\s+/g, '-');
      if (slug) anchors.add(slug);
    }
    for (const am of line.matchAll(/<a\s+id=["']([^"']+)["']/gi)) {
      anchors.add(am[1].toLowerCase());
    }
  }
  return anchors;
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const data = {};
  let inMetadata = false;
  for (const line of m[1].split(/\r?\n/)) {
    if (/^metadata:\s*$/u.test(line)) { inMetadata = true; continue; }
    if (/^\S/u.test(line)) inMetadata = false;
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/)
      || (inMetadata && line.match(/^ {2}(version):\s*(.+)$/u));
    if (kv) data[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return data;
}

function tableCells(line) {
  const text = line.trim();
  if (!text.startsWith('|') || !text.endsWith('|')) return [];
  return text.slice(1,-1).split(/(?<!\\)\|/u).map(s => s.trim());
}

function outsideCardExamples(text) {
  let fence = '';
  return text.split(/\r?\n/u).filter(line => {
    const mark = /^ {0,3}(\x60{3,}|~{3,})(.*)$/u.exec(line);
    if (!mark) return !fence;
    if (!fence) fence = mark[1];
    else if (mark[1].startsWith(fence) && !mark[2].trim()) fence = '';
    return false;
  }).join('\n');
}

function auditCardIndex(dir, docs, issues) {
  const index = join(dir, '00_index.md');
  if (!existsSync(index)) {
    issues.push('知识卡索引缺失');
    return;
  }
  const active = outsideCardExamples(readFileSync(index, 'utf8')).split(/^ {0,3}##[ \t]+已退役/mu)[0];
  const routes = new Map(), seen = new Set();
  for (const line of active.split(/\r?\n/u)) {
    const [spec, title, , link] = tableCells(line);
    if (!/^卡\s*\d/u.test(spec)) continue;
    const m = /^卡\s*(\d+)(?:[–—~至-](\d+))?$/u.exec(spec);
    const file = /\]\(([^)#]+\.md)(?:#[^)]*)?\)$/u.exec(link)?.[1];
    if (!m || !file || !Number.isSafeInteger(+m[1]) || +m[1] < 1 ||
        (m[2] && (!Number.isSafeInteger(+m[2]) || +m[2] < +m[1] || +m[2] - +m[1] > 60))) {
      issues.push('知识卡登记格式错误：' + spec);
      continue;
    }
    for (let n = +m[1]; n <= +(m[2] ?? m[1]); n++) {
      if (routes.has(n)) issues.push('知识卡索引重号：' + n);
      routes.set(n, { file, title });
    }
  }
  let frozen = 0;
  for (const doc of docs) {
    const file = relative(dir, doc).replaceAll('\\', '/');
    if (file === '冻结卡片库/README.md') {
      const schema = readFileSync(doc, 'utf8').match(/^\x60{3}markdown\s*\n(.*?)^\x60{3}/msu)?.[1] ?? '';
      if (!/^### 卡 [1-9]\d*｜/mu.test(schema)) issues.push('知识卡冻结模板缺卡号');
      for (const field of ['适用赛道','冻结日期','原出处 / 授权','触发痛点','核心做法','正反对比示例']) {
        if (!schema.includes('- **' + field)) issues.push('知识卡冻结模板缺少' + field);
      }
    }
    if (basename(doc) === 'README.md' || doc === index) continue;
    const text = outsideCardExamples(readFileSync(doc, 'utf8'));
    for (const [, raw, title, body] of text.matchAll(/^ {0,3}###[ \t]+卡\s*(\d+)｜([^\r\n]+)\r?\n([\s\S]*?)(?=^ {0,3}#{1,3}\s|$(?![\s\S]))/gmu)) {
      const n = Number(raw), row = routes.get(n);
      if (seen.has(n) || row?.file !== file) issues.push('知识卡重号、漏登或错册：' + n);
      seen.add(n);
      if (file.startsWith('冻结卡片库/')) frozen++;
      if (file === '06_拉片技法.md') {
        if (!title.trim() || row?.title !== title.trim()) issues.push('知识卡标题不一致：' + n);
        const fields = new Map([...body.matchAll(/^- \*\*([^*\r\n]+)\*\*([^\r\n]*)$/gmu)]
          .map(([,key,value]) => [key, value.replace(/^[：:\s]+/u, '')]));
        for (const field of ['触发','做法','交接与验收','片例证据']) {
          if (!fields.get(field)) issues.push('知识卡 ' + n + ' 缺少' + field);
        }
        if (!/\]\([^)]+\.md#[^)]+\)/u.test(fields.get('片例证据'))) issues.push('知识卡 ' + n + ' 缺片例锚点');
      }
    }
  }
  for (const n of routes.keys()) if (!seen.has(n)) issues.push('知识卡登记无正文：' + n);
  const counts = /现役\s*(\d+)\s*张[^\r\n]*冻结赛道\s*(\d+)\s*张/u.exec(active);
  if (!counts || +counts[1] !== seen.size - frozen || +counts[2] !== frozen) issues.push('知识卡现役或冻结总数不符');
}

function readSkillTable(indexText, dirs, issues) {
  const rows = new Map();
  let fence = '', table = false, heading = false;
  for (const line of indexText.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
      continue;
    }
    if (marker) { fence = marker; table = heading = false; continue; }
    const cells = /^(?: {4}|\t)/u.test(line) ? [] : tableCells(line);
    if (heading) {
      table = cells.length === 5 && cells.every(s => /^:?-+:?$/u.test(s));
      heading = false;
      continue;
    }
    if (cells.length === 5 && cells[0] === 'Skill' && cells[1] === '版本') { heading = true; continue; }
    if (!cells.length) { table = false; continue; }
    if (!table || /^:?-+:?$/u.test(cells[0])) continue;
    const link = /^\[([^\]]+)\]\(([^/]+)\/SKILL\.md\)$/u.exec(cells[0]);
    const dir = link?.[2];
    if (!link || link[1] !== dir || !dirs.includes(dir) || rows.has(dir)) {
      issues.push('SKILL-INDEX.md 路由表重复或名称、目录不匹配: ' + cells[0]);
      continue;
    }
    if (cells.length !== 5 || cells.some(s => !s)) {
      issues.push('SKILL-INDEX.md 路由表中 ' + dir + ' 的版本、职责、触发词或排除项不完整');
    }
    rows.set(dir, cells);
  }
  return rows;
}

const PITFALL_PATH = '工作室/避坑池.md';

function checkAdditions(base, current, issues) {
  const lines = s => s.replace(/\r\n/g, '\n').split('\n');
  const before = lines(base), after = lines(current);
  const heading = before.findIndex(s => /^##\s+.*待消化记录/u.test(s));
  let end = before.findIndex((s, i) => i > heading && s.startsWith('|'));
  if (heading < 0 || end < 0) { issues.push('基线缺少待消化表'); return []; }
  while (before[end]?.startsWith('|')) end++;
  const count = after.length - before.length;
  if (count < 0 || before.some((s, i) => s !== after[i < end ? i : i+count])) {
    issues.push(PITFALL_PATH + ' 仅可向待消化表尾追加记录');
    return [];
  }
  const review = [];
  for (let i=end; i<end+count; i++) {
    const row = tableCells(after[i]);
    if (row.length !== 6 || row.some(s => !s) || !/^[1-9]\d*$/u.test(row[4]) || !Number.isSafeInteger(+row[4])) {
      issues.push(PITFALL_PATH + ' 第' + (i+1) + '行须有六个非空字段和正整数次数');
    } else if (+row[4] >= 2) review.push({ line:i+1, count:+row[4] });
  }
  return review;
}

// 仅在日常制作任务指定起始提交时使用。架构维护仍运行常规审计。
export function auditProductionChanges(root, base) {
  const issues = [];
  let review = [];
  const git = (...args) => execFileSync('git',args,{cwd:root, encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/iu.test(base || '')) {
    return {ok:false,issues:['需要制作前的完整提交 SHA'],review};
  }
  try {
    if (git('rev-parse','--show-prefix').trim() || git('cat-file','-t',base).trim() !== 'commit') throw Error();
    const paths = ['AGENTS.md','.agents/skills','工作室/资料来源/知识库',PITFALL_PATH];
    const changed = staged => git('diff','--no-renames','--name-only','-z',...(staged ? ['--cached'] : []),base,'--',...paths).split('\0');
    const staged = changed(true);
    const all = new Set([...staged,...changed(false),...git('ls-files','--others','--exclude-standard','-z','--',...paths).split('\0')]);
    for (const file of all) {
      if (!file) continue;
      if (file !== PITFALL_PATH) { issues.push('制作期间只读: ' + file); continue; }
      const before = git('show',base+':'+file);
      if (staged.includes(file)) review = checkAdditions(before,git('show',':'+file),issues);
      const abs = join(root,file);
      if (!lstatSync(abs).isFile()) throw Error();
      for (const entry of checkAdditions(before,readFileSync(abs,'utf8'),issues)) {
        if (!review.some(r => r.line === entry.line && r.count === entry.count)) review.push(entry);
      }
    }
  } catch { issues.push('无法核对制作基线或受保护文件，请在 Git 根目录检查提交与文件状态'); }
  return {ok:!issues.length, issues:[...new Set(issues)], review};
}

// 对有行号的受限读操作，只按本地枚举名核对指纹和行集，不用日志路径构造文件名。
function verifyLimitedReads(events, root, issues) {
  const hits = events.flatMap(e => [e,e?.结果]).flatMap(r => Array.isArray(r?.hits) ? r.hits : [])
    .filter(h => typeof h?.p === 'string' && Array.isArray(h.lines) && h.lines.length &&
      /(?:^|[\\/])(?:任务记录[\\/].+\.md|创作方法出处\.md)$/iu.test(h.p));
  if (!hits.length) return;
  const isDir = p => lstatSync(p,{throwIfNoEntry:false})?.isDirectory();
  const records = d => isDir(d) ? walkFiles(d).filter(f => /\.md$/iu.test(f) && lstatSync(f).isFile()) : [];
  const candidates = records(join(root,'任务记录'));
  const source = join(root,'工作室','资料来源');
  if (isDir(join(root,'工作室')) && isDir(source)) candidates.push(join(source,'创作方法出处.md'));
  const projects = join(root,'项目');
  if (isDir(projects)) for (const entry of readdirSync(projects,{withFileTypes:true})) {
    if (entry.isDirectory()) candidates.push(...records(join(projects,entry.name,'任务记录')));
  }
  const key = s => posix.normalize(s.replaceAll('\\','/')).toLowerCase();
  const names = new Map(), collected = new Map();
  for (const f of candidates) {
    for (const alias of [resolve(f),relative(root,f)]) names.set(key(alias),f);
  }
  for (const h of hits) {
    const f = names.get(key(h.p));
    if (!f) { issues.push('受限资料不在本库可核范围'); continue; }
    if (!collected.has(f)) collected.set(f,[]);
    collected.get(f).push(h);
  }
  for (const [f,rows] of collected) {
    try {
      const st = lstatSync(f);
      if (!st.isFile() || st.nlink > 1) throw Error();
      const lines = new Set(rows.flatMap(h => h.lines));
      const hash = createHash('sha256'), block = Buffer.alloc(16384);
      let line = 1, touched = false, all = true;
      const fd = openSync(f,'r');
      try {
        let n;
        while ((n = readSync(fd, block)) > 0) {
          hash.update(block.subarray(0,n));
          for (const byte of block.subarray(0,n)) {
            if (byte === 10) line++;
            else if (byte !== 13 && byte !== 32 && byte !== 9) {
              touched = true;
              if (!lines.has(line)) all = false;
            }
          }
        }
      } finally { closeSync(fd); }
      const digest = hash.digest('hex');
      if (rows.some(h => h.sha !== digest) || [...lines].some(n => n > line)) throw Error();
      if (touched && all) {
        issues.push('任务记录或创作方法出处已回传全文');
      }
    } catch { issues.push('受限资料的行号或版本无法核对'); }
  }
}

const MANUAL_SKILL = 'drama-sharpen';

function manualOnlyHeader(body, fm) {
  const header = body.split(/\r?\n---/u, 1)[0];
  return fm['disable-model-invocation'] === 'true' &&
    /^metadata:\r?\n  version: "\d+\.\d+\.\d+"[ \t]*\r?$/mu.test(header);
}

// 实读凭据只认本库五列路由。日志只提供待核的名称、行号和摘要，不能指定实际读取位置。
function registeredReadVersions(root, issues) {
  const agents = join(root, '.agents'), skills = join(agents, 'skills');
  const index = join(skills, 'SKILL-INDEX.md');
  if (![agents, skills].every(p => lstatSync(p).isDirectory())) throw Error();
  const st = lstatSync(index);
  if (!st.isFile() || st.nlink !== 1) throw Error();
  const dirs = readdirSync(skills, {withFileTypes:true}).filter(d => d.isDirectory()).map(d => d.name);
  return readSkillTable(readFileSync(index,'utf8'), dirs, issues);
}

function verifiedReads(events, root, issues) {
  verifyLimitedReads(events,root,issues);
  // 只访问受信根目录中的现役 Skill，绝不按日志提供的路径打开文件。
  const loaded = new Map();
  for (const event of events) for (const row of [event,event?.结果]) {
    if (!Array.isArray(row?.hits)) continue;
    for (const h of row.hits) {
      if (!Array.isArray(h?.lines) || !h.lines.length || typeof h.p !== 'string') continue;
      const key = posix.normalize(h.p.replaceAll('\\','/'));
      const match = /(?:^|\/)\.agents\/skills\/([^/]+)\/SKILL\.md$/iu.exec(key);
      if (!match) continue;
      const name = match[1].toLowerCase();
      const expected = '.agents/skills/'+name+'/skill.md';
      const keys = [expected,posix.join(resolve(root).replaceAll('\\','/').toLowerCase(),expected)];
      if (!keys.includes(key.toLowerCase()) || (!REQUIRED_SKILLS.includes(name) && name !== MANUAL_SKILL)) { issues.push('未登记的 Skill 实读记录'); continue; }
      if (!loaded.has(name)) loaded.set(name,[]);
      loaded.get(name).push(h);
    }
  }
  if (!loaded.size) return [];
  let routes;
  try { routes = registeredReadVersions(root, issues); }
  catch { issues.push('Skill 索引路径或文件无法核实'); return []; }
  const result = [];
  for (const [name,hits] of loaded) {
    const row = routes.get(name);
    if (!row) { issues.push('未登记的 Skill 实读记录'); continue; }
    try {
      let file = root;
      for (const segment of ['.agents','skills',name,'SKILL.md']) {
        file = join(file,segment);
        const st = lstatSync(file);
        if (segment === 'SKILL.md' ? (!st.isFile() || st.nlink !== 1) : !st.isDirectory()) throw Error();
      }
      const body = readFileSync(file,'utf8'), fm = parseFrontmatter(body);
      const hash = createHash('sha256').update(body).digest('hex');
      const lines = new Set(hits.flatMap(h => h.lines));
      const length = body.split(/\r?\n/u).length;
      if (!fm.version || fm.version !== row[1] || fm.name !== name ||
          (name === MANUAL_SKILL && !manualOnlyHeader(body, fm)) || hits.some(h => h.sha !== hash) ||
          [...lines].some(n => !Number.isSafeInteger(n) || n < 1 || n > length)) throw Error();
      result.push({name,version:fm.version,lines:lines.size});
    } catch { issues.push(name+' 实读版本、摘要或行号无法核实'); }
  }
  return issues.length ? [] : result;
}



function normalizeSentence(raw) {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_>#|\-—–·：:，,。；;、（）()「」『』【】\s]/g, '');
}

function expandBracePattern(str) {
  const m = str.match(/\{([^{}]+)\}/u);
  if (!m || !m[1].includes(',')) return [str];
  const prefix = str.slice(0, m.index);
  const suffix = str.slice(m.index + m[0].length);
  return m[1].split(',').flatMap(part => expandBracePattern(prefix + part.trim() + suffix));
}

function walkDirs(dir) {
  if (!existsSync(dir)) return [];
  const out = [dir];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...walkDirs(join(dir, entry.name)));
  }
  return out;
}

/**
 * 审计仓库内 Skill 体积、断链、重复规则、路由登记与退役隔离。
 * @param {string} rootDir 仓库根目录
 * @param {object} [opts] 体积限额覆盖项
 */
export function auditContextGovernance(rootDir = resolve('.'), opts = {}) {
  const limits = contextLimits(opts);
  const issues = [];
  const agentsPath = join(rootDir, 'AGENTS.md');
  if (existsSync(agentsPath)) {
    const agentsBytes = statSync(agentsPath).size;
    if (agentsBytes > limits.agentsMaxBytes) {
      issues.push(`AGENTS.md 超限 (${agentsBytes} B > ${limits.agentsMaxBytes} B)`);
    }
  }
  const skillsRoot = join(rootDir, '.agents', 'skills');
  if (!existsSync(skillsRoot)) {
    return { ok: false, totalBytes: 0, fileSizes: [], issues: ['缺少 .agents/skills/ 目录'], brokenLinks: [], duplicates: [] };
  }

  // 1. 体积与退役空壳防回流检查
  for (const retiredRel of RETIRED_SKILL_FILES) {
    if (existsSync(join(skillsRoot, retiredRel))) {
      issues.push(`已清理的过时/空壳 Skill 文件回流: .agents/skills/${retiredRel}`);
    }
  }

  const allSkillFiles = walkFiles(skillsRoot);
  const fileSizes = [];
  let totalBytes = 0;
  for (const abs of allSkillFiles) {
    const bytes = statSync(abs).size;
    const rel = relative(skillsRoot, abs).replace(/\\/g, '/');
    totalBytes += bytes;
    fileSizes.push({ rel, bytes });
    if (/^[^/]+\/SKILL\.md$/.test(rel) && bytes > limits.skillMaxBytes) {
      issues.push(`SKILL.md 超限 (${bytes} B > ${limits.skillMaxBytes} B): .agents/skills/${rel}`);
    }
    if (/^[^/]+\/references\/[^/]+\.md$/.test(rel) && bytes > limits.refMaxBytes) {
      issues.push(`reference 超限 (${bytes} B > ${limits.refMaxBytes} B): .agents/skills/${rel}`);
    }
    if (/^[^/]+\/assets\/[^/]+\.md$/.test(rel) && bytes > limits.assetsMaxBytes) {
      issues.push(`asset 模板超限 (${bytes} B > ${limits.assetsMaxBytes} B): .agents/skills/${rel}`);
    }
  }
  if (totalBytes > limits.totalMaxBytes) {
    issues.push(`.agents/skills/ 整树总量超限 (${totalBytes} B > ${limits.totalMaxBytes} B)`);
  }

  // 2. 路由表、新 Skill 先登记、外部隔离与仲裁规则
  const indexPath = join(skillsRoot, 'SKILL-INDEX.md');
  let indexText = '';
  if (!existsSync(indexPath)) {
    issues.push('缺少 .agents/skills/SKILL-INDEX.md');
  } else {
    indexText = readFileSync(indexPath, 'utf8');
    if (!indexText.includes('统筹定')) issues.push('SKILL-INDEX.md 缺少分镜/剪辑/审片抢活由统筹定仲裁规则');
    if (!indexText.includes('禁全文加载') || !indexText.includes('任务记录') || !indexText.includes('创作方法出处.md')) {
      issues.push('SKILL-INDEX.md 缺少大文件禁全文加载规则');
    }
    if (!indexText.includes('加载清单')) issues.push('SKILL-INDEX.md 缺少加载清单适用条件');
    if (!indexText.includes('dreamina-canvas-cli') || !indexText.includes('xyq')) {
      issues.push('SKILL-INDEX.md 缺少外部全局多媒体 Skill（dreamina-canvas-cli / xyq-*）隔离规则');
    }
  }

  const skillDirs = readdirSync(skillsRoot, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name);
  const registered = readSkillTable(indexText,skillDirs,issues);
  const skills = [];
  for (const reqSkill of REQUIRED_SKILLS) {
    if (!skillDirs.includes(reqSkill)) issues.push(`缺少现役 Skill 目录: ${reqSkill}`);
  }
  for (const dir of skillDirs) {
    const skillMdPath = join(skillsRoot, dir, 'SKILL.md');
    if (!existsSync(skillMdPath)) {
      issues.push(`Skill 目录缺少 SKILL.md: ${dir}`);
      continue;
    }
    const skillBody = readFileSync(skillMdPath, 'utf8');
    const fm = parseFrontmatter(skillBody);
    if (dir === MANUAL_SKILL && !manualOnlyHeader(skillBody, fm)) {
      issues.push('drama-sharpen 须禁自动调用并使用两空格缩进的 metadata.version');
    }
    if (!fm.name) issues.push(`${dir}/SKILL.md 缺少 frontmatter name`);
    if (!fm.version) issues.push(`${dir}/SKILL.md 缺少 frontmatter version`);
    if (fm.name && fm.name !== dir) issues.push(dir + '/SKILL.md Skill 名称与目录不符');
    const cells = registered.get(dir);
    if (!cells) {
      issues.push('未登记的新/孤立 Skill 禁止加载: ' + dir + ' 未出现在 SKILL-INDEX.md 路由表中');
    } else if (fm.version && cells[1] !== fm.version) {
      issues.push('SKILL-INDEX.md 版本号与本体不一致: ' + dir + ' (INDEX=' + cells[1] + ' vs SKILL.md=' + fm.version + ')');
    } else if (fm.name === dir && fm.version) skills.push({name:dir,version:fm.version});
  }

  // 3. OpenFilm、预算表与关键规则自洽守卫
  const openfilmMd = join(skillsRoot, 'openfilm', 'SKILL.md');
  if (existsSync(openfilmMd)) {
    const oText = readFileSync(openfilmMd, 'utf8');
    for (const kw of ['1080p', 'film.html', '工作台已确认', 'delivery.external', '纯净母版', '硬字幕版']) {
      if (!oText.includes(kw)) issues.push(`openfilm/SKILL.md 缺少必需关键词: ${kw}`);
    }
  }
  const workflowRel = '工作室/制作工作流.md';
  const workflowPath = join(rootDir, workflowRel);
  const workflowText = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : '';
  for (const kw of ['OpenFilm 剪辑工作台', '.openfilm/cache']) {
    if (!workflowText.includes(kw)) issues.push(`${workflowRel} 缺少收尾要求: ${kw}`);
  }
  const openfilmOpsRel = 'docs/工具与声画运维手册.md';
  const openfilmOpsPath = join(rootDir, openfilmOpsRel);
  const openfilmOpsText = existsSync(openfilmOpsPath) ? readFileSync(openfilmOpsPath, 'utf8') : '';
  if (!/openfilm\s+film\s+look\s+<[^>\r\n]+>\s+--full/u.test(openfilmOpsText)) {
    issues.push(`${openfilmOpsRel} 缺少带目标路径前置的 openfilm film look <mp4> --full 验收命令`);
  }

  const reviewChecklistMd = join(skillsRoot, 'jimeng-video-prompts', 'references', '改稿与送前核对.md');
  const policyPath = join(rootDir, '配置', '提示词策略.json');
  if (!existsSync(reviewChecklistMd)) issues.push('缺少 jimeng-video-prompts/references/改稿与送前核对.md');
  if (!existsSync(policyPath)) {
    issues.push('缺少 配置/提示词策略.json');
  } else {
    const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
    const ascending = arr => arr.every((x,i)=>Number.isFinite(x) && x>0 && (!i || arr[i-1]<x));
    if (!ascending([policy.创作提醒线,policy.目标长度上限,policy.本地长度上限]) ||
        !ascending([policy.语速档位字每秒?.偏快提醒,policy.语速档位字每秒?.爆窗阻断]) ||
        ![policy.短镜推荐甜区,policy.长镜推荐甜区].every(arr=>Array.isArray(arr)&&arr.length===2&&ascending(arr)) ||
        !['画内开口','画外与OS','闭口心声连写'].every(k=>ascending([policy.对白气口上限?.[k]]))) {
      issues.push('提示词策略.json 缺少有效的预算、气口或语速档位');
    }
    for (const file of [reviewChecklistMd,join(skillsRoot,'comic-studio','SKILL.md')]) {
      if (!existsSync(file)) continue;
      const text = readFileSync(file,'utf8');
      const connected = [...text.matchAll(/\]\(([^()\s]*配置\/提示词策略\.json)\)/gu)]
        .some(m=>resolve(dirname(file),m[1])===resolve(policyPath));
      if (!connected) issues.push(relative(skillsRoot,file).replaceAll('\\','/')+' 应引用唯一的提示词策略.json');
      if (/甜区.{0,10}\d|(?:画内|画外|连写).{0,16}≤\s*\d+\s*字|\d+\s*字\s*\/\s*秒|\d{4}\D{0,4}(?:字|字符).{0,5}(?:提醒|硬限|预警|阻断)/u.test(text)) {
        issues.push(relative(skillsRoot,file).replaceAll('\\','/')+' 重复维护提示词数值，请只引用统一策略');
      }
    }
    for (const p of checkWebHelperThresholds(rootDir, policy)) issues.push(p);
  }

  // 3b. 2026 反自我阉割门禁：现役 Skill、网页盲审助手与外置资料卡严禁写入“禁低俗擦边/禁性感/禁暴力”等宽泛道德词
  const antiCensorDocs = [
    ...allSkillFiles.filter(p => p.endsWith('.md')),
    ...walkFiles(join(rootDir, '工作室', '源码', '红队网页桥', 'prompts')).filter(p => p.endsWith('.md')),
    ...walkFiles(join(rootDir, '工作室', '资料来源')).filter(p => {
      if (!p.endsWith('.md')) return false;
      const rel = relative(rootDir, p).replace(/\\/g, '/');
      return !rel.includes('/已退役/') && !rel.endsWith('创作方法出处.md');
    }),
  ];
  for (const absRuleDoc of antiCensorDocs) {
    const cleanRuleBody = readFileSync(absRuleDoc, 'utf8').replace(/`{3,}[\s\S]*?`{3,}/gu, '');
    const moralHits = scanAbstractMoralCensorship(cleanRuleBody);
    if (moralHits.length > 0) {
      const relRule = relative(rootDir, absRuleDoc).replace(/\\/g, '/');
      issues.push(`反自我阉割门禁拦截 (${relRule}) 含宽泛道德禁令词: ${moralHits.join('、')}`);
    }
  }

  for (const nested of findNestedAgentsFiles(rootDir)) {
    issues.push(`存在未纳入治理的嵌套 AGENTS.md（目录约定请并入剧目补充或视觉取用文档）: ${nested}`);
  }

  const routingMdPath = join(rootDir, '配置', '模型路由策略.md');
  if (existsSync(routingMdPath)) {
    const rText = readFileSync(routingMdPath, 'utf8');
    const bansHydrogenReview = /gemini-4-hydrogen[^\n]*严禁[^\n]*成片审片|严禁[^\n]*成片审片[^\n]*gemini-4-hydrogen|停用[^\n]*gemini-4-hydrogen/iu.test(rText);
    const multimodalLine = rText.split(/\r?\n/).find(l => l.includes('多模态硬禁令')) || '';
    if (bansHydrogenReview && /Hydrogen/i.test(multimodalLine)) {
      issues.push('模型路由策略.md 规则自相矛盾：已禁止 Hydrogen 用于审片，但多模态硬禁令行仍将其列为审看可用模型');
    }
  }

  // 4. 废弃/外部冲突 Skill 防回流核查 & 现役同步门禁核查
  for (const bannedSkill of ['comic-capcut-post', 'dreamina-canvas-cli', 'blender-mcp', 'comic-audio', 'comic-rights-release', 'comic-production']) {
    if (existsSync(join(skillsRoot, bannedSkill))) {
      issues.push(`已合并或禁载 Skill 仍在 .agents/skills/ 中: ${bannedSkill}`);
    }
  }
  if (!existsSync(join(rootDir, '工作室', '源码', '同步检查.mjs'))) {
    issues.push('缺少现役四端同步门禁脚本: 工作室/源码/同步检查.mjs');
  }
  if (existsSync(join(rootDir, '工作室', '源码', 'verify_all_final.js'))) {
    issues.push('已退役快照脚本 verify_all_final.js 仍留在 工作室/源码/ 中');
  }

  const recordsDir = join(rootDir, '任务记录');
  const activeRecords = existsSync(recordsDir)
    ? readdirSync(recordsDir, { withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith('.md'))
      .map(e => join(recordsDir, e.name))
    : [];
  const includeProjects = opts.includeProjects ?? true;
  const projectsDir = join(rootDir, '项目');
  const projectActiveRecords = includeProjects && existsSync(projectsDir)
    ? readdirSync(projectsDir, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .flatMap(e => {
        const projRecDir = join(projectsDir, e.name, '任务记录');
        if (!existsSync(projRecDir)) return [];
        return readdirSync(projRecDir, { withFileTypes: true })
          .filter(f => f.isFile() && f.name.endsWith('.md'))
          .map(f => join(projRecDir, f.name));
      })
    : [];
  for (const recAbs of [...activeRecords, ...projectActiveRecords]) {
    const recBytes = statSync(recAbs).size;
    if (recBytes > limits.recordMaxBytes) {
      const relRec = relative(rootDir, recAbs).replace(/\\/g, '/');
      issues.push(`任务记录超限 (${recBytes} B > ${limits.recordMaxBytes} B，须拆索引归档): ${relRec}`);
    }
  }

  // 6. 零断链 & 锚点完整性检查（含现役治理文档、配置/*.md、模板/示例、docs、任务记录与全部项目目录）
  const brokenLinks = [];
  const listMdInDir = dir => (
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isFile() && e.name.endsWith('.md'))
        .map(e => join(dir, e.name))
      : []
  );
  const configDocs = listMdInDir(join(rootDir, '配置'));
  const sourceDocsDir = join(rootDir, '工作室', '资料来源');
  const knowledgeDir = join(sourceDocsDir, '知识库');
  const sourceDocs = walkFiles(sourceDocsDir).filter(p => p.endsWith('.md') && lstatSync(p).isFile());
  const knowledgeDocs = sourceDocs.filter(p => !relative(knowledgeDir, p).startsWith('..'));
  if (existsSync(knowledgeDir)) auditCardIndex(knowledgeDir, knowledgeDocs, issues);
  const openFilmCardFile = join(rootDir, OPENFILM_CARD_SOURCE);
  if (existsSync(knowledgeDir) && !existsSync(openFilmCardFile)) issues.push('OpenFilm 知识卡文件缺失');
  if (existsSync(openFilmCardFile)) {
    const cards = parseOpenFilmCards(readFileSync(openFilmCardFile, 'utf8'));
    if (cards.length !== 5 || cards.some(({ id }, index) => id !== index + 54)) {
      issues.push('OpenFilm 知识卡缺失、重复或顺序错误（需要卡 54–58）。');
    }
    for (const { id, body } of cards) {
      const length = [...body].length;
      if (length < 1 || length > 300) issues.push(`OpenFilm 卡 ${id} 正文 ${length} 字符（须为 1–300）。`);
    }
  }
  const docsFiles = listMdInDir(join(rootDir, 'docs'));
  const templateDocs = listMdInDir(join(rootDir, '工作室', '模板'));
  const exampleDocs = walkFiles(join(rootDir, '工作室', '示例')).filter(p => p.endsWith('.md'));
  const projectActiveDocs = includeProjects && existsSync(projectsDir)
    ? readdirSync(projectsDir, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .flatMap(e => {
        const projRoot = join(projectsDir, e.name);
        const activeScripts = walkFiles(join(projRoot, '制作资料', '剧本'))
          .filter(p => p.endsWith('.md'))
          .filter(p => {
            const rel = relative(join(projRoot, '制作资料', '剧本'), p).replace(/\\/g, '/');
            return !/(?:^|\/)历史归档\//u.test(rel);
          });
        return [
          join(projRoot, 'README.md'),
          ...listMdInDir(join(projRoot, '文档')),
          ...listMdInDir(join(projRoot, '制作资料')),
          ...listMdInDir(join(projRoot, '制作资料', '剧情与设定')),
          ...listMdInDir(join(projRoot, '制作资料', '剧情与设定', '角色')),
          ...listMdInDir(join(projRoot, '制作资料', '视觉底座')),
          ...listMdInDir(join(projRoot, '制作资料', '界面与特效')),
          ...listMdInDir(join(projRoot, '制作资料', '预告')),
          ...listMdInDir(join(projRoot, '制作资料', '声音')),
          ...walkFiles(join(projRoot, '交付', 'OpenFilm工程')).filter(p => p.endsWith('.md')),
          ...activeScripts,
        ].filter(p => existsSync(p));
      })
    : [];

  const toonflowActiveDocs = [];
  if (includeProjects && existsSync(projectsDir)) {
    for (const projEntry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!projEntry.isDirectory()) continue;
      const prepDir = join(projectsDir, projEntry.name, '生产过程', '制作准备');
      if (!existsSync(prepDir)) continue;
      for (const prepSub of readdirSync(prepDir, { withFileTypes: true })) {
        if (!prepSub.isDirectory() || !/toonflow/iu.test(prepSub.name)) continue;
        const tfDir = join(prepDir, prepSub.name);
        toonflowActiveDocs.push(...listMdInDir(tfDir));
        for (const jsonAbs of walkFiles(tfDir).filter(p => p.endsWith('.json'))) {
          const relTf = relative(tfDir, jsonAbs).replace(/\\/g, '/');
          if (relTf.startsWith('已完结画布/')) continue;
          let canvas;
          try { canvas = JSON.parse(readFileSync(jsonAbs, 'utf8')); } catch { continue; }
          if (!canvas || canvas.toonflowCanvas !== true || !Array.isArray(canvas.nodes)) continue;
          for (const node of canvas.nodes) {
            const tp = node?.data?.textPath;
            if (typeof tp === 'string' && tp && !/^(https?:|data:|blob:)/iu.test(tp)) {
              const tpAbs = resolve(tfDir, tp);
              if (existsSync(tpAbs) && tpAbs.endsWith('.md')) toonflowActiveDocs.push(tpAbs);
            }
          }
        }
      }
    }
  }

  const docCandidates = [...new Set([
    ...allSkillFiles.filter(p => p.endsWith('.md')),
    join(rootDir, 'AGENTS.md'),
    join(rootDir, 'README.md'),
    join(rootDir, 'SCOPE.md'),
    join(rootDir, '工作室', '制作工作流.md'),
    join(rootDir, '工作室', '避坑池.md'),
    join(rootDir, '工作室', '入口', '使用.md'),
    ...configDocs,
    ...sourceDocs,
    ...docsFiles,
    ...templateDocs,
    ...exampleDocs,
    ...projectActiveDocs,
    ...toonflowActiveDocs,
  ])].filter(p => existsSync(p));

  const anchorCache = new Map();
  const getAnchors = absPath => {
    if (!anchorCache.has(absPath)) {
      anchorCache.set(absPath, extractMarkdownAnchors(readFileSync(absPath, 'utf8')));
    }
    return anchorCache.get(absPath);
  };
  const lineCountCache = new Map();
  const getLineCount = absPath => {
    if (!lineCountCache.has(absPath)) {
      try {
        const raw = readFileSync(absPath, 'utf8');
        const count = raw.length === 0 ? 0 : raw.replace(/\r?\n$/u, '').split(/\r?\n/u).length;
        lineCountCache.set(absPath, count);
      } catch {
        lineCountCache.set(absPath, 0);
      }
    }
    return lineCountCache.get(absPath);
  };

  for (const absDoc of docCandidates) {
    const rawDocText = readFileSync(absDoc, 'utf8');
    const docText = rawDocText
      .replace(/`{3,}[\s\S]*?`{3,}/gu, '')
      .replace(/`[^`\r\n]+`/gu, '');
    const relDoc = relative(rootDir, absDoc).replace(/\\/g, '/');
    const isRetired = relDoc.includes('已退役/');
    for (const m of docText.matchAll(/\[[^\]]+\]\(<([^>]+)>\)|\[[^\]]+\]\(((?:[^()\s]|\([^()]*\))+)\)/gu)) {
      const target = (m[1] ?? m[2]).trim();
      if (/^(https?:|mailto:|conversation:|codex:)/i.test(target)) continue;
      if (!isRetired && /(输入方式与成稿\.md|母版与视角\.md|GPT-6\.2可视化剧本\.md|提示词预算表\.md|体积核对与回片反查\.md|节点读回与交接核对\.md|生图纹理与局部返修\.md|转绘多视图与拼板\.md|角色服化道设计\.md|参考选择与阶段连续\.md)/.test(target)) {
        brokenLinks.push(`现役文档仍指向已清理/已合并旧名 (${relDoc} -> ${target})`);
      }
      if (!isRetired && /comic-capcut-post|comic-production/.test(target)) {
        brokenLinks.push(`现役文档仍链接已退役目录 (${relDoc} -> ${target})`);
      }
      const hashIdx = target.indexOf('#');
      const filePartRaw = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
      const anchorPart = hashIdx >= 0 ? target.slice(hashIdx + 1) : '';
      let targetFile;
      if (!filePartRaw) {
        targetFile = resolve(absDoc);
      } else if (/^file:\/\//i.test(filePartRaw)) {
        try {
          targetFile = fileURLToPath(filePartRaw);
        } catch {
          brokenLinks.push(`无效 file:// 链接 (${relDoc} -> ${target})`);
          continue;
        }
        const normRoot = resolve(rootDir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const normTarget = resolve(targetFile).replace(/\\/g, '/').toLowerCase();
        const alreadyInsideRoot = normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
        const canonicalMatch = !alreadyInsideRoot && targetFile.match(/^[a-z]:[\\/]+纸间剧场Studio(?:[\\/](.*))?$/iu);
        if (canonicalMatch) {
          targetFile = canonicalMatch[1] ? resolve(rootDir, canonicalMatch[1]) : resolve(rootDir);
        }
      } else {
        let decoded = filePartRaw;
        try { decoded = decodeURIComponent(filePartRaw); } catch { /* keep raw */ }
        if (/^[a-z]:[\\/]/iu.test(decoded)) {
          targetFile = resolve(decoded);
          const normRoot = resolve(rootDir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
          const normTarget = targetFile.replace(/\\/g, '/').toLowerCase();
          const alreadyInsideRoot = normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
          const canonicalMatch = !alreadyInsideRoot && decoded.match(/^[a-z]:[\\/]+纸间剧场Studio(?:[\\/](.*))?$/iu);
          if (canonicalMatch) {
            targetFile = canonicalMatch[1] ? resolve(rootDir, canonicalMatch[1]) : resolve(rootDir);
          }
        } else {
          targetFile = resolve(dirname(absDoc), decoded);
        }
      }
      if (!existsSync(targetFile)) {
        const relTarget = relative(rootDir, targetFile).replace(/\\/g, '/');
        const relParts = relTarget.split('/').filter(Boolean);
        const topDir = relParts[0];
        if (!relTarget.startsWith('..') && GITIGNORED_TOP_DIRS.has(topDir)) {
          const topAbs = join(rootDir, topDir);
          const topAbsentOrEmpty = !existsSync(topAbs) || readdirSync(topAbs).length === 0;
          const REPO_TOP_DIRS = new Set(['工作室', 'docs', '.agents', '配置', '已退役']);
          const looksLikeMissingParentDir = topDir === '项目' && relParts.length >= 2 && REPO_TOP_DIRS.has(relParts[1]);
          const projAbsent = topDir === '项目' && relParts.length >= 2 && !looksLikeMissingParentDir && !existsSync(join(topAbs, relParts[1]));
          if (topAbsentOrEmpty || projAbsent) continue;
        }
        brokenLinks.push(`目标文件不存在 (${relDoc} -> ${target})`);
      } else if (anchorPart) {
        const lineMatch = /^L(\d+)(?:-L?(\d+))?$/u.exec(anchorPart);
        if (lineMatch) {
          const start = Number(lineMatch[1]);
          const end = lineMatch[2] !== undefined ? Number(lineMatch[2]) : start;
          const totalLines = getLineCount(targetFile);
          if (!(start >= 1 && end >= start && end <= totalLines)) {
            brokenLinks.push(`目标行号锚点失效 (${relDoc} -> ${target}，有效行范围 1..${totalLines})`);
          }
          continue;
        }
        if (targetFile.endsWith('.md')) {
          let want = anchorPart.toLowerCase();
          try { want = decodeURIComponent(anchorPart).toLowerCase(); } catch { /* keep raw */ }
          if (!getAnchors(targetFile).has(want)) {
            brokenLinks.push(`目标锚点失效 (${relDoc} -> ${target})`);
          }
        }
      }
    }
  }
  for (const bl of brokenLinks) issues.push(bl);

  // 7. 跨文件重复规则检测
  const seenSentences = new Map();
  const duplicates = [];
  const dupScanFiles = [...new Set([
    ...allSkillFiles.filter(p => p.endsWith('.md')),
    join(rootDir, 'AGENTS.md'),
    join(rootDir, '工作室', '制作工作流.md'),
    join(rootDir, '配置', '模型路由策略.md'),
    join(rootDir, 'docs', '新剧接入指南.md'),
    join(rootDir, 'docs', '1080p-upscale-spec.md'),
    join(rootDir, 'docs', '工具与声画运维手册.md'),
    ...templateDocs,
    ...sourceDocs,
  ])].filter(p => existsSync(p));

  const filmGuide = join(sourceDocsDir, '电影视听分册', '05_后期剪辑与声画精修实战手册.md');
  const manual = new Set(), excerpts = new Set();
  for (const abs of dupScanFiles) {
    const rel = relative(rootDir, abs).replace(/\\/g, '/');
    const body = outsideCardExamples(readFileSync(abs, 'utf8').replace(/^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/u, ''));
    for (const rawLine of body.split(/\r?\n/)) {
      if (/^#{1,6}\s|^`{3,}|^\|[\s-:|]+\|$/.test(rawLine.trim())) continue;
      for (const piece of rawLine.split(/[。！？；;\n]/)) {
        const norm = normalizeSentence(piece);
        if (norm.length < limits.dupMinLen) continue;
        const chars = [...norm];
        if (chars.length < limits.dupMinLen) continue;
        if ((abs === filmGuide || abs === openFilmCardFile) && limits.dupMinLen > 0) {
          const bucket = abs === filmGuide ? manual : excerpts;
          for (let i = 0; i + limits.dupMinLen <= chars.length; i++) bucket.add(chars.slice(i, i + limits.dupMinLen).join(''));
        }
        if (!seenSentences.has(norm)) {
          seenSentences.set(norm, { rel, raw: piece.trim() });
        } else {
          const first = seenSentences.get(norm);
          if (first.rel !== rel) {
            duplicates.push(`跨文件重复规则 (${first.rel} <-> ${rel}): ${piece.trim().slice(0, 48)}`);
          }
        }
      }
    }
  }
  if (existsSync(filmGuide) && existsSync(openFilmCardFile)) {
    for (const fragment of excerpts) if (manual.has(fragment)) {
      if (!duplicates.some(d => d.includes(basename(filmGuide)) && d.includes(basename(openFilmCardFile)))) {
        duplicates.push('后期知识卡与手册存在连续 ' + limits.dupMinLen + ' 个相同字符');
      }
      break;
    }
  }
  for (const d of duplicates) issues.push(d);

  // 8. Toonflow 预览画布零漏挂与活动说明卡旧工程残留门禁
  if (includeProjects && existsSync(projectsDir)) {
    const openFilmRefRe = /OpenFilm工程[\\/]([^\s`"'()>\]]+)/gu;
    const mediaExtRe = /\.(mp4|mov|mkv|webm|wav|mp3|m4a|flac|ogg)$/iu;
    for (const projEntry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!projEntry.isDirectory()) continue;
      const projRoot = join(projectsDir, projEntry.name);
      const prepDir = join(projRoot, '生产过程', '制作准备');
      if (!existsSync(prepDir)) continue;
      const openFilmRoot = join(projRoot, '交付', 'OpenFilm工程');
      const hasOpenFilmRoot = existsSync(openFilmRoot);

      for (const prepSub of readdirSync(prepDir, { withFileTypes: true })) {
        if (!prepSub.isDirectory() || !/toonflow/iu.test(prepSub.name)) continue;
        const tfDir = join(prepDir, prepSub.name);
        const relProjTf = relative(rootDir, tfDir).replace(/\\/g, '/');
        const scannedTextPaths = new Set();

        for (const jsonAbs of walkFiles(tfDir).filter(p => p.endsWith('.json'))) {
          const relTf = relative(tfDir, jsonAbs).replace(/\\/g, '/');
          if (relTf.startsWith('已完结画布/')) continue;
          let canvas;
          try {
            canvas = JSON.parse(readFileSync(jsonAbs, 'utf8'));
          } catch {
            issues.push(`Toonflow JSON 文件语法损坏 (${relProjTf}/${relTf})`);
            continue;
          }
          if (!canvas || canvas.toonflowCanvas !== true || !Array.isArray(canvas.nodes)) continue;

          for (const node of canvas.nodes) {
            const tp = node?.data?.textPath;
            if (typeof tp === 'string' && tp && !/^(https?:|data:|blob:)/iu.test(tp)) {
              const tpAbs = resolve(tfDir, tp);
              if (!existsSync(tpAbs)) {
                issues.push(`Toonflow 活动画布文本节点缺失 (${relProjTf}/${relTf} -> ${tp})`);
              } else if (hasOpenFilmRoot && !scannedTextPaths.has(tpAbs)) {
                scannedTextPaths.add(tpAbs);
                const rawMd = readFileSync(tpAbs, 'utf8');
                for (const m of rawMd.matchAll(openFilmRefRe)) {
                  let decodedSeg = m[1];
                  try { decodedSeg = decodeURIComponent(m[1]); } catch { /* keep raw */ }
                  const rawSeg = decodedSeg.replace(/[.,;，。；]+$/u, '').split(/[\\/]/)[0];
                  if (!rawSeg || rawSeg.includes('*') || rawSeg.includes('<') || /^\{[^{},]+\}$/u.test(rawSeg)) continue;
                  for (const seg of expandBracePattern(rawSeg)) {
                    if (!existsSync(join(openFilmRoot, seg))) {
                      issues.push(`Toonflow 活动说明卡仍引用不存在的 OpenFilm 工程 (${relProjTf}/${tp} -> OpenFilm工程/${seg})`);
                    }
                  }
                }
              }
            }
            for (const outItem of Object.values(node?.data?.outputs || {})) {
              const u = outItem?.value?.url;
              if (typeof u === 'string' && u && !/^(https?:|data:|blob:)/iu.test(u)) {
                if (!existsSync(resolve(tfDir, u))) {
                  issues.push(`Toonflow 活动画布节点挂载文件缺失 (${relProjTf}/${relTf} -> ${u})`);
                }
              }
            }
          }
        }

        for (const mediaDir of walkDirs(tfDir)) {
          const relDirInTf = relative(tfDir, mediaDir).replace(/\\/g, '/');
          if (isIgnoredPreviewSubdir(relDirInTf)) continue;
          const entries = readdirSync(mediaDir, { withFileTypes: true });
          const mediaFiles = entries.filter(e => e.isFile() && mediaExtRe.test(e.name)).map(e => e.name);
          if (mediaFiles.length === 0) continue;
          const previewJsons = entries.filter(e => e.isFile() && /^00.*\.json$/u.test(e.name)).map(e => join(mediaDir, e.name));
          const relMediaDir = relative(rootDir, mediaDir).replace(/\\/g, '/');
          if (previewJsons.length === 0) {
            issues.push(`Toonflow 媒体目录缺少 00*.json 预览画布 (${relMediaDir}, 共 ${mediaFiles.length} 个媒体文件)`);
            continue;
          }
          const normMountKey = s => (process.platform === 'win32' ? s.toLowerCase() : s);
          const mounted = new Set();
          for (const pj of previewJsons) {
            try {
              const pjObj = JSON.parse(readFileSync(pj, 'utf8'));
              for (const node of (pjObj?.nodes || [])) {
                for (const outItem of Object.values(node?.data?.outputs || {})) {
                  const vals = Array.isArray(outItem?.value) ? outItem.value : (outItem?.value ? [outItem.value] : []);
                  for (const val of vals) {
                    const u = val?.url;
                    if (typeof u === 'string' && u) {
                      mounted.add(normMountKey(relative(tfDir, resolve(tfDir, u)).replace(/\\/g, '/')));
                    }
                  }
                }
              }
            } catch { /* reported in JSON syntax check above */ }
          }
          for (const mf of mediaFiles) {
            const relMf = relative(tfDir, join(mediaDir, mf)).replace(/\\/g, '/');
            if (!mounted.has(normMountKey(relMf))) {
              issues.push(`Toonflow 媒体文件未挂载到目录 00 预览画布 (${relProjTf}/${relMf})`);
            }
          }
        }
      }
      issues.push(...auditProjectAssetParity(projRoot, rootDir));
    }
  }

  return {
    ok: issues.length === 0,
    totalBytes,
    readCoverage: '未知，库存体积不能证明实读，提供本次 --读取记录 核对',
    fileSizes,
    skills,
    brokenLinks,
    duplicates,
    issues,
  };
}

/**
 * C5 收尾资产孤岛扫描：
 * 1) 生产过程/回片素材/* 下的视频必须已归队至 Toonflow工作区/02_回片/；
 * 2) 03_资产/分集关键帧/*\/终版2K首帧/*.{png,jpg} 与 03_资产/UI与HUD/UI_*.png 须已被 SQLite 某条已采用 MEDIA 快照冻结收录。
 */
export function auditProjectAssetParity(projDir, rootDir = projDir) {
  const issues = [];
  const normKey = s => (process.platform === 'win32' ? String(s).toLowerCase() : String(s));
  const tfDir = join(projDir, '生产过程', '制作准备', 'Toonflow工作区');
  const videoExtRe = /\.(mp4|mov|mkv|webm)$/iu;
  const imgExtRe = /\.(png|jpe?g)$/iu;

  const rawClipsRoot = join(projDir, '生产过程', '回片素材');
  const archivedClipsRoot = join(tfDir, '02_回片');
  if (existsSync(rawClipsRoot)) {
    const archived = new Map();
    for (const f of existsSync(archivedClipsRoot) ? walkFiles(archivedClipsRoot) : []) {
      if (!videoExtRe.test(f)) continue;
      const name = normKey(basename(f));
      if (!archived.has(name)) archived.set(name, []);
      archived.get(name).push(f);
    }
    for (const f of walkFiles(rawClipsRoot)) {
      if (!videoExtRe.test(f)) continue;
      const copies = archived.get(normKey(basename(f))) ?? [];
      const rel = relative(rootDir, f).replaceAll('\\', '/');
      if (!copies.length) issues.push('收尾资产孤岛C5: ' + rel + ' 尚未归入 Toonflow工作区/02_回片/ 建预览');
      else {
        const source = 文件摘要(f).sha256;
        if (copies.some(candidate => 文件摘要(candidate).sha256 !== source)) {
          issues.push('收尾资产异源C5: ' + rel + ' 存在同名不同内容，按来源和摘要核对');
        }
      }
    }
  }

  const dbPath = join(projDir, '项目数据库.sqlite');
  const check = [];
  const kfRoot = join(tfDir, '03_资产', '分集关键帧');
  const uiRoot = join(tfDir, '03_资产', 'UI与HUD');
  if (existsSync(kfRoot)) for (const d of walkDirs(kfRoot)) {
    if (basename(d) !== '终版2K首帧') continue;
    for (const e of readdirSync(d, { withFileTypes:true })) if (e.isFile() && imgExtRe.test(e.name)) check.push(join(d,e.name));
  }
  if (existsSync(uiRoot)) for (const e of readdirSync(uiRoot, { withFileTypes:true })) {
    if (e.isFile() && /^UI_.*\.png$/iu.test(e.name)) check.push(join(uiRoot,e.name));
  }
  if (check.length) {
    const wanted = new Set(check.map(f => normKey(basename(f))));
    const verified = new Map();
    let db;
    try {
      if (!existsSync(dbPath) || !lstatSync(dbPath).isFile()) throw Error('无项目库');
      if (['-journal','-wal'].some(s => lstatSync(dbPath+s,{throwIfNoEntry:false})?.size)) throw Error('有未合并写入，不能安全读取静态库');
      db = new DatabaseSync(pathToFileURL(dbPath).href+'?immutable=1', { readOnly:true });
      db.exec('PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF;');
      const rows = db.prepare("SELECT a.编号 AS id, c.版本号 AS ver, v.清单 AS manifest FROM 采用 c JOIN 资产 a ON a.编号=c.资产编号 LEFT JOIN 版本 v ON v.资产编号=c.资产编号 AND v.版本号=c.版本号 WHERE a.类型='MEDIA'").all();
      for (const row of rows) {
        const base = 本地路径(projDir, '冻结快照/'+row.id+'/'+row.ver+'/'+SHA(row.manifest));
        const files = JSON.parse(row.manifest);
        const doc = 本地路径(base,'asset.json');
        if (文件摘要(doc).sha256 !== files['asset.json']?.sha256) throw Error(row.id + ' 采用正文摘要不符');
        const attachments = JSON.parse(readFileSync(doc,'utf8').replace(/^\uFEFF/u,''))?.data?.附件列表 ?? [];
        for (const [rel, entry] of Object.entries(files)) {
          if (!imgExtRe.test(rel)) continue;
          const names = [basename(rel), ...attachments.filter(a => a.文件 === rel && a.工作区路径).map(a => basename(a.工作区路径))];
          for (const name of names.map(normKey).filter(n => wanted.has(n))) {
            if (文件摘要(本地路径(base,rel)).sha256 !== entry.sha256) throw Error(row.id + ' 采用图片已变化');
            if (!verified.has(name)) verified.set(name,new Set());
            verified.get(name).add(entry.sha256);
          }
        }
      }
      for (const f of check) {
        if (!verified.get(normKey(basename(f)))?.has(文件摘要(f).sha256)) {
          issues.push('收尾资产孤岛C5: ' + relative(rootDir,f).replaceAll('\\','/') + ' 未找到同名、同摘要的已采用 MEDIA 冻结附件');
        }
      }
    } catch (e) { issues.push('收尾资产待核C5: ' + relative(rootDir,projDir) + ' ' + e.message); }
    finally { db?.close(); }
  }

  // C6: 已定稿归档剧集的 STATE-* 集末结余不得仍滞留「在制/待终剪/待落盘/待重拍」防下集吃书
  const finalDir = join(projDir, '交付', '定稿成片');
  const finalizedEps = new Set();
  let newestFinalMp4Mtime = 0;
  if (existsSync(finalDir)) {
    const cleanEps = new Set();
    const subEps = new Set();
    for (const e of readdirSync(finalDir, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.mp4')) continue;
      const {mtimeMs, size} = statSync(join(finalDir, e.name));
      if (mtimeMs > newestFinalMp4Mtime) newestFinalMp4Mtime = mtimeMs;
      if (/预告|预览|样片|草稿|占位/u.test(e.name)) continue;
      const epNum = parseEpisodeNumber(e.name);
      if (!epNum || !size) continue;
      const { isCleanMaster, isSubMaster } = classifyReleaseMaster(basename(e.name, '.mp4'));
      if (isCleanMaster) cleanEps.add(epNum);
      else if (isSubMaster) subEps.add(epNum);
    }
    for (const ep of cleanEps) if (subEps.has(ep)) finalizedEps.add(ep);
  }
  // 只核对明确的集级完片声明，不据剧情正文、剧本定稿或普通状态行推断完成。
  const checkCompletion = (lines, source) => {
    for (const raw of lines) {
      const line = raw.replace(/[*_\x60]/gu, '').replace(/^[\s#+|-]+/u, '');
      const heading = line.match(/^(?:正剧)?(?:新\s*)?(?:第\s*[零〇一二三四五六七八九十百两\d]+\s*集|EP\s*\d+)/iu);
      if (!heading) continue;
      const status = line.slice(heading[0].length).trim().replace(/^\d+(?:\.\d+)+/u, '');
      if (!/^[（(:：|·\s-]*(?:1080p\s*)?(?:成片)?(?:正式定稿|已定稿|已完成|已完结)\s*(?:$|[）)|，。；])/iu.test(status)) continue;
      const ep = parseEpisodeNumber(heading[0]);
      if (ep && !finalizedEps.has(ep)) issues.push('收尾状态抢跑C6: ' + source + ' 第 ' + ep + ' 集已标完成，但未见定稿纯净母版和字幕版齐套');
    }
  };
  const readme = join(projDir, 'README.md');
  if (existsSync(readme)) checkCompletion(readFileSync(readme, 'utf8').split(/\r?\n/), relative(rootDir, readme));
  const settingDir = join(projDir, '制作资料', '剧情与设定');
  if (existsSync(settingDir)) {
    for (const e of readdirSync(settingDir, { withFileTypes: true })) {
      if (!e.isFile() || !/^STATE-.*\.md$/iu.test(e.name)) continue;
      const stateAbs = join(settingDir, e.name);
      const stateRel = relative(rootDir, stateAbs).replace(/\\/g, '/');
      const lines = readFileSync(stateAbs, 'utf8').split(/\r?\n/);
      checkCompletion(lines.filter(line => /^\s*\|/u.test(line)), stateRel);
      for (const epNum of finalizedEps) {
        const epRowRe = new RegExp(`^\\|\\s*\\*\\*[^|]*第\\s*${epNum}\\s*集`, 'u');
        const row = lines.find(l => epRowRe.test(l));
        if (row && /(?:在制待终剪|待落盘盲审|待终剪|待重拍)/u.test(row)) {
          issues.push(`收尾状态滞后C6: ${stateRel} 中第 ${epNum} 集已归档正式双母版但仍标为在制/待终剪，易致下集备稿吃书`);
        }
      }
    }
  }

  // C7: 存在验收看板生成器时，HTML 看板不得早于最新定稿成片超过 60s
  const boardDir = join(projDir, '文档', '验收看板');
  if (newestFinalMp4Mtime > 0 && existsSync(boardDir) && existsSync(join(boardDir, '生成验收看板.mjs'))) {
    let foundBoard = false;
    for (const e of readdirSync(boardDir, { withFileTypes: true })) {
      if (!e.isFile() || !/验收看板\.html$/iu.test(e.name)) continue;
      const htmlAbs = join(boardDir, e.name);
      const boardStat = statSync(htmlAbs);
      if (!boardStat.size) continue;
      foundBoard = true;
      const htmlMtime = boardStat.mtimeMs;
      if (newestFinalMp4Mtime - htmlMtime > 60_000) {
        const rel = relative(rootDir, htmlAbs).replace(/\\/g, '/');
        issues.push(`收尾看板滞后C7: ${rel} 早于最新定稿成片，请更新并重跑 生成验收看板.mjs`);
      }
    }
    if (!foundBoard) issues.push('收尾看板缺失C7: ' + relative(rootDir,boardDir) + ' 有生成器但未见有效验收看板 HTML');
  }
  return issues;
}

// 一次任务一份记录。只统计工具确认返回的行和备稿、备镜包的实取卡号，不按路径读文件。
export function auditReadTrace(events, root) {
  const issues = [], files = new Map(), cards = new Set();
  if (!events.length) issues.push('无读取或出包记录');
  const inspect = (data, fail) => {
    if (!data || typeof data !== 'object') { fail('无效记录'); return; }
    const summary = typeof data.输出文件 === 'string' && data.输出文件.trim() &&
      (Array.isArray(data.目标章节) || (typeof data.剧本路径 === 'string' && Array.isArray(data.场次拆解)));
    if (Array.isArray(data.hits)) {
      for (const hit of data.hits) {
        if (typeof hit?.p !== 'string' || !hit.p.trim() || !Array.isArray(hit.lines)
          || !hit.lines.every(line => Number.isSafeInteger(line) && line > 0)) {
          fail('无效路径或行号');
          continue;
        }
        if (!hit.lines.length) continue;
        const key = posix.normalize(hit.p.replaceAll('\\','/'));
        if (/(?:^|\/)知识库\/.+\.md$/iu.test(key)) fail('知识库正文须通过备稿包或备镜包取卡');
        if (!files.has(key)) files.set(key, new Set());
        for (const line of hit.lines) files.get(key).add(line);
      }
    } else if ('hits' in data || !(summary || '命中知识卡' in data || typeof data.备稿正文 === 'string' || typeof data.备镜包正文 === 'string')) {
      fail('缺少读取命中或出包结果');
    }
    if ('命中知识卡' in data) {
      if (!Array.isArray(data.命中知识卡)) { fail('命中知识卡须为数组'); return; }
      for (const label of data.命中知识卡) {
        const n = typeof label === 'string' && /^卡\s*(\d+)$/u.exec(label);
        if (!n || !Number.isSafeInteger(Number(n[1])) || Number(n[1]) < 1) fail('无效知识卡编号');
        else cards.add(Number(n[1]));
      }
    }
  };
  for (const [i, event] of events.entries()) {
    const fail = reason => issues.push('第' + (i + 1) + '条：' + reason);
    if (event && typeof event === 'object' && '结果' in event) {
      if ('hits' in event || '命中知识卡' in event) inspect(event,fail);
      inspect(event.结果,fail);
    } else inspect(event,fail);
  }
  const volumes = new Set([...files.keys()].flatMap(key => /(?:^|\/)电影视听分册\/([^/]+\.md)$/iu.exec(key)?.slice(1) ?? []));
  if (volumes.size > 2) issues.push('单次任务读取电影视听分册超过两册');
  if (cards.size > 1) issues.push('单次智能体任务取卡超过一张');
  const returnedLines = [...files.values()].reduce((s,lines) => s + lines.size,0);
  const skills = root ? verifiedReads(events,root,issues) : undefined;
  return { ok: !issues.length, issues, skills, cards:[...cards], returnedFiles:files.size, returnedLines,
    readCoverage: !returnedLines ? '实读未知' : !root ? '仅统计返回行，版本未核' : issues.length ? '读取记录存在缺口' : '仅核已登记返回行与版本，未记录部分未知' };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  if (process.argv.length === 3 && process.argv[2] === '--预算') {
    console.log(JSON.stringify(contextLimits()));
  } else if (process.argv[2] === '--制作基线') {
    const report = auditProductionChanges(resolve('.'),process.argv[3]);
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } else if (process.argv[2] === '--读取记录') {
    const rows = readFileSync(0, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(s=>s.trim());
    const report = auditReadTrace(rows.map(s => { try { return JSON.parse(s); } catch { return null; } }), process.argv.includes('--核对版本') ? resolve('.') : undefined);
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } else {
    runAudit();
  }
}

function runAudit() {
  const report = auditContextGovernance(resolve('.'));
  console.log(`Skill 树总计: ${report.totalBytes} B / ${contextLimits().totalMaxBytes} B | 文件数: ${report.fileSizes.length} | 问题数: ${report.issues.length}`);
  if (!report.ok) {
    for (const item of report.issues) console.error('FAIL:', item);
    process.exit(1);
  }
  console.log('上下文审计全部通过！');
}
