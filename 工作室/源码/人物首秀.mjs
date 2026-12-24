import path from 'node:path';
import { parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { collectOpenFilmInlineOverlays } from './后期/字幕与叠层时窗.mjs';

// 人物名精确匹配，只认台账明确列出的别名。不能用“主持人”“爸”等通称猜人。
function nameOf(value) {
  const text = typeof value === 'string' ? value : value?.name || value?.text || '';
  return String(text).normalize('NFKC').split(/\||\s+·\s+/u, 1)[0].replace(/\s+/gu, '');
}

export function characterDebutIndex(policy, episode) {
  const rule = policy?.characterDebuts;
  if (!rule || !Number.isInteger(episode)) return null;
  if (!Number.isInteger(rule.fromEpisode) || rule.fromEpisode < 1 || !Array.isArray(rule.entries)) {
    throw Error('同步规则 characterDebuts 需要正整数 fromEpisode 和 entries 数组');
  }
  if (episode < rule.fromEpisode) return null;
  const byName = new Map();
  for (const row of rule.entries) {
    const dated = Number.isInteger(row?.episode) && row.episode > 0;
    if (typeof row?.name !== 'string' || !nameOf(row.name)
        || [dated, row.waitForFace === true, Boolean(row.exclude)].filter(Boolean).length !== 1
        || (row.episode !== undefined && !dated)
        || !Array.isArray(row.aliases ?? [])) {
      throw Error('人物首秀台账条目无效，请核对姓名、别名和首秀状态：' + JSON.stringify(row));
    }
    for (const alias of [row.name, ...(row.aliases ?? [])]) {
      const key = nameOf(alias);
      if (typeof alias !== 'string' || !key || (byName.has(key) && byName.get(key) !== row)) throw Error('人物首秀台账别名为空或冲突：' + alias);
      byName.set(key, row);
    }
  }
  return value => {
    const row = byName.get(nameOf(value));
    if (!row) return null;
    const reason = row.exclude || (row.episode < episode ? '第' + row.episode + '集已介绍' : '');
    return { name: row.name, reason, waitForFace: row.waitForFace === true, episode: row.episode };
  };
}

export function isDebutDeclaration(cue) {
  return !cue?.voiceOnly && !cue?.isOffscreenVoiceOnly && cue?.isEpisodeDebut !== false;
}

export function debutEpisode(timeline, projDir, plan) {
  return parseEpisodeNumber(timeline?.episodeNumber) ?? parseEpisodeNumber(timeline?.episodeId)
    ?? parseEpisodeNumber(plan?.episodeNumber) ?? parseEpisodeNumber(plan?.episodeId)
    ?? parseEpisodeNumber(path.basename(projDir || '')) ?? parseEpisodeNumber(path.basename(path.dirname(projDir || '')));
}

// 手排、镜内 HUD 和编译结果都代表实际挂牌。声明中的纯画外音不算挂牌。
export function auditCharacterDebuts(policy, timeline, projDir, plan) {
  if (!policy?.characterDebuts) return [];
  const episode = debutEpisode(timeline, projDir, plan);
  const lookup = characterDebutIndex(policy, episode);
  if (!lookup) return [];
  const names = new Map();
  function check(cue) {
    const row = lookup(cue);
    if (row?.reason) names.set(row.name, row.reason);
  }
  const list = items => Array.isArray(items) ? items : [];
  for (const cue of list(timeline?.debutCharacters)) if (isDebutDeclaration(cue)) check(cue);
  for (const overlay of [...list(timeline?.overlays), ...collectOpenFilmInlineOverlays(timeline)]) {
    if (overlay?.type === 'char_badge') for (const cue of list(overlay.cues ?? [overlay])) check(cue);
  }
  for (const cue of list(plan?.charBadgeCues)) check(cue);
  return Array.from(names, ([name, reason]) =>
    '[人物首秀查重] 第' + episode + '集「' + name + '」' + reason + '，请移除首秀声明或人物标签，保留正常出镜。');
}
