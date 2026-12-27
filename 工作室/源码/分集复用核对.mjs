import fs from 'node:fs';
import path from 'node:path';
import { 读取美术取用 } from './美术取用.mjs';
import { 读取冻结剧本, 分集剧本登记 } from './编剧备稿.mjs';
import { 本地路径, 文件摘要, SHA } from './存储.mjs';
import { filterStageValidImages, naturalCompare, parseEpisodeNumber, parseZhOrArabicInt } from './连戏与批处理门禁.mjs';
import { buildLeakedMetaRegex } from './同步检查.mjs';

// 只提供取证位置。文件名、相同字节、重复用词都不能替代实看、实听或采用决定。
const actionLines = script => (script?.scenes || []).flatMap(s => s.events.filter(e => e.kind === 'action'));
const endText = script => script.endStateLines.join('\n');
// 仅在明确的读数或计量单位旁转写中文数词。保留“多、余”等约数，避免把六十多亿写成六十亿。
function readingPatterns(policy) {
  // 可加项目计量单位，只接收短文字，不能让配置注入正则。
  const extra=Array.isArray(policy?.readingUnits)?policy.readingUnits.filter(w=>typeof w==='string' && /^[\p{L}]{1,12}$/u.test(w)):[];
  const units=[...new Set([...extra,...'积分|点数|千克|公斤|斤|吨|小时|分钟|秒|天|元|倍|次|枚|支|发|把|包|颗|只|个|%|kg|km|m|米|克'.split('|')])].sort((a,b)=>b.length-a.length).join('|');
  const count='(?:多|余)?(?:万亿|亿|万|千(?!克))?';
  return {
    zh:new RegExp('(?<![\\d万亿零〇一二两三四五六七八九十百千])([零〇一二两三四五六七八九十百千]+?)(?='+count+'(?:'+units+'))','giu'),
    arabic:new RegExp('(?<![\\w.-])([+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)(?!\\d)(?:[ \\t]*('+count+')('+units+'|万|亿))?','giu'),
  };
}
function normalizeReadings(text,pattern) {
  const toArabic = word => parseZhOrArabicInt(word) ?? word;
  return text.normalize('NFKC').replace(/[*\x60]/gu, '')
    .replace(/\[动作默演[^\]]*\]|(?:[A-Z]+[-_])?\d+\.\d+\.\d+|\bL\d+(?:[–—-]L?\d+)?/giu, '')
    .replace(pattern.zh, (w,_digits,i,raw)=> w==='一' && /^(?:把|个|发|只|次|支)/u.test(raw.slice(i+1)) && !/库存|剩|余|仅|最后|还/u.test(raw.slice(Math.max(0,i-3),i)) ? w : toArabic(w))
    .replace(/(?<=余额|负债|奖励|库存|合计|结余)([零〇一二两三四五六七八九十百千]+)(?=[万亿，,。；;！!？?\s]|$)/gu, toArabic);
}

// 余额等短读数也要纳入。按场和所属字段保留次数，不能靠全剧出现过同一个数字消掉改动。
function readings(script,policy) {
  const patterns=readingPatterns(policy);
  const result = new Map();
  const regions = [...script.scenes.map(c => ['场' + c.sceneCode, c.bodyLines]), ['集末', script.endStateLines], ['弹幕', script.danmakuLayerLines]];
  for (const [region, lines] of regions) {
    for (const raw of lines) {
      const line = normalizeReadings(raw,patterns);
      const pattern=patterns.arabic;
      for (const match of line.matchAll(pattern)) {
        const before = line.slice(Math.max(0, match.index - 20), match.index);
        if (/第\s*$/u.test(before) || /^(?:章|集|场|s\b)/iu.test(line.slice(match.index + match[0].length))) continue;
        const label = before.match(/(余额|结余|积分|负债|奖励|合计|共计|入账|扣除|花费|售价|总价|库存|剩余|倒计时|重量|折扣|免疫力|倍率|血量|HP|MP)\s*(?:为|是|还剩|达|约|[:×=])?\s*$/iu)?.[1] || '';
        const number = match[1].replaceAll(',', '').replace(/^\+/u, '');
        const unit = ((match[2] || '') + (match[3] || '')).toLowerCase().replace(/(?:千克|公斤)$/u, 'kg');
        if (!label && !unit && number.length < 4 && !/[×=+~]\s*$/u.test(before)) continue;
        const key = region + (label ? '·' + label : '');
        if (!result.has(key)) result.set(key, []);
        result.get(key).push(number + unit);
      }
    }
  }
  return result;
}

