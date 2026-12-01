import { readFileSync } from 'node:fs';
import { 本地路径, 文字 } from './存储.mjs';

const skill = new URL('../../.agents/skills/comic-studio/', import.meta.url);
const 读技能 = name => readFileSync(new URL(name, skill), 'utf8');

/**
 * 拼装模型无关的编剧对照试写输入（指令＋选段素材）。
 * @param {object} project 已打开的项目上下文
 * @param {object} request 含 模型、选段 与可选 专属约束 布尔值
 */
export function 分场试写输入(project, request) {
  const model = 文字(request.模型, '模型');
  const enabled = request.专属约束 ?? false;
  if (typeof enabled !== 'boolean') throw Error('专属约束须为布尔值');
  const instructions = [读技能('SKILL.md'), 读技能('assets/分场剧本.md')];
  if (enabled) instructions.push(读技能('references/取材与规划.md'));
  const material = readFileSync(本地路径(project.dir, request.选段), 'utf8');
  return { 模型: model, 编剧指令: instructions.join('\n\n'), 创作输入: 文字(material, '选段') };
}
