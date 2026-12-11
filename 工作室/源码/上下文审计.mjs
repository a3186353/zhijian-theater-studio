import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isIgnoredPreviewSubdir } from './画布预览.mjs';
import { scanAbstractMoralCensorship } from './合规刻度2026.mjs';
import { OPENFILM_CARD_SOURCE, parseOpenFilmCards } from './后期/工程技能.mjs';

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
const NESTED_AGENTS_SKIP_DIRS = new Set(['.git', '.ref_repos', 'node_modules', '工作室/本地模型', '工作室/工具/安装包', '工作室/工具/中转部署包']);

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
  const num = v => String(v);
  const shortBand = policy.短镜推荐甜区 || [];
  const longBand = policy.长镜推荐甜区 || [];
  const speech = policy.语速档位字每秒 || {};
  const breath = policy.对白气口上限 || {};
  const fmt1 = v => (Number.isInteger(v) ? `${v}.0` : String(v));
  const promptsRelDir = '工作室/源码/红队网页桥/prompts';
  const promptsDir = join(rootDir, '工作室', '源码', '红队网页桥', 'prompts');
  const specs = [
    {
      file: '漫剧分镜质检助手_提示词.md',
      required: [...shortBand, ...longBand, policy.创作硬顶, policy.目标长度上限, policy.本地长度上限]
        .filter(v => v !== undefined).map(num)
        .concat(policy.参考音频总长上限秒 !== undefined ? [fmt1(policy.参考音频总长上限秒)] : []),
    },
    {
      file: '漫剧剧本审校助手_提示词.md',
      required: [breath.画内开口, breath['画外与OS']].filter(v => v !== undefined).map(num)
        .concat([...(speech.慢抒情 || []), ...(speech.常态 || [])].map(fmt1))
        .concat(speech.爆窗阻断 !== undefined ? [fmt1(speech.爆窗阻断)] : []),
    },
  ];
  const obsolete = [/(?<!\d)1800(?!\d)/u, /(?<!\d)2600(?!\d)/u, /(?<!\d)3600(?!\d)/u, /(?<!\d)600\s*[–—~～-]\s*1000(?!\d)/u, /(?<!\d)1200\s*[–—~～-]\s*2400(?!\d)/u];
  const checkedFiles = new Set();
  for (const spec of specs) {
    checkedFiles.add(spec.file);
    const abs = join(promptsDir, spec.file);
    if (!existsSync(abs)) continue;
    const text = normalizeNumberText(readFileSync(abs, 'utf8'));
    for (const v of [...new Set(spec.required)]) {
      if (!new RegExp(`(?<![\\d.])${v.replace('.', '\\.')}(?![\\d])`, 'u').test(text)) {
        problems.push(`${promptsRelDir}/${spec.file} 缺少与 提示词策略.json 一致的阈值 ${v}`);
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
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
    if (kv) data[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return data;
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
  const limits = {
    skillMaxBytes: opts.skillMaxBytes ?? 6500,
    refMaxBytes: opts.refMaxBytes ?? 6500,
    assetsMaxBytes: opts.assetsMaxBytes ?? 5500,
    totalMaxBytes: opts.totalMaxBytes ?? 55000,
    agentsMaxBytes: opts.agentsMaxBytes ?? 5000,
    recordMaxBytes: opts.recordMaxBytes ?? 10240,
    dupMinLen: opts.dupMinLen ?? 26,
  };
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
    if (!indexText.includes('加载清单')) issues.push('SKILL-INDEX.md 缺少任务开头输出加载清单规则');
    if (!indexText.includes('dreamina-canvas-cli') || !indexText.includes('xyq')) {
      issues.push('SKILL-INDEX.md 缺少外部全局多媒体 Skill（dreamina-canvas-cli / xyq-*）隔离规则');
    }
  }

  const skillDirs = readdirSync(skillsRoot, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name);
  for (const reqSkill of REQUIRED_SKILLS) {
    if (!skillDirs.includes(reqSkill)) issues.push(`缺少现役 Skill 目录: ${reqSkill}`);
  }
  for (const dir of skillDirs) {
    const skillMdPath = join(skillsRoot, dir, 'SKILL.md');
    if (!existsSync(skillMdPath)) {
      issues.push(`Skill 目录缺少 SKILL.md: ${dir}`);
      continue;
    }
    const fm = parseFrontmatter(readFileSync(skillMdPath, 'utf8'));
    if (!fm.name) issues.push(`${dir}/SKILL.md 缺少 frontmatter name`);
    if (!fm.version) issues.push(`${dir}/SKILL.md 缺少 frontmatter version`);
    const regRow = indexText.split(/\r?\n/).find(l => l.includes(`(${dir}/SKILL.md)`));
    if (!regRow) {
      issues.push(`未登记的新/孤立 Skill 禁止加载: ${dir} 未出现在 SKILL-INDEX.md 路由表中`);
    } else {
      const cells = regRow.split('|').map(s => s.trim()).filter(Boolean);
      if (cells.length < 5 || !cells[3] || !cells[4]) {
        issues.push(`SKILL-INDEX.md 中 ${dir} 的触发词或排除项不完整`);
      }
      if (fm.version && cells[1] && cells[1] !== fm.version) {
        issues.push(`SKILL-INDEX.md 版本号与本体不一致: ${dir} (INDEX=${cells[1]} vs SKILL.md=${fm.version})`);
      }
    }
  }

  // 3. OpenFilm、预算表与关键规则自洽守卫
  const openfilmMd = join(skillsRoot, 'openfilm', 'SKILL.md');
  if (existsSync(openfilmMd)) {
    const oText = readFileSync(openfilmMd, 'utf8');
    for (const kw of ['1080p', '720p', '-14', 'LUFS', 'film.html']) {
      if (!oText.includes(kw)) issues.push(`openfilm/SKILL.md 缺少必需关键词: ${kw}`);
    }
  }
  const workflowRel = '工作室/制作工作流.md';
  const workflowPath = join(rootDir, workflowRel);
  const workflowText = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : '';
  for (const kw of ['99 总台', '.openfilm/cache']) {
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
    if (policy.目标长度上限 !== 4500 || policy.本地长度上限 !== 5000) {
      issues.push(`提示词策略.json 限额不符预期: ${JSON.stringify(policy)}`);
    }
    if (existsSync(reviewChecklistMd)) {
      const bText = normalizeNumberText(readFileSync(reviewChecklistMd, 'utf8'));
      const expected = [
        ['创作硬顶', policy.创作硬顶], ['目标长度上限', policy.目标长度上限], ['本地长度上限', policy.本地长度上限],
        ['短镜推荐甜区下沿', policy.短镜推荐甜区?.[0]], ['短镜推荐甜区上沿', policy.短镜推荐甜区?.[1]],
        ['长镜推荐甜区下沿', policy.长镜推荐甜区?.[0]], ['长镜推荐甜区上沿', policy.长镜推荐甜区?.[1]],
      ];
      for (const [k, v] of expected) {
        if (v && !bText.includes(String(v))) {
          issues.push(`改稿与送前核对.md 缺少与提示词策略.json 一致的 ${k} (${v})`);
        }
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
  const sourceDocs = [
    ...listMdInDir(sourceDocsDir),
    ...listMdInDir(join(sourceDocsDir, '电影视听分册')),
  ];
  const knowledgeDir = join(sourceDocsDir, '知识库');
  const knowledgeDocs = [
    ...listMdInDir(knowledgeDir),
    ...listMdInDir(join(knowledgeDir, '冻结卡片库')),
  ];
  const openFilmCardFile = join(rootDir, OPENFILM_CARD_SOURCE);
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
    ...knowledgeDocs,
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
      } else if (anchorPart && targetFile.endsWith('.md')) {
        if (/^L\d+(?:-L?\d+)?$/u.test(anchorPart)) continue;
        let want = anchorPart.toLowerCase();
        try { want = decodeURIComponent(anchorPart).toLowerCase(); } catch { /* keep raw */ }
        if (!getAnchors(targetFile).has(want)) {
          brokenLinks.push(`目标锚点失效 (${relDoc} -> ${target})`);
        }
      }
    }
  }
  for (const bl of brokenLinks) issues.push(bl);

  // 7. 跨文件重复规则检测
  const seenSentences = new Map();
  const duplicates = [];
  const dupScanFiles = [...new Set([
    ...allSkillFiles.filter(p => {
      if (!p.endsWith('.md')) return false;
      const rel = relative(skillsRoot, p).replace(/\\/g, '/');
      return rel !== 'SKILL-INDEX.md';
    }),
    join(rootDir, 'AGENTS.md'),
    join(rootDir, '工作室', '制作工作流.md'),
    join(rootDir, '配置', '模型路由策略.md'),
    join(rootDir, 'docs', '新剧接入指南.md'),
    join(rootDir, 'docs', '1080p-upscale-spec.md'),
    join(rootDir, 'docs', '工具与声画运维手册.md'),
    ...templateDocs,
    ...sourceDocs,
    openFilmCardFile,
  ])].filter(p => existsSync(p));

  for (const abs of dupScanFiles) {
    const rel = relative(rootDir, abs).replace(/\\/g, '/');
    const body = readFileSync(abs, 'utf8')
      .replace(/^---[\s\S]*?---/, '')
      .replace(/`{3,}[\s\S]*?`{3,}/gu, '');
    for (const rawLine of body.split(/\r?\n/)) {
      if (/^#{1,6}\s|^`{3,}|^\|[\s-:|]+\|$/.test(rawLine.trim())) continue;
      for (const piece of rawLine.split(/[。！？；;\n]/)) {
        const norm = normalizeSentence(piece);
        if (norm.length < limits.dupMinLen) continue;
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
    fileSizes,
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
  if (existsSync(rawClipsRoot) && existsSync(archivedClipsRoot)) {
    const archivedBases = new Set(
      walkFiles(archivedClipsRoot).filter(f => videoExtRe.test(f)).map(f => normKey(basename(f))),
    );
    for (const f of walkFiles(rawClipsRoot)) {
      if (!videoExtRe.test(f)) continue;
      if (!archivedBases.has(normKey(basename(f)))) {
        const rel = relative(rootDir, f).replace(/\\/g, '/');
        issues.push(`收尾资产孤岛C5: ${rel} 尚未归入 Toonflow工作区/02_回片/ 建预览`);
      }
    }
  }

  const dbPath = join(projDir, '项目数据库.sqlite');
  const frozenRoot = join(projDir, '冻结快照');
  if (existsSync(dbPath) && existsSync(tfDir)) {
    const adoptedMediaFiles = new Set();
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db.prepare(
        "SELECT a.编号 AS id, c.版本号 AS ver FROM 采用 c JOIN 资产 a ON a.编号 = c.资产编号 WHERE a.类型 = 'MEDIA'",
      ).all();
      for (const row of rows) {
        const verDir = join(frozenRoot, row.id, row.ver);
        if (!existsSync(verDir)) continue;
        for (const f of walkFiles(verDir)) {
          const b = basename(f);
          if (b === 'asset.json') {
            try {
              const doc = JSON.parse(readFileSync(f, 'utf8'));
              for (const att of (doc?.data?.附件列表 || [])) {
                if (att?.文件) adoptedMediaFiles.add(normKey(basename(att.文件)));
                if (att?.工作区路径) adoptedMediaFiles.add(normKey(basename(att.工作区路径)));
              }
            } catch { /* ignore malformed historical json */ }
          } else {
            adoptedMediaFiles.add(normKey(b));
          }
        }
      }
    } catch { /* ignore non-standard test db */ } finally {
      if (db) db.close();
    }
    if (adoptedMediaFiles.size > 0) {
      const kfRoot = join(tfDir, '03_资产', '分集关键帧');
      if (existsSync(kfRoot)) {
        for (const d of walkDirs(kfRoot)) {
          if (basename(d) !== '终版2K首帧') continue;
          for (const e of readdirSync(d, { withFileTypes: true })) {
            if (!e.isFile() || !imgExtRe.test(e.name)) continue;
            if (!adoptedMediaFiles.has(normKey(e.name))) {
              const rel = relative(rootDir, join(d, e.name)).replace(/\\/g, '/');
              issues.push(`收尾资产孤岛C5: ${rel} 尚未登记并冻结采用入 SQLite MEDIA 主库`);
            }
          }
        }
      }
      const uiRoot = join(tfDir, '03_资产', 'UI与HUD');
      if (existsSync(uiRoot)) {
        for (const e of readdirSync(uiRoot, { withFileTypes: true })) {
          if (!e.isFile() || !/^UI_.*\.png$/iu.test(e.name)) continue;
          if (!adoptedMediaFiles.has(normKey(e.name))) {
            const rel = relative(rootDir, join(uiRoot, e.name)).replace(/\\/g, '/');
            issues.push(`收尾资产孤岛C5: ${rel} 尚未登记并冻结采用入 SQLite MEDIA 主库`);
          }
        }
      }
    }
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
      const mtime = statSync(join(finalDir, e.name)).mtimeMs;
      if (mtime > newestFinalMp4Mtime) newestFinalMp4Mtime = mtime;
      const m = e.name.match(/第(\d+)集/u);
      if (!m) continue;
      const epNum = Number(m[1]);
      if (/纯净母版/u.test(e.name)) cleanEps.add(epNum);
      if (/字幕/u.test(e.name)) subEps.add(epNum);
    }
    for (const ep of cleanEps) if (subEps.has(ep)) finalizedEps.add(ep);
  }
  const settingDir = join(projDir, '制作资料', '剧情与设定');
  if (finalizedEps.size > 0 && existsSync(settingDir)) {
    for (const e of readdirSync(settingDir, { withFileTypes: true })) {
      if (!e.isFile() || !/^STATE-.*\.md$/iu.test(e.name)) continue;
      const stateAbs = join(settingDir, e.name);
      const stateRel = relative(rootDir, stateAbs).replace(/\\/g, '/');
      const lines = readFileSync(stateAbs, 'utf8').split(/\r?\n/);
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
    for (const e of readdirSync(boardDir, { withFileTypes: true })) {
      if (!e.isFile() || !/验收看板\.html$/iu.test(e.name)) continue;
      const htmlAbs = join(boardDir, e.name);
      const htmlMtime = statSync(htmlAbs).mtimeMs;
      if (newestFinalMp4Mtime - htmlMtime > 60_000) {
        const rel = relative(rootDir, htmlAbs).replace(/\\/g, '/');
        issues.push(`收尾看板滞后C7: ${rel} 早于最新定稿成片，请更新并重跑 生成验收看板.mjs`);
      }
    }
  }
  return issues;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const report = auditContextGovernance(resolve('.'));
  console.log(`Skill 树总计: ${report.totalBytes} B / 55000 B | 文件数: ${report.fileSizes.length} | 问题数: ${report.issues.length}`);
  if (!report.ok) {
    for (const item of report.issues) console.error('FAIL:', item);
    process.exit(1);
  }
  console.log('上下文审计全部通过！');
}
