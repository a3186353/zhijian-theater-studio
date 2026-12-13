import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { SHA } from '../存储.mjs';
import { assertOpenFilmWritable } from './环境与锁.mjs';

export const OPENFILM_CARD_SOURCE = '工作室/资料来源/知识库/05_后期剪辑与OpenFilm.md';
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SKILL_REL = 'skills/comic-openfilm-cut/SKILL.md';
const GENERATED = /^<!-- AUTO-SYNCED: /mu;

export function parseOpenFilmCards(text) {
  return [...text.matchAll(/^### 卡 (\d{2})｜([^\r\n]+)\r?\n([\s\S]*?)(?=^#{1,3}\s|$(?![\s\S]))/gm)]
    .map(([, id, title, body]) => ({ id: Number(id), title, body: body.trim() }));
}

export function syncOpenFilmProjectSkill(projDir, repoRoot = REPO_ROOT) {
  const destination = assertOpenFilmWritable(path.join(projDir, SKILL_REL));
  const current = fs.existsSync(destination) ? fs.readFileSync(destination, 'utf8') : '';
  if (fs.existsSync(destination) && (!GENERATED.test(current.slice(0, 800)) || current.includes('<!-- MANUAL-LOCK -->'))) {
    return { path: SKILL_REL, generated: false, status: 'manual', authorization: 'studio_confirmation_required', agentAvailability: 'unverified' };
  }
  const source = fs.readFileSync(path.join(repoRoot, OPENFILM_CARD_SOURCE), 'utf8');
  const cards = parseOpenFilmCards(source);
  if (cards.length !== 5 || cards.some((card, i) => card.id !== i + 54 || [...card.body].length > 300 || !card.body)) {
    throw new Error('OpenFilm 工程技能需要顺序完整的 54–58 卡，每张正文须为 1–300 字符。');
  }
  const content = [
    '---',
    'name: comic-openfilm-cut',
    'description: 修改 film.html、安排原声错位或验收漫剧前，使用这五张后期规则卡。',
    '---',
    `<!-- AUTO-SYNCED: source=${OPENFILM_CARD_SOURCE} sha256=${SHA(source)} -->`,
    '# 漫剧 OpenFilm 精剪硬规则卡',
    '',
    '起剪核项目数据库采用版与冻结快照。逐项检查必兑现节拍的源哈希、保护窗与成片帧窗。',
    '有声弹幕先独听干声，再听混合前后镜。失败降为纯字，沿用 commentId 并记录处置。',
    '技术验收后做独立终审。先静音复述因果，再拆 WAV 听对白，最后按 1× 连播核对并签回双母版哈希。',
    '',
    ...cards.flatMap(({ id, title, body }) => [
      `### 卡 ${id}｜${title}`, '', body.replace(/\[([^\]]+)\]\((?!https?:\/\/)[^)]+\)/gu, '$1'), '',
    ]),
  ].join('\n');
  if (current !== content) {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const staged = `${destination}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(staged, content, { flag: 'wx' });
      const latest = fs.existsSync(destination) ? fs.readFileSync(destination, 'utf8') : '';
      if (latest !== current) throw new Error('OpenFilm 工程技能在同步中被修改，请重新编译。');
      fs.renameSync(staged, destination);
    } finally {
      fs.rmSync(staged, { force: true });
    }
  }
  return { path: SKILL_REL, generated: true, status: current === content ? 'unchanged' : 'synced', authorization: 'studio_confirmation_required', agentAvailability: 'unverified' };
}
