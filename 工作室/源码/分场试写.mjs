import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { 本地路径, 文字 } from './存储.mjs';

const skill = new URL('../../.agents/skills/comic-studio/', import.meta.url);
const 读技能 = name => readFileSync(new URL(name, skill), 'utf8');
const 正反样板 = new URL('../资料来源/快节奏漫剧改编与提示词正反样板.md', import.meta.url);
const BODY_MARKER = '<!-- ORIGINAL_BODY_START -->';

/** 从正反样板库仅抽取编剧分场与水字/逻辑分级样板（样板一、样板七），隔离视频/生图工程提示词（样板二至六）污染编剧上下文。 */
function 提取纯编剧正反样板(rawMd) {
  const lf = String(rawMd ?? '').replace(/\r\n/g, '\n');
  const picked = ['# 快节奏漫剧改编正反样板（纯戏剧编剧切片）'];
  const idx1 = lf.indexOf('## 样板一｜');
  const idx2 = lf.indexOf('## 样板二｜');
  const idx7 = lf.indexOf('## 样板七｜');
  if (idx1 !== -1) {
    const rawS1 = idx2 > idx1 ? lf.slice(idx1, idx2) : lf.slice(idx1);
    picked.push(rawS1.replace(/\n*(?:<a\b[^\n]*\n*)?-{3,}\s*(?:<a\b[^\n]*\s*)?$/u, '').trim());
  }
  if (idx7 !== -1) {
    picked.push(lf.slice(idx7).trim());
  }
  return picked.length > 1 ? picked.join('\n\n---\n\n') : lf;
}

/** 分章文件只取 `<!-- ORIGINAL_BODY_START -->` 之后的原著正文；无标记时剥离 YAML frontmatter。 */
export function 剥离分章头(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  const idx = normalized.indexOf(BODY_MARKER);
  if (idx !== -1) return normalized.slice(idx + BODY_MARKER.length).replace(/^\n+/, '');
  return normalized.replace(/^---\n[\s\S]*?\n---\n?/, '');
}

/**
 * 拼装模型无关的编剧对照试写输入（指令＋选段素材）。
 * 指令束 = comic-studio 主 Skill + 分场模板 + 正反样板 + 当前剧目专属制作补充（存在时）。
 * @param {object} project 已打开的项目上下文（含 dir、id）
 * @param {object} request 含 模型、选段 与可选 专属约束 布尔值
 */
export function 分场试写输入(project, request) {
  const model = 文字(request.模型, '模型');
  const enabled = request.专属约束 ?? false;
  if (typeof enabled !== 'boolean') throw Error('专属约束须为布尔值');
  const instructions = [读技能('SKILL.md'), 读技能('assets/分场剧本.md')];
  if (enabled) instructions.push(读技能('references/取材与规划.md'));
  if (existsSync(正反样板)) instructions.push(提取纯编剧正反样板(readFileSync(正反样板, 'utf8')));
  if (project.id) {
    const supplement = join(project.dir, '制作资料', `${project.id}专属制作补充.md`);
    if (existsSync(supplement)) instructions.push(readFileSync(supplement, 'utf8'));
  }
  const material = 剥离分章头(readFileSync(本地路径(project.dir, request.选段), 'utf8'));
  return { 模型: model, 编剧指令: instructions.join('\n\n'), 创作输入: 文字(material, '选段') };
}