export function readingChanges(old, current, policy) {
  const before = readings(old,policy), after = readings(current,policy);
  const values = new Set([...after.values()].flat());
  const onlyOld = [...new Set([...before.values()].flat().filter(x => !values.has(x)))];
  const changes = [];
  for (const position of new Set([...before.keys(), ...after.keys()])) {
    const prev = before.get(position) || [], now = after.get(position) || [];
    if (JSON.stringify(prev) !== JSON.stringify(now)) changes.push({ 位置: position, 旧: prev, 现: now });
  }
  return { 旧稿独有数字: onlyOld, 数值变化: changes };
}
const assetCode = /(?<![A-Z0-9])(?:PROP|CHAR|LOC|GRP|EXT|UI)[_-]?[A-Z]?\d+[A-Z0-9]*(?![A-Z0-9])/giu;
const codeKey = s => s.replace(/[-_]/gu, '').toUpperCase();
const spokenKey = s => s.normalize('NFKC').replace(/(?<=\d)\.(?=\d)/gu, '点').replace(/[\s，,。！？!?、“”‘’…：:；;（）()《》「」]/gu, '');

function phrases(text, min = 2) {
  const found = new Set();
  for (const [word] of text.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    for (let i = 0; i <= word.length - min; i++) {
      for (let n = min; n <= 8 && i + n <= word.length; n++) found.add(word.slice(i, i + n));
    }
  }
  return found;
}

// 只在同一物件附近找明确的相反状态。程序报出复查点，修复、交接、同名物等仍由人结合剧情判断。
function stateRisk(tag, source, target) {
  if (!source || !target) return null;
  const near = s => s.split(/[。！？；\n]/u).filter(x => x.includes(tag)).map(x => {
    const i = x.indexOf(tag);
    return x.slice(Math.max(0, i - 9), i + tag.length + 14);
  }).join('。');
  const a = near(source), b = near(target);
  if (/修好|修复|修补|换上|更换|另[一有]|找回|拾回|捡回|接过|取回|归还|还给|递给|交给|新买|重新获得/u.test(b)) return null;
  if (/折断|断成|破损|裂口|损毁|粉碎|摔碎|撕破|划破|掰断|破裂/u.test(a)
    && /完好|崭新|毫发无损|完整无缺|光洁如新/u.test(b)) return '破损后恢复完好';
  if (/丢弃|丢失|丢下|扔掉|遗失|遗落|抛入|耗尽|用完|交出/u.test(a)
    && /紧握|握着|握住|手持|手握|手里|取出|掏出|佩戴|背着|拿着|拿起/u.test(b)) return '失去后重新持有';
  const owner = text => {
    const prefix = text.slice(0, text.indexOf(tag));
    return prefix.match(/(?:^|[，。；：\s])([\p{Script=Han}]{2,4}?)(?:仍|正)?(?:拿着|紧握|手持|持有|握住|保管|背着)(?:这把|那把)?$/u)?.[1];
  };
  if (owner(a) && owner(b) && owner(a) !== owner(b) && !/归还|还给|递给|交给|转交/u.test(a)) return '持有人变化';
  const hand = s => s.match(/([左右])手(?:里|中|仍|紧|攥|握|着|持|拿|提|捏|抓|住){0,6}/u)?.[1];
  if (hand(a) && hand(b) && hand(a) !== hand(b) && !/换手|换到|转交/u.test(b)) return '持物换手';
  return null;
}

