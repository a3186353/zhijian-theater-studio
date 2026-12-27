import path from 'node:path';

// 冻结、派生和同步共用类型判定。显式矛盾不能靠改扩展名或标签跳过图片检查。
export function referenceMediaType(raw, rel, seg) {
  const kind = /\.(?:wav|mp3|m4a|flac|ogg|aac|opus)$/iu.test(rel) ? 'audio'
    : /\.(?:mp4|mov|webm|mkv|m4v|avi)$/iu.test(rel) ? 'video'
      : /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|tiff?)$/iu.test(rel) ? 'image' : null;
  const declared = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (raw == null || raw === '') return kind || 'image';
  const type = /^(image|video|audio)(?:\/[a-z0-9.+-]+)?$/u.exec(declared)?.[1]
    || (declared === 'text' ? 'text' : null);
  if (!type || (kind && type !== kind)) throw Error('镜头 ' + seg + ' 参考媒体类型无效或与文件冲突：' + rel);
  return type;
}

// 只核输入标签中的媒体编号，旧稿的“图一”“角色定妆”等用途说明仍按实际顺序取槽。
function numberedInputLabels(ref) {
  const text = String(ref?.输入标签 ?? '').normalize('NFKC').trim();
  const labels = text.match(/@(?:图片|音频|视频)\s*\d+/gu);
  if (labels) return labels.map(label => label.replace(/\s+/gu, ''));
  return /^(?:图片|音频|视频)\d+$/u.test(text) ? ['@' + text] : [];
}
export const hasNumberedInputLabel = ref => numberedInputLabels(ref).length > 0;

// 每镜一个计数器，冻结预检和双端编译都只按实挂媒体类型生成标签。
export function referenceInputTagger() {
  const counts = { image: 0, audio: 0, video: 0 };
  const prefixes = { image: '@图片', audio: '@音频', video: '@视频' };
  return type => {
    const key = type === 'audio' || type === 'video' ? type : 'image';
    return prefixes[key] + (++counts[key]);
  };
}

// 传入实挂顺序的媒体表。没有显式编号的媒体也占槽，图、声、视频分别从 1 起算。
export function assertReferenceInputLabels(refs, owner) {
  if (!Array.isArray(refs) || !refs.some(hasNumberedInputLabel)) return;
  const nextTag = referenceInputTagger();
  let slot = 0;
  for (const ref of refs) {
    const rel = String(ref.rel ?? ref.file ?? ref.path ?? '').trim();
    const type = referenceMediaType(ref.mediaType, rel, owner);
    if (type === 'text') continue;
    slot++;
    const expected = nextTag(type);
    const labels = numberedInputLabels(ref);
    if (labels.length && (labels.length !== 1 || labels[0] !== expected)) {
      throw Error(owner + ' 参考槽 ' + slot + ' 输入标签 ' + ref.输入标签 + ' 与实挂顺序不符，应为 ' + expected);
    }
  }
}

// 拆镜后缀保留在镜号内，末尾的 _START 和 _END 留给帧用途。
const stemBody = '[A-Z0-9]+(?:(?:-|_(?!(?:START|END)(?![A-Z0-9])))[A-Z0-9]+)*';
const kf = '(?:KF|IF)_[A-Z0-9]+_' + stemBody + '(?:_START|_END)?';
const layout = 'REF_LAYOUT_EP?\\d+_' + stemBody;
const pattern = body => new RegExp('(?<![A-Z0-9])(?:' + body + ')(?![A-Z0-9])', 'giu');
export const frameOrLayoutPattern = pattern(kf + '|' + layout);
const kfPattern = pattern(kf), layoutPattern = pattern(layout);
export const extractKfStem = label => String(label ?? '').match(kfPattern)?.[0].toUpperCase() || '';
export const extractLayoutStem = label => String(label ?? '').match(layoutPattern)?.[0].toUpperCase() || '';

