import { DANMAKU_H2_RE, resolveCanonicalSceneTarget } from '../剧本解析.mjs';
import { observation } from '../审片交接核验.mjs';

// 首看回执可能带网页地址和模型记录。对稿只传本批原话，不能把其他段落或指令一起带入。
export function readFirstLook(text, materialSha256) {
  const open = '<<<FIRST_LOOK_JSON>>>', close = '<<<END_FIRST_LOOK_JSON>>>';
  const blocks = text.split(open);
  if (blocks.length !== 2 || text.split(close).length !== 2 || !blocks[1].includes(close))
    throw Error('首看回执须有唯一完整的 FIRST_LOOK_JSON');
  let row;
  try { row = JSON.parse(blocks[1].split(close)[0].trim()); }
  catch { throw Error('首看回执 JSON 无效'); }
  if (!/^[a-f0-9]{64}$/u.test(materialSha256) || row?.material_sha256 !== materialSha256)
    throw Error('首看回执与本批材料摘要不符');
  if (!observation(row.first_look)) throw Error('首看回执缺独立首看原话');
  return row.first_look.trim();
}

export const isEndStateTag = value => /^(?:##\s*)?(?:[一二三四五六七八九十\d]+[、.．]\s*)?集末状态/u.test(String(value ?? '').trim());
export const isDanmakuFooterTag = value => DANMAKU_H2_RE.test(String(value ?? '').trim().replace(/^##\s*/u, ''));

// 清单内的分隔符也可能属于完整标题，只保护底稿中实际存在的原文。
function scriptTargets(list, scenes, original) {
  const originalLines = original.split('\n').map(s => s.trim());
  const ledger = originalLines.find(s => /^##\s+/u.test(s) && isEndStateTag(s));
  const danmakuFooter = originalLines.find(s => /^##\s+/u.test(s) && isDanmakuFooterTag(s));
  const titles = scenes.map(s => s.heading.trim());
  if (ledger) titles.push(ledger.replace(/^##\s+/u, ''), ledger.slice(ledger.indexOf('集末状态')));
  if (danmakuFooter) titles.push(danmakuFooter.replace(/^##\s+/u, ''));
  const candidates = titles.filter(s => /[、,，;；]/u.test(s)).sort((a,b) => b.length - a.length);
  const names = [];
  let rest = list.trim();
  while (rest) {
    const prefix = rest.match(/^#{2,3}\s+/u)?.[0] || '';
    const title = candidates.find(s => rest.startsWith(prefix+s) && /^(?:\s*[、,，;；]|$)/u.test(rest.slice(prefix.length+s.length)));
    const next = title ? prefix+title : rest.split(/[、,，;；]/u, 1)[0];
    if (next.trim()) names.push(next.trim());
    rest = rest.slice(next.length).replace(/^\s*[、,，;；]\s*/u, '');
  }
  return names;
}

// 只解析约定的标题及独占一行的续批指令。机器块中的台词和镜头正文不参与前言校验。
export function auditReviewReply(lf, blockRe, patches, kind, baseSha256, scenes, original) {
  const shot = kind === '分镜';
  const warnings = [];
  const sections = new Map();
  const preface = lf.split(/<<<(?:SCRIPT|SHOT)_(?:PATCH|VERDICT)\b/u, 1)[0];
  let current;
  for (const raw of preface.split('\n')) {
    let line = raw.trim().replace(/\*\*|[\x60]/gu, '');
    if (!line) continue;
    const header = line.match(/^【(结论评级|必改硬伤\s*P0|可选微调\s*P1|本地回填[^】]*)】\s*[：:]?\s*/u);
    if (header) {
      const key = header[1].replace(/\s/gu, '');
      if (sections.has(key)) warnings.push('回执标题重复 ' + key);
      if (!sections.has(key)) sections.set(key, []);
      current = sections.get(key);
      line = line.slice(header[0].length);
    }
    if (line && current) current.push(line);
  }
  let statedChange;
  const rating = sections.get('结论评级');
  if (rating) {
    const [line = ''] = rating;
    const grade = line.match(/^(直接可拍|微调可过|硬伤打回)(?=$|[\s，,。；;：:（(、｜|—])/u);
    if (!grade) warnings.push('结论评级须为直接可拍、微调可过或硬伤打回');
    const stat = shot ? /待改镜数\s*[：:]?\s*(\d+)\s*镜?/u : /净字数变化\s*[：:]?\s*([+-]?\d+)\s*字?/u;
    if (rating.length !== 1 || !/\p{L}/u.test(line.slice(grade?.[0].length || 0).replace(stat, ''))) {
      warnings.push('结论评级须附一行诊断');
    }
    const count = line.match(stat);
    if (!count) warnings.push(shot ? '请核对待改镜数' : '请核对净字数变化');
    else statedChange = Number(count[1]);
  }
  for (const [key, limit] of [['必改硬伤P0', shot ? 6 : Infinity], ['可选微调P1', 5]]) {
    const rows = sections.get(key);
    if (!rows || (rows.length === 1 && rows[0] === '无')) continue;
    if (!rows.length || rows.length > limit) warnings.push(key + ' 条数越界，无条目请写“无”');
    if (rows.some(row => !/^-\s*\[\s*[^\s\]][^\]]*\]\s*[^→\s][^→]*→\s*\S/u.test(row))) {
      warnings.push(key + ' 须逐项写明 [锚点] 定位 → 改法');
    }
  }

  // 保留块的顺序与边界，区分最后一批未齐、已合并的多批和正文中引用的标记。
  const blocks = [...lf.matchAll(blockRe)];
  const markers = [];
  let index = 0;
  for (const m of lf.matchAll(/^[ \t]*(?:\*\*|\x60)?【待续批[：:]([^\n]*)$/gmu)) {
    while (index < blocks.length && blocks[index].index + blocks[index][0].length <= m.index) index++;
    if (blocks[index]?.index < m.index) continue;
    markers.push({ index, text: m[1].trim() });
  }
  if (markers.length) {
    if (patches.some(p => p.baseSha256.toLowerCase() !== baseSha256.toLowerCase())) {
      throw Error('续批各块须携带同一底稿完整 base_sha256');
    }
    const expected = shot
      ? /^回复“继续下一批分镜Patch”输出剩余段号[：:](.+)】(?:\*\*|\x60)?$/u
      : /^回复“继续下一批剧本Patch”输出剩余场次[：:](.+)】(?:\*\*|\x60)?$/u;
    const target = name => shot
      ? name
      : isEndStateTag(name)
        ? 'end_state'
        : isDanmakuFooterTag(name)
          ? 'danmaku_footer'
          : resolveCanonicalSceneTarget(scenes, name).sceneId;
    const ordered = patches.map(p => target(p.seg || p.scene));
    let start = 0;
    for (const marker of markers) {
      const list = marker.text.match(expected)?.[1].trim();
      if (marker.index === start || !list) throw Error('待续批须先有完整 Patch，并注明对应口令和剩余目标');
      start = marker.index;
      if (start === ordered.length) throw Error('待续批尚未收齐，请保留首批并合并同底稿的后续回执再回填');
      const remaining = new Set(ordered.slice(start));
      const prior = new Set(ordered.slice(0, start));
      if (shot && [...remaining].every(id => prior.has(id))) throw Error('续批只有已回填过的重复段号');
      const names = shot ? list.split(/[、,，;；\s]+/u).filter(Boolean) : scriptTargets(list, scenes, original);
      if (!names.length) throw Error('待续批清单缺少剩余目标');
      for (const name of names) {
        let id;
        try {
          if (shot && !/^[A-Za-z0-9_-]+$/u.test(name)) throw Error();
          id = target(name);
        } catch {
          throw Error('待续批清单无法逐项确认，请列明底稿中的场次或段号');
        }
        if (!remaining.has(id)) throw Error('待续批尚未收齐，缺少 ' + id);
      }
    }
  } else if (patches.length) {
    const updates = new Set(patches.filter(p => p.mode === 'update').map(p => p.seg));
    if ([...lf.trim()].length > 4500 || updates.size >= 4) warnings.push('回执超过 4500 字或 update 达 4 镜，请核对是否缺少待续批标记');
  }
  if (shot && statedChange !== undefined && !markers.length && statedChange !== new Set(patches.map(p => p.seg)).size) {
    warnings.push('待改镜数与本批去重段号数不一致');
  }
  return { warnings, statedChange, batched: markers.length > 0 };
}

// 最长公共子序列保留顺序，插入一行不会把后续各行全算作改写。
export function auditSceneChange(before, after, wholeScene) {
  const a = before.bodyLines.filter(Boolean);
  const b = after.bodyLines.filter(Boolean);
  if (before.heading !== after.heading) return;
  if (a.length === b.length && a.every((line, i) => line === b[i])) return before.sceneId + ' 正文无变化，请核对是否仅调整空白或场头信息';
  if (wholeScene || !a.length || a.length * b.length > 1_000_000) return;
  const row = new Uint32Array(b.length + 1);
  for (const line of a) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = line === b[j - 1] ? prev + 1 : Math.max(row[j - 1], old);
      prev = old;
    }
  }
  if (row[b.length] * 2 < a.length) return before.sceneId + ' 原正文改动过半，建议使用 mode="scene"';
}