// 本集可见动作必须有落点。下集只返回交集对应的行号，不能拿未来剧情填本集状态。
function continuity(script, previous, next) {
  const before = String(previous || '').replace(/\]\(.*?\)/gu, ']');
  const after = endText(script);
  const actions = actionLines(script);
  const upcoming = actionLines(next);
  const fromState = phrases(before + '\n' + after);
  const index = new Map();
  for (const e of actions) {
    for (const tag of phrases(e.text.replace(/\[动作默演[^\]]*\]/gu, ''))) {
      if (!fromState.has(tag)) continue;
      if (!index.has(tag)) index.set(tag, []);
      index.get(tag).push(e.lineNo);
    }
  }
  const result = [];
  for (const tag of [...index.keys()].sort((a, b) => b.length - a.length)) {
    if (result.some(r => r.线索.includes(tag) && (r.下集行.length || !upcoming.some(e => e.text.includes(tag)))) || script.speakers.some(s => s.speaker === tag)) continue;
    if (/^[第零一二三四五六七八九十百千万亿]+$|^[与及或的]|[与及或的]$|^(?:千克|瞬间|依然|随后|沾满|同时|已经|再次|自己|下来|没有|一个|一声)$/u.test(tag)) continue;
    const follow = after.includes(tag) ? upcoming.filter(e => e.text.includes(tag)) : [];
    const current = actions.filter(e => e.text.includes(tag));
    const handoff = after.split(/[。！？；\n]/u).filter(x => x.includes(tag)).join('。');
    if (!follow.length && !before.includes(tag) && current.length < 2
      && !/收起|带走|入袋|持有|握|丢|损|破|断|拾|捡|遗落|交给/u.test(handoff)) continue;
    const risks = [];
    const incoming = stateRisk(tag, before, current[0]?.text);
    const outgoing = stateRisk(tag, handoff + '。' + current.at(-1)?.text, follow[0]?.text);
    if (incoming) risks.push('上集到本集' + incoming);
    if (outgoing) risks.push('本集到下集' + outgoing);
    result.push({ 线索: tag, 上集提及: before.includes(tag), 本集行: index.get(tag), 集末提及: after.includes(tag),
      下集行: follow.map(e => e.lineNo), 需复核: risks });
  }
  const weight = x => 16 * Number(!!x.需复核.length) + 8 * Number(!!x.下集行.length) + 4 * Number(x.本集行.length > 1)
    + 2 * Number(x.上集提及 && x.集末提及) + Number(x.下集行.length > 1);
  return result.sort((a, b) => weight(b) - weight(a));
}

function compareScript(old, current,policy) {
  const scenes = s => new Map(s.scenes.map((c, i) => [c.sceneCode, JSON.stringify([i, c.heading, c.metaLines, c.bodyLines])]));
  const a = scenes(old), b = scenes(current);
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k));
  const key = d => JSON.stringify([d.speaker, d.mode, spokenKey(d.spoken)]);
  const counts = new Map();
  for (const d of old.dialogueLines) counts.set(key(d), (counts.get(key(d)) || 0) + 1);
  let same = 0;
  for (const d of current.dialogueLines) {
    const k = key(d);
    if (counts.get(k)) { same++; counts.set(k, counts.get(k) - 1); }
  }
  return {
    变化场: changed, 同词同声态: same, 旧稿句数: old.dialogueLines.length,
    ...readingChanges(old, current,policy),
    集末变化: endText(old) !== endText(current),
    弹幕变化: old.danmakuLayerLines.join('\n') !== current.danmakuLayerLines.join('\n'),
  };
}

