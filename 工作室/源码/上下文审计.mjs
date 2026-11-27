import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_SKILLS = [
  'comic-studio',
  'comic-image-assets',
  'jimeng-video-prompts',
  'comic-audio',
  'comic-production',
  'comic-media-review',
  'comic-rights-release',
  'openfilm',
  'blender-mcp',
];

const STUB_REL_PATHS = new Set([
  'jimeng-video-prompts/references/输入方式与成稿.md',
  'comic-image-assets/references/母版与视角.md',
]);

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

/**
 * 审计仓库内 Skill 体积、断链、重复规则、路由登记与退役隔离。
 * @param {string} rootDir 仓库根目录
 * @param {object} [opts] 体积限额覆盖项
 */
export function auditContextGovernance(rootDir = resolve('.'), opts = {}) {
  const limits = {
    skillMaxBytes: opts.skillMaxBytes ?? 9000,
    refMaxBytes: opts.refMaxBytes ?? 6000,
    totalMaxBytes: opts.totalMaxBytes ?? 80000,
    dupMinLen: opts.dupMinLen ?? 26,
  };
  const issues = [];
  const skillsRoot = join(rootDir, '.agents', 'skills');
  if (!existsSync(skillsRoot)) {
    return { ok: false, totalBytes: 0, fileSizes: [], issues: ['缺少 .agents/skills/ 目录'], brokenLinks: [], duplicates: [] };
  }

  // 1. 体积检查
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
  }
  if (totalBytes > limits.totalMaxBytes) {
    issues.push(`.agents/skills/ 整树总量超限 (${totalBytes} B > ${limits.totalMaxBytes} B)`);
  }

  // 2. 路由表、新 Skill 先登记与仲裁规则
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
  }

  const skillDirs = readdirSync(skillsRoot, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name);
  for (const reqSkill of REQUIRED_SKILLS) {
    if (!skillDirs.includes(reqSkill)) issues.push(`缺少现役 Skill 目录: ${reqSkill}`);
  }
  for (const dir of skillDirs) {
    const skillMdPath = join(skillsRoot, dir, 'SKILL.md');
    const yamlPath = join(skillsRoot, dir, 'agents', 'openai.yaml');
    if (!existsSync(skillMdPath)) {
      issues.push(`Skill 目录缺少 SKILL.md: ${dir}`);
      continue;
    }
    const fm = parseFrontmatter(readFileSync(skillMdPath, 'utf8'));
    if (!fm.name) issues.push(`${dir}/SKILL.md 缺少 frontmatter name`);
    if (!fm.version) issues.push(`${dir}/SKILL.md 缺少 frontmatter version`);
    if (!existsSync(yamlPath)) issues.push(`${dir} 缺少 agents/openai.yaml`);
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

  // 3. OpenFilm 与预算表完备性
  const openfilmMd = join(skillsRoot, 'openfilm', 'SKILL.md');
  if (existsSync(openfilmMd)) {
    const oText = readFileSync(openfilmMd, 'utf8');
    for (const kw of ['720p', 'look --full', '-14 LUFS', 'film.html', '99 总台', '缓存清理']) {
      if (!oText.includes(kw)) issues.push(`openfilm/SKILL.md 缺少必需关键词: ${kw}`);
    }
    const oYaml = join(skillsRoot, 'openfilm', 'agents', 'openai.yaml');
    if (!existsSync(oYaml) || !/[\u4e00-\u9fff]/.test(readFileSync(oYaml, 'utf8'))) {
      issues.push('openfilm/agents/openai.yaml 缺少中文界面描述');
    }
  }

  const budgetMd = join(skillsRoot, 'jimeng-video-prompts', 'references', '提示词预算表.md');
  const policyPath = join(rootDir, '配置', '提示词策略.json');
  if (!existsSync(budgetMd)) issues.push('缺少 jimeng-video-prompts/references/提示词预算表.md');
  if (!existsSync(policyPath)) {
    issues.push('缺少 配置/提示词策略.json');
  } else {
    const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
    if (policy.目标长度上限 !== 4500 || policy.本地长度上限 !== 5000) {
      issues.push(`提示词策略.json 限额不符预期: ${JSON.stringify(policy)}`);
    }
  }

  // 4. CapCut 退役隔离核查
  if (existsSync(join(skillsRoot, 'comic-capcut-post'))) {
    issues.push('已退役 comic-capcut-post 仍在 .agents/skills/ 中');
  }
  const retiredRoot = join(rootDir, '工作室', '资料来源', '已退役');
  if (existsSync(join(retiredRoot, 'comic-capcut-post'))) {
    issues.push('已退役 comic-capcut-post 目录未改名为 DO-NOT-LOAD');
  }
  const dnlYaml = join(retiredRoot, 'DO-NOT-LOAD', 'agents', 'openai.yaml');
  if (!existsSync(dnlYaml) || !/allow_implicit_invocation:\s*false/.test(readFileSync(dnlYaml, 'utf8'))) {
    issues.push('DO-NOT-LOAD/agents/openai.yaml 必须存在且 allow_implicit_invocation 为 false');
  }
  const dnlTable = join(retiredRoot, 'DO-NOT-LOAD', 'assets', '取用表.md');
  if (!existsSync(dnlTable) || statSync(dnlTable).size > 240 || !readFileSync(dnlTable, 'utf8').includes('剪辑取用表.md')) {
    issues.push('DO-NOT-LOAD/assets/取用表.md 必须替换为指向 comic-audio 剪辑取用表的一句话指针');
  }

  // 5. Canonical verifier & retired verify scripts
  if (!existsSync(join(rootDir, '工作室', '源码', 'verify_all_final.js'))) {
    issues.push('缺少唯一规范终检脚本 工作室/源码/verify_all_final.js');
  }
  const retireNote = join(retiredRoot, '校验脚本退役说明.md');
  if (!existsSync(retireNote)) {
    issues.push('缺少 工作室/资料来源/已退役/校验脚本退役说明.md');
  } else {
    const rText = readFileSync(retireNote, 'utf8');
    if (!rText.includes('verify_all_sync.mjs') || !rText.includes('verify_newapivideo_preflight.mjs')) {
      issues.push('校验脚本退役说明.md 未列出两条已退役脚本');
    }
  }

  // 6. 零断链 & 锚点完整性检查
  const brokenLinks = [];
  const docCandidates = [
    ...allSkillFiles.filter(p => p.endsWith('.md')),
    join(rootDir, 'AGENTS.md'),
    join(rootDir, 'README.md'),
    join(rootDir, '工作室', '制作工作流.md'),
    join(rootDir, '工作室', '入口', '使用.md'),
    join(retiredRoot, 'DO-NOT-LOAD', 'SKILL.md'),
    join(retiredRoot, 'DO-NOT-LOAD', 'assets', '取用表.md'),
    join(retiredRoot, '校验脚本退役说明.md'),
  ].filter(p => existsSync(p));

  const anchorCache = new Map();
  const getAnchors = absPath => {
    if (!anchorCache.has(absPath)) {
      anchorCache.set(absPath, extractMarkdownAnchors(readFileSync(absPath, 'utf8')));
    }
    return anchorCache.get(absPath);
  };

  for (const absDoc of docCandidates) {
    const docText = readFileSync(absDoc, 'utf8');
    const relDoc = relative(rootDir, absDoc).replace(/\\/g, '/');
    const isStub = STUB_REL_PATHS.has(relative(skillsRoot, absDoc).replace(/\\/g, '/'));
    const isRetired = relDoc.includes('已退役/');
    for (const m of docText.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const target = m[1].trim().replace(/^<|>$/g, '');
      if (/^(https?:|mailto:|conversation:)/i.test(target)) continue;
      if (!isStub && !isRetired && /(输入方式与成稿\.md|母版与视角\.md)/.test(target)) {
        brokenLinks.push(`现役文档仍指向未拆分旧名 (${relDoc} -> ${target})`);
      }
      if (!isRetired && /comic-capcut-post/.test(target)) {
        brokenLinks.push(`现役文档仍链接已退役目录 (${relDoc} -> ${target})`);
      }
      const [filePart, anchorPart] = target.split('#');
      const targetFile = filePart ? resolve(dirname(absDoc), filePart) : resolve(absDoc);
      if (!existsSync(targetFile)) {
        brokenLinks.push(`目标文件不存在 (${relDoc} -> ${target})`);
      } else if (anchorPart && targetFile.endsWith('.md')) {
        const want = decodeURIComponent(anchorPart).toLowerCase();
        if (!getAnchors(targetFile).has(want)) {
          brokenLinks.push(`目标锚点失效 (${relDoc} -> ${target})`);
        }
      }
    }
  }
  for (const bl of brokenLinks) issues.push(bl);

  // 若存在备份，检查所有原始锚点均无丢失
  const backupDir = join(rootDir, 'skills-backup-20261126');
  if (existsSync(backupDir)) {
    for (const origAbs of walkFiles(backupDir).filter(p => p.endsWith('.md'))) {
      const rel = relative(backupDir, origAbs).replace(/\\/g, '/');
      const curAbs = join(skillsRoot, rel);
      if (!existsSync(curAbs)) {
        issues.push(`备份文件对应目标失踪: .agents/skills/${rel}`);
        continue;
      }
      const curAnchors = getAnchors(curAbs);
      for (const a of extractMarkdownAnchors(readFileSync(origAbs, 'utf8'))) {
        if (!curAnchors.has(a)) issues.push(`原有锚点丢失: .agents/skills/${rel}#${a}`);
      }
    }
  }

  // 7. 跨文件重复规则检测
  const seenSentences = new Map();
  const duplicates = [];
  const dupScanFiles = [
    ...allSkillFiles.filter(p => {
      if (!p.endsWith('.md')) return false;
      const rel = relative(skillsRoot, p).replace(/\\/g, '/');
      return rel !== 'SKILL-INDEX.md' && !STUB_REL_PATHS.has(rel);
    }),
    join(retiredRoot, 'DO-NOT-LOAD', 'SKILL.md'),
    join(retiredRoot, 'DO-NOT-LOAD', 'assets', '取用表.md'),
  ].filter(p => existsSync(p));

  for (const abs of dupScanFiles) {
    const rel = relative(rootDir, abs).replace(/\\/g, '/');
    const body = readFileSync(abs, 'utf8').replace(/^---[\s\S]*?---/, '');
    for (const rawLine of body.split(/\r?\n/)) {
      if (/^#{1,6}\s|^```|^\|[\s-|]+\|$/.test(rawLine.trim())) continue;
      for (const piece of rawLine.split(/[。！？\n]/)) {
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

  return {
    ok: issues.length === 0,
    totalBytes,
    fileSizes,
    brokenLinks,
    duplicates,
    issues,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const report = auditContextGovernance(resolve('.'));
  console.log(`Skill 树总计: ${report.totalBytes} B / 80000 B | 文件数: ${report.fileSizes.length} | 问题数: ${report.issues.length}`);
  if (!report.ok) {
    for (const item of report.issues) console.error('FAIL:', item);
    process.exit(1);
  }
  console.log('上下文审计全部通过！');
}