const start = /首帧|起始帧|起幅|首幅|(?<![a-z0-9])(?:start|first)(?:[_ -]?frame)?(?![a-z0-9])/iu;
const end = /尾帧|末帧|结束帧|尾幅|(?<![a-z0-9])(?:end|last)(?:[_ -]?frame)?(?![a-z0-9])/iu;
const negative = '(?:免|非|不(?:可|得|能|要)?|无(?:需|须)?|严禁|禁止|禁)\\s*(?:用作|用|作|挂|锁|当|以|视作|设)?(?:为|作|挂|锁)?\\s*';
const lockWord = '(?:' + start.source + '|' + end.source + '|首尾帧)';
const negated = new RegExp(negative + lockWord + '(?:\\s*(?:或|和|及|、|/|与)\\s*' + lockWord + ')*', 'giu');
export const stripNegatedLockWords = value => String(value ?? '').replace(negated, '');

// Toonflow 的 mode 也可能是槽位配置数组，不能把它当成视频生成模式。
export function shotMode(item) {
  const raw = item?.rawData;
  const modes = [item?.mode, item?.videoMode, item?.generateMode, item?.generation_mode,
    raw?.videoMode, raw?.generation_mode, raw?.generation_config?.generation_mode,
    raw?.generateMode, raw?.generation_config?.generateMode, raw?.mode];
  return modes.find(m => typeof m === 'string' && m.trim() && !m.trim().startsWith('['))?.trim() || '';
}

// 只按标题和槽位声明决定验收用途，不用文件名替代实际职责。
export function frameUse(value) {
  const text = stripNegatedLockWords(value).trim();
  const first = start.test(text) || /首尾帧/u.test(text), last = end.test(text);
  const isLayout = /布局参考|构图参考|(?:^|[^a-z0-9])REF_LAYOUT(?=[_-]|$)/iu.test(text);
  const reference = isLayout || /过程参考|中间帧|^reference$/iu.test(text);
  const locked = first || last;
  const conflict = (first && last) || (locked && reference);
  const position = conflict ? '' : first ? 'start' : last ? 'end' : reference ? 'reference' : '';
  return { position, locked, conflict, isLayout };
}
export const framePosition = value => frameUse(value).position;

export function layoutLockConflict(ref) {
  if (!ref || (ref.mediaType && ref.mediaType !== 'image')) return false;
  const use = frameUse(ref.role);
  return use.locked && (use.isLayout || [ref.rel, ref.file, ref.path].some(p => extractLayoutStem(path.win32.basename(String(p || '')))));
}

export const layoutConflictMessage = 'REF_LAYOUT 布局参考不得用作首帧或尾帧，请改用布局参考职责或另制锁帧图';

// 合成图可含多人。只读取明确标注的身份，不能把道具或图片资产编号当成人名。
export function refCharacterIds(ref) {
  const asset = ref?.assetId || ref?.asset_id;
  const ids = Array.isArray(ref?.characterIds) ? ref.characterIds : [ref?.characterId || ref?.character || ref?.characterName];
  const clean = ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim());
  if (!clean.length && typeof asset === 'string' && /(?:^|-)CHAR-\d+$/iu.test(asset)) clean.push(asset);
  return [...new Set(clean)].sort();
}

export function inferRefIsKeyFrame({ role = '', rel = '', file = '', mode = '', isKeyFrame = false, mediaType = 'image' } = {}) {
  if (mediaType && mediaType !== 'image') return false;
  const refRole = String(role || '').trim();
  const use = frameUse(refRole);
  if (use.locked || /定帧|(?<![a-z0-9])key(?:[_ -]?frame)?(?![a-z0-9])/iu.test(refRole)) return true;
  if (use.position === 'reference' || /形象或场景参考|界面单卡参考|音色参考|画风锚点|风格参考|空景/u.test(refRole)
      || stripNegatedLockWords(refRole) !== refRole || String(mode).trim().toLowerCase() === 'omni2video') return false;
  const base = path.win32.basename(String(rel || file || ''));
  return Boolean(isKeyFrame || (!refRole && /(?:^|[_-])(?:KF|IF)\d*(?:[_.-]|$)|(?:首帧|起始帧|起幅|定帧|尾帧|末帧|尾幅)/iu.test(base)));
}