function scriptEvidence(ctx, ep, parsed, policy, versions, notes) {
  const result = { 对照: [], 采用: null, 下集: null };
  if (!ctx.db || !ep) {
    notes.push('缺主库或明确集号，未对照历史稿和下集。');
    return result;
  }
  const rows = 分集剧本登记(ctx).filter(r => r.版本号);
  function read(id, version, number) {
    try {
      return 读取冻结剧本(ctx, id, version, number, policy);
    } catch {
      notes.push(id + '@' + version + ' 快照或正文无法验证，跳过该稿。');
      return null;
    }
  }
  function picked(number) {
    const hits = rows.filter(r => r.集号 === number);
    if (hits.length !== 1) {
      notes.push('第' + number + '集' + (hits.length ? '有多份采用稿，未代选。' : '未定位唯一采用稿，保留接点待核。'));
      return null;
    }
    const { 资产编号: id, 版本号: version } = hits[0];
    const script = read(id, version, number);
    return script && { id, version, script };
  }
  const current = picked(ep), next = picked(ep + 1);
  if (next) result.下集 = next.id + '@' + next.version;
  result.下集稿 = next?.script;
  if (!current) return result;
  const { id, version, script } = current;
  result.采用 = id + '@' + version;
  if (script.baseSha256 !== parsed.baseSha256) {
    notes.push('输入正文与采用稿不同，按待核稿比较，不改变采用。');
    result.对照.push({ 版本: version, ...compareScript(script, parsed,policy) });
  }
  // 只用同一资产的较早冻结版。不把素材文件夹内的版号当作已采用关系。
  const oldVersions = ctx.db.prepare('SELECT 版本号 FROM 版本 WHERE 资产编号=? ORDER BY rowid DESC').all(id);
  const adoptedIndex = oldVersions.findIndex(r => r.版本号 === version);
  if (adoptedIndex < 0) { notes.push('采用版本已变化，历史对照待核。'); return result; }
  const previous = oldVersions.slice(adoptedIndex + 1);
  let matchedPrevious = false;
  for (const v of versions) {
    if (v !== version && !previous.some(x => x.版本号 === v)) notes.push(v + ' 目录未对应到采用稿或更早冻结稿，先核版本。');
  }
  for (const row of previous) {
    if (matchedPrevious && !versions.has(row.版本号)) continue;
    const old = read(id, row.版本号, ep);
    if (!old || old.baseSha256 === parsed.baseSha256) continue;
    matchedPrevious = true;
    result.对照.push({ 版本: row.版本号, ...compareScript(old, parsed,policy) });
  }
  return result;
}


function soundMatch(f, scenes, speakers, keyword, local) {
  const voice = speakers.filter(s => s.audioPath === f.rel);
  if (voice.length === 1) {
    const name = voice[0].speaker;
    return { 用途: '音色参考', 依据: name, 场次: scenes.filter(s => s.dialogues.some(d => d.speaker === name)).map(s => s.sceneCode) };
  }
  if (/音色|声线|样音|声音母版|^HOST-|\/HOST-/iu.test(f.rel)) return null;
  const stem = path.parse(f.base).name;
  const owners = speakers.filter(s => s.aliases.some(n => stem.includes(n)));
  if (owners.length === 1) {
    const speaker = owners[0].speaker;
    const lines = scenes.flatMap(s => s.dialogues.filter(d => d.speaker === speaker && spokenKey(d.spoken)
      && spokenKey(stem.split(/[·_｜]/u).at(-1)) === spokenKey(d.spoken)).map(d => ({ scene: s.sceneCode, line: d.lineNo })));
    if (lines.length) return { 用途: '对白待实听', 依据: speaker, 场次: [...new Set(lines.map(x => x.scene))], 台词行: lines.map(x => x.line) };
  }
  // “补音与音效”混放目录不能证明是音效。须有单独的类别标志。
  if (owners.length || /直麦|配音|对白|人声|[·]/u.test(stem)
    || !(/音效|环境声|底噪|拟音|风声|氛围|SFX|(?:^|[_-])amb[_-]/iu.test(stem)
      || /(?:^|\/)(?:\d+[_-])?(?:音效|环境音|环境声|拟音|SFX)\//iu.test(f.rel))) return null;
  if (!keyword && !local) return null;
  return { 用途: '环境与音效', 依据: keyword || '同集', 场次: scenes.filter(s => keyword && s.bodyLines.some(l => l.includes(keyword))).map(s => s.sceneCode) };
}

// 无台词人物以动作、角色卡别名或明确角色号为依据；不凭台词里喊到某人就判他出场。
function silentCast(parsed, cards, speakers, images) {
  const references = [];
  const known = new Set(speakers.flatMap(s => s.aliases));
  function add(names) {
    if (!names.length || names.some(n => known.has(n))) return;
    const scenes = parsed.scenes.filter(s => s.events.some(e => e.kind === 'action' && names.some(n => e.text.includes(n))));
    if (scenes.length) references.push({ names, name: names[0], scenes: scenes.map(s => s.sceneCode) });
    for (const n of names) known.add(n);
  }
  for (const card of cards) add(card.names);
  for (const f of images) {
    if (!/角色定妆|^CHAR[-_]|脸部特写|正面全身|全身立绘/iu.test(f.rel) && !/^CHAR[-_]/iu.test(f.base)) continue;
    const name = path.parse(f.base).name.replace(/^(?:CHAR[-_]\d+[A-Z]*|\d+)[_-]/iu, '').split(/[_-]/u)[0];
    if (/^[\p{Script=Han}·]{2,10}$/u.test(name) && !/定妆|全身|特写|立绘|净底|角色|背面|正面/u.test(name)) add([name]);
  }
  return references;
}

function candidates(ctx, files, stage, parsed, policy, speakers, cards, notes, art) {
  const banned = new Set(policy.bannedHudBasenames || []);
  const bannedPath = buildLeakedMetaRegex(null, policy.bannedHudUriPatterns);
  const images = files.filter(f => f.kind === '图' && !f.isClear4v && !f.isWebp
    && !banned.has(f.base) && !bannedPath?.test(f.rel));
  const { validImages } = filterStageValidImages(images, null, stage, policy.stageAssetRules);
  const scenes = parsed.scenes.map(s => [s.sceneCode, [s.heading, ...s.bodyLines].join('\n')]);
  const corpus = scenes.map(([, text]) => text).join('\n');
  const codes = new Set(((corpus + '\n' + endText(parsed)).match(assetCode) || []).map(codeKey));
  const words = phrases(corpus), end = phrases(endText(parsed));
  const silent = silentCast(parsed, cards, speakers, validImages);
  const names = new Set([...speakers.flatMap(s => s.aliases), ...silent.flatMap(x => x.names)]);
  const speakerFiles = new Set(speakers.flatMap(s => [s.faceRef, s.bodyRef]));
  const all = new Map();
  for (const f of [...validImages, ...files.filter(x => x.kind !== '图')]) {
    const folder = parseEpisodeNumber(path.dirname(f.rel));
    const tag = f.base.match(/(?:^|[_-])E0*(\d+)(?=[_-])/iu);
    const named = parseEpisodeNumber(f.base) ?? (tag ? Number(tag[1]) : null);
    if (folder !== null && named !== null && folder !== named) {
      if ([folder, named].includes(stage.epNum)) notes.push(f.rel + ' 目录和文件集号冲突，已排除。');
      continue;
    }
    const number = named ?? folder;
    if (number > stage.epNum && stage.epNum) continue;
    const local = number !== null && number === stage.epNum;
    const id = f.base.match(assetCode)?.find(x => codes.has(codeKey(x)));
    const prop = /^PROP[-_]\d/iu.test(f.base);
    const keyword = [...phrases(f.base, prop ? 2 : 3)]
      .filter(x => words.has(x) && !names.has(x) && !/^[与及或的级倍]|[与及或的]$|^[零一二三四五六七八九十百千万亿]+|^(?:初级|高级|清晨|上传|异星|深山|无字|开启|净底|母版|定妆|单品)$/u.test(x))
      .filter(x => x.length > 2 || end.has(x) || /^(?:单品|净底|含鞘|母版|[一二三四五六七八九十两\d]+支|[_.])/u.test(f.base.split(x)[1]))
      .sort((a, b) => b.length - a.length || Number(end.has(b)) - Number(end.has(a)))[0];
    const sound = f.kind === '音' ? soundMatch(f, parsed.scenes, speakers, keyword, local) : null;
    if (f.kind === '音' && !sound) continue;
    const actor = f.kind === '图' && !f.isNonCharDir && silent.find(c => c.names.some(n => f.base.includes(n) || path.basename(path.dirname(f.rel)).includes(n)));
    const speaker = speakerFiles.has(f.base);
    if (!local && !speaker && !id && !actor && !sound) {
      if (!keyword || /^(?:KF|IF|REF_LAYOUT)[_-]|临时缩略图|候选|旧版|^cand_|^test_/iu.test(f.base)) continue;
      if (f.kind === '图' && /角色定妆/u.test(f.rel) && !/脸部特写|净底|实体照片/u.test(f.base)) continue;
      if (f.kind === '片' && (/待验货|待验收|未采用/u.test(f.rel)
        || (!/场景|空景|环境|过场|空镜/u.test(f.rel) && ![...names].some(n => f.base.includes(n))))) continue;
    }
    const version = local ? path.dirname(f.rel).match(/(?:^|[^\d.])(\d+\.\d+\.\d+)(?![.\d])/u)?.[1] : null;
    const hit = { 类别: f.kind, 路径: f.rel, 目录版号: version || null,
      依据: id || actor?.name || keyword || (speaker ? '说话人' : '同集'),
      场次: actor?.scenes || scenes.filter(([, s]) => (keyword && s.includes(keyword))
        || (id && (s.match(assetCode) || []).some(x => codeKey(x) === codeKey(id)))).map(([k]) => k),
      ...(actor ? { 无台词角色: actor.name } : {}), ...sound };
    try {
      const digest = 文件摘要(本地路径(ctx.dir, path.relative(ctx.dir, f.abs)));
      if (!digest.size) throw Error('空文件');
      hit.sha256 = digest.sha256;
      if (hit.类别 === '图') Object.assign(hit, art.classify(hit.sha256, f.base));
      else hit.同摘要媒体 = art.media(hit.sha256);
    } catch {
      notes.push(f.rel + ' 文件不可核验。');
      continue;
    }
    // 一个实物只列一次，保留副本路径、不同版号和场次，不能混淆音色与对白。
    const key = [f.kind, hit.用途 || '', hit.sha256].join('/');
    const prior = all.get(key);
    if (!prior) { all.set(key, hit); continue; }
    if (hit.类别 === '音' && hit.用途 !== '环境与音效' && hit.依据 !== prior.依据) {
      notes.push('相同声音文件标注了不同角色，先核声源：' + prior.依据 + '、' + hit.依据);
    }
    const rank = x => (x.目录版号 ? 4 : 0) + (/^(?:03_资产|02_回片|04_声音)\//u.test(x.路径) ? 2 : 0) + Number(!!x.无台词角色);
    const [keep, copy] = rank(hit) > rank(prior) ? [hit, prior] : [prior, hit];
    keep.副本 = [...(prior.副本 || []), { 路径: copy.路径, 目录版号: copy.目录版号, 场次: copy.场次 }];
    keep.场次 = [...new Set([...prior.场次, ...hit.场次])];
    all.set(key, keep);
  }
  const score = x => x.目录版号 ? 10 : x.依据.match(assetCode) ? 8 : Math.min(x.依据.length, 7);
  const list = [...all.values()].sort((a, b) => score(b) - score(a) || naturalCompare(a.路径, b.路径));
  for (const c of silent) {
    if (!list.some(x => x.无台词角色 === c.name)) notes.push('动作提及' + c.name + '，未匹配到对应角色图，先核实是否出镜。');
  }
  return list;
}

// 原备镜包可选地保存一行摘要。无输出时仍返回完整摘要，不写缓存或状态库。
function compareEvidence(output, digest) {
  if (!output) return '本次新核';
  const st = fs.lstatSync(output, { throwIfNoEntry: false });
  if (!st) return '本次新核';
  if (!st.isFile() || st.nlink !== 1 || st.size > 8 * 1024 * 1024) return '无可核旧证';
  const before = fs.readFileSync(output, 'utf8').match(/^<!-- 分集复用依据 ([a-f0-9]{64}) -->\r?$/mu)?.[1];
  return !before ? '无可核旧证' : before === digest ? '依据一致' : '依据已变';
}

// 每集都先从动作找需求，再找同场实物。未定用途只列候查，不能自动把同场全部道具塞进一镜。
function shotNeeds(parsed, hits) {
  const rows = [];
  for (const scene of parsed.scenes) {
    const imgs = hits.filter(x => x.类别 === '图' && x.场次.includes(scene.sceneCode));
    for (const e of scene.events) {
      if (e.kind !== 'action') continue;
      const cues = imgs.filter(x => x.依据 && e.text.includes(x.依据));
      const kinds = [
        /浮卡|面板|屏显|角标|余额|倒计时|轮盘|HUD/iu.test(e.text) && '界面',
        /破口|破洞|裂口|划裂|战损|断裂|换下|换上/u.test(e.text) && '状态',
        /抽出|拔出|握住|背上|收刀|手持|搭弓|搭上|携带|取下|交给/u.test(e.text) && '持物',
      ].filter(Boolean);
      if (!kinds.length && !cues.length) continue;
      rows.push({ 场: scene.sceneCode, 行: e.lineNo, 核对: kinds, 实物线索: [...new Set(cues.map(x => x.依据))] });
    }
  }
  return rows;
}

export function 核对分集复用(ctx, { files, stage, parsed, policy, previous, workspace, speakers, cards = [], proof, output }) {
  const notes = [...(proof?.待核 || [])];
  if (!workspace) notes.push('未发现媒体工作区，库存待核。');
  const art = 读取美术取用(ctx, stage.epNum, notes, parsed.baseSha256, proof);
  notes.push(...art.list.待核);
  const hits = candidates(ctx, files, stage, parsed, policy, speakers, cards, notes, art);
  art.list.动态线索 = shotNeeds(parsed, hits);
  const paths = hits.flatMap(x => [x, ...(x.副本 || [])]);
  const versions = new Set(paths.map(f => f.目录版号).filter(Boolean));
  const { 下集稿: next, ...scripts } = scriptEvidence(ctx, stage.epNum, parsed, policy, versions, notes);
  for (const hit of paths) {
    const old = scripts.对照.find(c => c.版本 === hit.目录版号);
    if (old && hit.场次.length) hit.对应旧稿变化场 = old.变化场.filter(scene => hit.场次.includes(scene));
    if (old?.旧稿独有数字.length && /^(?:KF|IF|REF_LAYOUT|UI)/iu.test(path.basename(hit.路径))) {
      const name = path.parse(hit.路径).name;
      const named = readings({ scenes: [], endStateLines: [name], danmakuLayerLines: [] },policy);
      const overlap = [...named.values()].flat().filter(x => old.旧稿独有数字.includes(x));
      if (overlap.length) {
        hit.旧数线索 = overlap;
        notes.push(name.split('_').slice(0, /^REF_LAYOUT_/iu.test(name) ? 4 : 3).join('_') + ' 文件名命中旧数 ' + overlap.join('、') + '，核实卡面与现稿口播。');
      }
    }
  }
  const unassigned = hits.filter(x => !x.场次.length && /^(?:KF|IF|REF_LAYOUT)[-_]/iu.test(path.basename(x.路径)));
  if (unassigned.length) notes.push('未定位场次的旧帧，先看图核对：' + unassigned.map(x => path.parse(x.路径).name.split('_').slice(0, 4).join('_').slice(0, 23)).join('、'));
  const markers = continuity(parsed, previous, next);
  for (const mark of markers) {
    for (const risk of mark.需复核) notes.push(mark.线索 + '（本集 L' + mark.本集行.join('/') + '）' + risk + '，核是否有补桥。');
  }
  const castNames = new Set([...speakers.map(x => x.speaker), ...hits.map(x => x.无台词角色).filter(Boolean)]);
  const roleRefs = cards.filter(c => c.names.some(n => castNames.has(n))).map(c => [c.assetId, c.version]);
  const digest = SHA(JSON.stringify([ctx.id, stage.epNum, parsed.baseSha256, proof, previous, scripts,
    next?.baseSha256, workspace, roleRefs, hits, art.list, notes]));
  const change = compareEvidence(output, digest);
  if (change === '依据已变' || change === '无可核旧证') notes.push(change + '，原结论暂停沿用，按变更文件、对应场次与前后接缝复查。');
  return {
    核对范围: '候选和变化线索，取用前须核实画面和声音',
    输入摘要: parsed.baseSha256, 证据摘要: digest, 证据比对: change, ...scripts, 候选: hits,
    连戏: markers, 美术取用: art.list, 待核: [...new Set(notes)],
  };
}

export function 复用摘要(check, lineCount) {
  const lines = ['**复用核对**　' + (check.采用 ? '采用 ' + check.采用 : '采用待核') + '，输入 ' + check.输入摘要.slice(0, 12)
    + '。按实物核动作、朝向、屏上读数与声源。候选和同摘要都不代表可直接上片，未命中也不能据此重做。'];
  lines.push('<!-- 分集复用依据 ' + check.证据摘要 + ' -->');
  const art = check.美术取用;
  if (art?.上集末镜) lines.push('- 上集末镜 ' + art.上集末镜.镜号 + '　按签发实帧核装备与状态，历史挂图只作线索。');
  const newNeeds = (art?.动态线索 || art?.未映射线索 || []).filter(x => x.核对.length);
  if (newNeeds.length) lines.push('- 本集美术核对线索　' + newNeeds.map(x => 'L' + x.行 + ' ' + x.核对.join('/')).join('、') + '。按实际取用动态核实。');
  if (art?.界面母版?.length) lines.push('- 已定调界面母版　' + art.界面母版.map(m => m.用途 + '(' + m.母版.join('/') + '·' + (m.界面 || '待定') + ')').join('、'));
  for (const row of check.对照) {
    const changed = [row.变化场.length && '场 ' + row.变化场.join('、'), row.集末变化 && '集末', row.弹幕变化 && '弹幕'].filter(Boolean);
    lines.push('- 对照 ' + row.版本 + '　' + (changed.join('、') || '未发现逐场文本差异')
      + '。现稿 ' + lineCount + ' 句中同词同声态 ' + row.同词同声态 + ' 句。'
      + (row.旧稿独有数字.length ? '旧稿特有数字 ' + row.旧稿独有数字.slice(0, 8).join('、') + '，查旧卡与口播。' : ''));
    const fields = row.数值变化.filter(x => x.位置.includes('·')).slice(0, 4);
    if (fields.length) lines.push('  - 查读数　' + fields.map(x => x.位置 + ' ' + (x.旧.join('/') || '无') + ' → ' + (x.现.join('/') || '无')).join('、'));
  }
  const counts = ['图', '音', '片'].map(k => k + ' ' + check.候选.filter(c => c.类别 === k).length);
  const batches = new Map();
  for (const c of check.候选) {
    if (c.目录版号) batches.set(c.目录版号, (batches.get(c.目录版号) || 0) + 1);
  }
  const groups = [...batches].map(([v, n]) => v + ' 目录 ' + n + ' 份');
  lines.push('- 本集实物候选（按内容去重）　' + [...counts, ...groups].join('、') + '。相对路径和同摘要媒体见返回结果的复用核对。');
  const cast = [...new Set(check.候选.map(x => x.无台词角色).filter(Boolean))];
  if (cast.length) lines.push('- 动作中无台词角色　' + cast.join('、') + '，只核画面。');
  const refs = new Set();
  const boards = new Set();
  for (const c of check.候选) {
    if (c.目录版号 || c.类别 !== '图') continue;
    const base = path.basename(c.路径);
    const code = base.match(assetCode)?.[0];
    if (!code) continue;
    if (/^UI/iu.test(code)) boards.add(code);
    else if (c.依据 === code || (/^PROP/iu.test(code) && /单兽|单品|净底/u.test(base))) refs.add(code);
  }
  if (boards.size) lines.push('- 复查旧卡文字、时机和公私权限　' + [...boards].sort(naturalCompare).slice(0, 10).join('、'));
  if (refs.size) lines.push('- 核对道具与角色状态　' + [...refs].sort(naturalCompare).slice(0, 12).join('、'));
  const markers = check.连戏.slice(0, 6).map(r => r.线索 + '（' + (r.上集提及 ? '上集 → ' : '')
    + 'L' + r.本集行.join('/') + (r.集末提及 ? ' → 集末' : '') + (r.下集行.length ? ' → 下集 L' + r.下集行.join('/') : '') + '）');
  if (markers.length) lines.push('- 连戏线索　' + markers.join('、') + (check.下集 ? '。下集行号据 ' + check.下集 : ''));
  for (const s of check.待核) lines.push('- 待核　' + s);
  return lines;
}
