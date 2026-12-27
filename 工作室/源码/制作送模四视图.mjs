#!/usr/bin/env node
import fs from 'node:fs';
import { isHeadlessMannequinAsset, parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { directorReferenceRows } from './卡片表格.mjs';
import { checkRequiredRefs } from './声明参考核验.mjs';
import { 美术联检, directorRefs } from './美术联检.mjs';
import { shotMode, refCharacterIds, frameUse, extractKfStem, extractLayoutStem, stripNegatedLockWords } from './参考图用途.mjs';
export { extractKfStem, extractLayoutStem };
import { 静帧对照页 } from './静帧对照页.mjs';
import { commitFileBatchAtomically } from './分集派生与核验.mjs';
import { orderIncomingEdges } from './Toonflow写前校验.mjs';
import { 文件摘要, 安全输出路径, 本地路径 } from './存储.mjs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

export const imageTooLarge = bytes => bytes >= 10 * 1024 * 1024;
const BG_DIST_THRESHOLD = 45;

export function imageReadiness(width, height, bytes) {
  const minEdgePx = Math.min(width, height);
  return {
    minEdgePx,
    belowMinDim300: minEdgePx < 300,
    belowPreferred768: minEdgePx < 768,
    sendable: minEdgePx >= 300 && !imageTooLarge(bytes),
  };
}

function artAsset(value) {
  const m = typeof value === 'string' && /^([A-Z][A-Z0-9_-]{1,39})-(CHAR|GRP|MEDIA|LOC|PROP)-\d+(?:@\d+(?:\.\d+){0,2})?$/u.exec(value);
  if (m) return { project:m[1], kind:m[2], id:value.split('@')[0] };
}

function imageAsset(ref, label, errors) {
  const a = artAsset(ref?.asset_id), b = artAsset(ref?.assetId);
  if (a && b && a.id !== b.id) errors.push(label + '编号冲突');
  return a ?? b;
}

function checkWardrobe({ mainColors, collar, fourView, prompt = '' }, errors, warnings) {
  if (mainColors !== undefined) {
    const palette = Array.isArray(mainColors) ? mainColors : [];
    const colors = palette.map(c => typeof c === 'string' ? c.normalize('NFKC').trim().toLowerCase() : '');
    if (!colors.length || colors.includes('')) warnings.push('服装主色表有空项或格式无效，待核');
    const count = new Set(colors.filter(Boolean)).size;
    if (count > 3) errors.push('服装主色去重后有 ' + count + ' 种，上限 3 种');
  }
  // 只取独立的正向祈使句，跳过否定、引语和“勿写露锁骨”等模板说明。
  const clauses = prompt.normalize('NFKC').replace(/“[^”]*”|"[^"]*"|「[^」]*」/gu, '')
    .split(/[。.!?;\n]/u).filter(s => !/^\s*(?:负面(?:词|提示词|清单|约束)?|禁止项?|严禁|不允许|禁用|不要|避免|反向提示词)\s*:/u.test(s))
    .flatMap(s => s.split(',')).map(s => s.trim());
  const expose = clauses.some(s => /^(?:正面(?:栏|全身)?[: ]*)?(?:要求|必须|需|清晰|自然|微微)?露(?:出)?锁骨(?:线条)?$/u.test(s));
  if (expose && collar === '高领') errors.push('高领服装与露锁骨指令冲突，请改用不遮挡肩部与前胸结构');
  else if (expose && collar == null && clauses.some(s => /^(?:服装:|领型:|身穿|穿着)?高领/u.test(s))) {
    warnings.push('疑似高领与露锁骨冲突，请核实是否为同一套服装');
  }
  if (fourView === undefined) return;
  const order = [/^(?:胸上正脸特写|脸部特写)$/u, /^正面全身$/u, /^(?:右侧|侧面|正侧面)全身$/u, /^(?:正背|背面|正背面)全身$/u];
  const { columns, sideDeg, sideFacing, armDeg, pose, emptyHands } = fourView ?? {};
  if (!Array.isArray(columns) || columns.length !== 4 || columns.some((v, i) => typeof v !== 'string' || !order[i].test(v.trim()))) {
    warnings.push('四视图栏序待核，左起应为胸上正脸特写、正面全身、右侧全身、正背全身');
  }
  if (sideDeg !== 90 || !['right', '朝右', '右'].includes(sideFacing)) warnings.push('四视图正侧角待核，应为朝右 90°');
  if (armDeg !== 25 || !['A-Pose', 'A姿'].includes(pose) || emptyHands !== true) warnings.push('四视图站姿待核，建议空手 A-Pose、双臂离体约 25°');
}

const UNBLURRED_BODY_STEM_RE = /(?:正面全身|侧面全身|全身立绘|单人全身|全身净底|单人净底|后期妆造|战损派生)/u;
const UNBLURRED_BODY_EXEMPT_RE = /(?:背面|背影|面部模糊|打码|无五官|无脸|素面|送模四视图|清晰四视图|四视图|脸部特写|面部特写|头部特写|面特|空景|道具|空气人台|无头|服装人台|服装正背)/u;

export function isUnblurredFrontOrSideBodyName(text) {
  const s = String(text || '');
  if (!s || !UNBLURRED_BODY_STEM_RE.test(s)) return false;
  return !UNBLURRED_BODY_EXEMPT_RE.test(s);
}

function characterSheet(request, target) {
  const rawPrompt = typeof request?.prompt === 'string' ? request.prompt.trim() : '';
  const role = typeof request?.role === 'string' ? request.role.trim() : '';
  if (['CHAR','GRP'].includes(target?.kind) || ['CHAR','GRP'].includes(request.subjectType)) return true;
  if (['LOC', 'PROP'].includes(target?.kind)) return false;
  if (role && /(?:空景|场景|关键帧|首帧|尾帧|剧情帧|道具|VFX|特效)/iu.test(role)) return false;
  const images = Array.isArray(request?.images) ? request.images : [];
  return request.fourView !== undefined
    || (Boolean(role) && /(?:定妆|四视图|换装|立绘|人设|角色|人物|材质返修|洗材质|立项首图)/u.test(role))
    || /(?:角色(?:定妆|设定)|人物(?:定妆|设定)|定妆照|(?:制作|生成|绘制|输出|角色|人物)四视图|胸上正脸特写|A-Pose)/iu.test(rawPrompt)
    || (images.some(i => /(?:清晰四视图|服装正背图)/u.test(i?.role)) && /定妆|换装|四视图/u.test(rawPrompt));
}

function checkCharacterSheetPromptPollution(request, target, warnings) {
  const rawPrompt = typeof request?.prompt === 'string' ? request.prompt.trim() : '';
  if (!rawPrompt || !characterSheet(request,target)) return;

  const cleanedInline = rawPrompt.replace(/(?:去除|去掉|消除|去)油亮?水光/gu, '');
  const positiveClauses = cleanedInline
    .split(/[，,。！？!?;；：:\n（）()【】\[\]]+/u)
    .map(s => s.trim())
    .filter(s => s && !/(?:严禁|禁止|切勿|绝不|不得|不可|不要|不加|不带|不添|避免|拒绝|消除|去除|去掉|清零|(?:^|且|并|、|\s)(?:无|零|禁|去))(?:新增|添加|使用|出现|带入|保留|任何)?[^；。\n]{0,48}(?:环形|ring[\s-]*light|彩光|霓虹|眼神光|水光|油光|镜面|毛孔)/iu.test(s));
  const positiveArt = positiveClauses.join('；');

  if (/(?:环形(?:灯|补光灯|柔光灯|高光)|环形演播[^\n，。；]{0,12}眼神|ring[\s-]*light|彩光入瞳|霓虹眼神光|高饱和[^\n，。；]{0,10}眼神光)/iu.test(positiveArt)) {
    warnings.push('定妆入瞳光源污染提醒：检测到环形灯或高饱和彩光眼神光描述，角色定妆宜仅保留细微自然单点柔光眼神光，防人工光斑烙印污染后续场景');
  }
  if (/(?:水光肌|水光感[^\n，。；]{0,10}(?:皮肤|肤质|脸|面部|肌理|PBR)|镜面油光|油亮水光)/iu.test(positiveArt)) {
    warnings.push('定妆肤质油斑风险提醒：检测到水光肌或镜面油光描述，角色定妆基底宜用柔哑光或自然半哑光漫反射，防固有油白斑');
  }
  if (/(?:2D|赛璐璐|平涂|韩漫|日漫|水墨)/iu.test(positiveArt)) {
    const has2dPoreConflict = positiveClauses.some(
      c => !/真人/u.test(c) && /(?:真实毛孔|粗大毛孔|照片级毛孔|写实毛孔|清晰毛孔)/u.test(c),
    );
    if (has2dPoreConflict) {
      warnings.push('跨渲染宇宙材质冲突提醒：2D/赛璐璐/平涂/水墨角色定妆混入写实毛孔描述，应保持干净闭合线稿与平涂体块净底');
    }
  }
}

// 只匹配模板原样槽位，不把填好的〔文字〕、版式标题或动作标记一并拦下。
let artSlots;
export function checkArtPrompt(request, errors, warnings) {
  const { prompt, images, ownerTag, role, requiredMasters } = request;
  if (prompt?.includes('〔')) {
    artSlots ??= new Set(fs.readFileSync(new URL('../资料来源/角色与场景生图实战模板.md', import.meta.url), 'utf8')
      .match(/〔[^〔〕\r\n]+〕/gu));
    for (const slot of artSlots) if (prompt.includes(slot)) errors.push('生图模板未替换 ' + slot);
  }
  const target = artAsset(ownerTag);
  const owner = target?.project;
  const anchors = images.filter(i => typeof i?.role === 'string' && /^画风锚点(?:纯图)?$/u.test(i.role.trim()));
  checkWardrobe(request, errors, warnings);
  const refine = /^(?:关键帧)?二(?:轮|次)(?:精修|重绘)$/u.test(role);
  if (refine && requiredMasters === undefined) {
    if (['CHAR', 'PROP'].includes(target?.kind)) {
      // ownerTag 指向本次产物，不能拿它的版本号代替原母版版号。
      checkRequiredRefs([{ assetId:target.id }], images, '精修母版', errors, warnings, { masters:true });
      warnings.push('精修母版未指定原版号，版本待核');
    } else warnings.push('精修未列明主体固定母版，待核');
  } else checkRequiredRefs(requiredMasters, images, '精修母版', errors, warnings, { masters:true });
  const comedy = ['夸张喜剧', '夸张颜艺', '超现实喜剧'].includes(role);
  if (!prompt && !comedy && !refine) return;
  if (comedy && !images.some(i => /^(?:夸张)?(?:表情|动作|表情\/动作)(?:垫图|参考图?)$/u.test(i?.role))) {
    warnings.push('夸张喜剧未附表情或动作垫图，按需要核关键表演');
  }
  if (role === '双参考换装') {
    if (images[0]?.role !== '清晰四视图' || images[1]?.role !== '服装正背图') errors.push('双参考换装需图 1 清晰四视图、图 2 服装正背图');
    const original = imageAsset(images[0], '图 1 角色', errors);
    if (target?.kind !== 'CHAR' || original?.kind !== 'CHAR') warnings.push('图 1 与换装对象缺少可核对的角色编号');
    else if (original.id !== target.id) errors.push('图 1 的角色编号与换装对象不符');
  }
  if ((comedy || characterSheet(request, target)) && !anchors.length) {
    if (role === '立项首图') warnings.push('请核实立项首图豁免，未核拍板记录。');
    else errors.push('人物生图或返修缺本剧画风锚点纯图');
  }
  checkCharacterSheetPromptPollution(request, target, warnings);
  if (!anchors.length) return;
  const first = prompt?.trim().split(/[。！？!?\n]/u, 1)[0];
  if (prompt && (!/(?:只|仅)(?:参考|继承|沿用|借鉴).*(?:画风|风格|笔触|材质)/u.test(first)
    || !/(?:不|禁止|严禁)(?:拷贝|复制|照搬|继承|沿用).*(?:身份|人物|角色)/u.test(first))) {
    warnings.push('已附画风锚点，请核首句是否声明仅继承画风材质、不拷贝角色身份。');
  }
  for (const ref of anchors) {
    const source = imageAsset(ref, ref.name + ' 锚点', errors)?.project;
    if (source && owner && source !== owner) errors.push(ref.name + ' 画风锚点归属 ' + source + ' 与 ' + owner + ' 不符');
    else if (!source || !owner) warnings.push(ref.name + ' 画风锚点缺少可核对的归属编号');
  }
}

// 已过 imageHeader 的非交错 8 位 RGB/RGBA PNG。按行还原 PNG 滤波，只统计高亮白色横纵线。
// 不可解码、非支持编码、白墙和较粗亮带均留给人工，不凭像素推断实景机位。
function centeredWhiteCross(bytes, { type, width: w, height: h }) {
  if (type !== 'image/png' || bytes[24] !== 8 || ![2, 6].includes(bytes[25]) || bytes[28] !== 0
    || w * h > 16 * 1024 * 1024) return null;
  const channels = bytes[25] === 2 ? 3 : 4;
  const stride = 1 + w * channels;
  const chunks = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const n = bytes.readUInt32BE(at);
    const tag = bytes.toString('latin1', at + 4, at + 8);
    if (tag === 'IEND') break;
    if (tag === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + n));
    at += n + 12;
  }
  let pixels;
  try { pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: stride * h }); }
  catch { return null; }
  if (pixels.length !== stride * h) return null;
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) {
    const start = y * stride + 1, filter = pixels[start - 1];
    if (filter > 4) return null;
    for (let i = start; filter && i < start + w * channels; i++) {
      const a = i >= start + channels ? pixels[i - channels] : 0;
      const b = y ? pixels[i - stride] : 0;
      const c = y && i >= start + channels ? pixels[i - stride - channels] : 0;
      if (filter === 4) {
        const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
        pixels[i] += da <= db && da <= dc ? a : db <= dc ? b : c;
      } else pixels[i] += filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
    }
    for (let x = 0, i = start; x < w; x++, i += channels) {
      if (pixels[i] >= 245 && pixels[i + 1] >= 245 && pixels[i + 2] >= 245 && (channels === 3 || pixels[i + 3] >= 245)) {
        rows[y]++;
        cols[x]++;
      }
    }
  }
  const thinCenter = (counts, span) => {
    const half = counts.length / 2;
    const radius = Math.max(2, Math.ceil(counts.length * 0.01));
    const line = i => counts[i] >= span * 0.98;
    return (line(Math.floor(half)) || line(Math.ceil(half) - 1))
      && !line(Math.floor(half) - radius) && !line(Math.floor(half) + radius);
  };
  return thinCenter(rows, w) && thinCenter(cols, h);
}

export function checkArtBoard({ name, role }, bytes, header, warnings) {
  const scene = role === '常驻空景' || /(?:^|_)常驻空景\.(?:png|jpe?g)$/iu.test(name);
  if (!scene && role !== '清晰四视图' && !/(?:^|_)清晰四视图\.(?:png|jpe?g)$/iu.test(name)) return;
  if (Math.abs(header.width * 9 / (header.height * 16) - 1) > 0.01) warnings.push(name + ' 母版偏离横向 16:9');
  if (scene && !imageTooLarge(bytes.length)) {
    const cross = centeredWhiteCross(bytes, header);
    if (cross === false) warnings.push(name + ' 未识别居中细白十字线，请复核 2×2 等分空景');
    if (cross === null) warnings.push(name + ' 未核分隔线，请人工确认 2×2 等分空景');
  }
}

function imageNames(ref) {
  return [ref.rel, ref.file, ref.path].filter(p => typeof p === 'string').map(p => path.win32.basename(p));
}

// onScreenCast 只收明确的同框人物。未登记的图槽只能列待核，不能拿其他角色或其他镜头的图补位。
function checkCastImages(seg, cast, refs, errors, warnings) {
  const charId = value => typeof value === 'string' && /^[A-Z][A-Z0-9_-]{1,39}-CHAR-\d+$/u.test(value) ? value : null;
  function resolveId(value) {
    const ids = new Set([value?.asset_id, value?.assetId, value?.characterId].map(charId).filter(Boolean));
    if (ids.size > 1) {
      errors.push(seg + ' 角色编号冲突 ' + [...ids].join(' / '));
      return false;
    }
    return ids.values().next().value ?? null;
  }
  const ids = cast == null ? [] : Array.isArray(cast) ? cast.map(resolveId) : [null];
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
    warnings.push(seg + ' 同框角色资产号缺失或重复，分人绑图待核');
    return;
  }
  const slots = [];
  const view = /_(脸部特写|送模四视图|清晰四视图|[正侧背]面全身)(?:_面部模糊|_无五官(?:素面)?|_无脸(?:素面)?)?(?:_扩边送模|_中性灰送模)?\.(?:png|jpe?g)$/iu;
  for (const ref of refs ?? []) {
    if (!ref || ref.isKeyFrame || ref.mediaType === 'audio' || ref.mediaType === 'video') continue;
    const id = resolveId(ref);
    if (id === false) continue;
    const names = imageNames(ref);
    const views = new Set(names.map(name => view.exec(name)?.[1]).filter(Boolean));
    if (views.size > 1) {
      errors.push(seg + ' 图槽视角冲突 ' + [...views].join(' / '));
      continue;
    }
    const split = views.values().next().value;
    const label = typeof ref.role === 'string' ? ref.role.trim() : '';
    const role = /^(?:角色|人物)(?:图|参考图?|定妆)?$/u.test(label) ? '' : label;
    if (split && role && split !== role) continue;
    const altFrontOrSide = !split && !role && names.some(name =>
      /(?:全身立绘|单人全身|全身净底|单人净底|后期妆造|战损派生)/u.test(name)
      && !/(?:背面|背影|送模四视图|清晰四视图|四视图|脸部特写|面部特写|头部特写|面特)/u.test(name));
    slots.push({ id, role: split || role || (altFrontOrSide ? '正面全身' : ''), image: ref.mediaType === 'image' });
  }
  const FRONT_OR_SIDE_ROLES = new Set(['正面全身', '侧面全身']);
  const ANY_BODY_ROLES = new Set(['正面全身', '侧面全身', '背面全身']);
  for (const [i, id] of ids.entries()) {
    const { closeUpFace, colorTag } = cast[i];
    if (closeUpFace != null && typeof closeUpFace !== 'boolean') warnings.push(seg + ' ' + id + ' 近景露脸标记无效，脸图待核');
    if (ids.length === 2) {
      if (colorTag == null) warnings.push(seg + ' ' + id + ' 双人服装主色待核');
      else if (typeof colorTag !== 'string' || !colorTag.trim()) errors.push(seg + ' ' + id + ' 服装主色需非空文本');
      else if (i && colorTag.trim() === cast[0].colorTag?.trim?.()) warnings.push(seg + ' 双人服装主色相同，请用轮廓或位置区分');
    }
    const ownImages = slots.filter(s => s.image && s.id === id);
    const hasBoard = ownImages.some(s => s.role === '送模四视图');
    const hasFace = ownImages.some(s => s.role === '脸部特写');
    const hasFrontOrSideBody = ownImages.some(s => FRONT_OR_SIDE_ROLES.has(s.role));
    const hasAnyBody = ownImages.some(s => ANY_BODY_ROLES.has(s.role));
    if (ids.length >= 3) {
      const groupSatisfied = hasBoard
        || (hasFace && (hasAnyBody || closeUpFace === true))
        || (closeUpFace === false && (hasAnyBody || ownImages.some(s => Boolean(s.role) && s.role !== '清晰四视图')));
      if (groupSatisfied) continue;
      const need = '送模四视图';
      const uncertain = !Array.isArray(refs) || slots.some(s => (!s.id || s.id === id) && (!s.role || s.role === need || s.role === '脸部特写'));
      const label = seg + ' ' + id + ' ' + need;
      if (uncertain && !ownImages.some(s => s.role === '脸部特写' && !hasAnyBody)) {
        warnings.push(label + ' 待核，图槽未标全角色编号、类型或用途');
      } else {
        errors.push(label + '（或独立脸部特写＋消权全身）缺失，请核对同镜实绑');
      }
      continue;
    }
    if (closeUpFace === true) {
      const need = '脸部特写';
      if (hasFace) continue;
      const uncertain = !Array.isArray(refs) || slots.some(s => (!s.id || s.id === id) && (!s.role || s.role === need));
      const label = seg + ' ' + id + ' ' + need;
      if (uncertain) warnings.push(label + ' 待核，图槽未标全角色编号、类型或用途');
      else errors.push(label + ' 缺失，请核对同镜实绑');
      continue;
    }
    if (closeUpFace !== false && hasFrontOrSideBody && !hasFace && !hasBoard) {
      warnings.push(`${seg} ${id} [小脸混淆风险] 露脸镜头（含中全景）单挂全身参考易致五官漂移，宜同绑唯一高清脸部特写＋面部消权全身`);
    }
  }
}

export function isOmniReferenceMode(item) {
  const raw = item?.rawData;
  const mode = shotMode(item).toLowerCase();
  if (['firstframe2video', 'frame2video', 'text2video', 'endframe2video', 'image2video'].includes(mode)) return false;
  const channel = String(item?.channel || item?.targetChannel || raw?.channel || raw?.targetChannel || '').trim().toLowerCase();
  const modelLabel = String(item?.modelLabel || '').trim().toLowerCase();
  if ((channel.includes('magi') || modelLabel.includes('magi')) && mode !== 'omni2video') return false;
  return true;
}

export function classifyOmniImageRef(ref) {
  const role = stripNegatedLockWords(ref?.role).trim();
  const rawPath = String(ref?.rel ?? ref?.path ?? ref?.file ?? '').trim();
  const normPath = rawPath.replace(/\\/gu, '/');
  const base = rawPath ? path.win32.basename(rawPath) : '';
  const combined = `${role} ${base}`;
  const isFaceCloseUp = /脸部特写|面部特写|头部特写|面特/u.test(role)
    || /(?:脸部特写|面部特写|头部特写|面特|(?:^|[_-])face(?:[_.-]|$))/iu.test(base);
  const isCharacterSheet = isFaceCloseUp
    || /(?:^|[_-])CHAR[-_]?\d+|(?:正面|侧面|背面)全身|面部模糊|无五官|无脸(?:素面)?|送模四视图|清晰四视图|全身立绘|角色定妆/iu.test(base)
    || /^(?:角色图?|人物图|角色定妆|脸部特写|[正侧背]面全身)$/u.test(role);
  const hasExplicitCompositeSignal = ref?.isKeyFrame === true
    || /(?:^|[_-])(?:KF|IF)\d*[_-]|(?:^|[_-])REF_LAYOUT[_-]|布局参考|构图参考|过程参考|定调图/iu.test(base)
    || /布局参考|构图参考|过程参考|定调图|首帧|起始帧|尾帧/u.test(role);
  const isPureNonCompositeRole = /^(?:纯)?(?:特效|声呐|局部道具|单品|UI|界面|卡片|界面单卡参考)$/iu.test(role);
  const isEffectDir = /(?:^|\/)技能特效(?:关键帧|参考)?(?:\/|$)/iu.test(normPath);
  const isEffectOrLocalProp = isPureNonCompositeRole
    || isEffectDir
    || (!hasExplicitCompositeSignal && /技能特效|声呐|PROP[-_]\d+|UI\d+/iu.test(base));
  const isUnmannedLayout = ref?.hasCharacter === true || (ref?.hasCharacter !== false && refCharacterIds(ref).length > 0)
    ? false
    : (ref?.hasCharacter === false
      || /(?:(?<!背景|后景|远处)(?:无人物|不含人物|无角色)|纯道具|纯桌面|桌面(?:道具)?布局|纯空景|空景布局|无人(?:纯)?(?:桌面|道具|场景|空景|布局))/u.test(combined)
      || (/(?:^|[_-])REF_LAYOUT[_-]/iu.test(base) && /无人/u.test(combined) && !/独站|站立|人物|主角|角色/u.test(combined)));
  const isDesktopLocalLayout = /纯道具|纯桌面|桌面(?:道具)?布局/u.test(combined);
  const isCompositeRef = hasExplicitCompositeSignal && !isPureNonCompositeRole && !isEffectDir;
  const roleForScene = role
    .replace(/(?:纯?白|中性?灰|净底|纯色)背景/gu, '')
    .replace(/^形象或场景参考$/u, '')
    .trim();
  const isEmptyScene = !isCompositeRef && !isEffectOrLocalProp && !isCharacterSheet && (
    /空景|场景|背景|环境/u.test(roleForScene)
    || /(?:^|[_-])LOC[_-]?[A-Z0-9]+|空景|建立图/iu.test(base)
  );
  return {
    name: base || role || '未命名参考',
    role,
    base,
    rawPath,
    isFaceCloseUp,
    isCharacterSheet,
    isEffectOrLocalProp,
    isUnmannedLayout,
    isDesktopLocalLayout,
    isCompositeRef,
    isEmptyScene,
  };
}

function sameOmniRefAsset(aRef, aInfo, bRef, bInfo) {
  const sa = typeof aRef?.sha256 === 'string' ? aRef.sha256.trim().toLowerCase() : '';
  const sb = typeof bRef?.sha256 === 'string' ? bRef.sha256.trim().toLowerCase() : '';
  if (sa && sb) return sa === sb;
  const pa = aInfo.rawPath.replace(/\\/g, '/').toLowerCase();
  const pb = bInfo.rawPath.replace(/\\/g, '/').toLowerCase();
  return Boolean(pa && pb && pa === pb);
}

/**
 * 全能参考模式（omni2Video / 未显式锁帧）P1 预警：
 * 1) 双场景打架：带背景合成参考 + 另一张独立空景
 * 2) 小脸抢权：含人构图/合成参考 + 高清脸部特写
 * 仅发 warning，不动 checkCastImages 既有跳过逻辑。
 */
export function auditOmniReferenceWarnings(items) {
  const warnings = [];
  const entries = [];
  for (const [itemIndex, item] of (items ?? []).entries()) {
    if (!item || !isOmniReferenceMode(item)) continue;
    const seg = String(item.seg || item.id || 'SHOT').trim();
    const rawRefs = item.rawData?.references;
    const imageRefs = (item.refs ?? [])
      .map((ref, idx) => ({ ref, idx }))
      .filter(({ ref }) => ref?.mediaType === 'image')
      .map(({ ref, idx }) => {
        const role = String(ref.role ?? rawRefs?.[idx]?.role ?? '').trim();
        const hydrated = { ...rawRefs?.[idx], ...ref, role };
        return { ref: hydrated, info: classifyOmniImageRef(hydrated) };
      });
    if (imageRefs.length < 2) continue;

    const composites = imageRefs.filter(({ info }) => info.isCompositeRef);
    const scenes = imageRefs.filter(({ info }) => info.isEmptyScene);
    const faces = imageRefs.filter(({ info }) => info.isFaceCloseUp);

    let dualSceneHit = null;
    for (const comp of composites) {
      if (comp.info.isDesktopLocalLayout) continue;
      const loc = scenes.find(scene => !sameOmniRefAsset(comp.ref, comp.info, scene.ref, scene.info));
      if (loc) {
        dualSceneHit = { comp: comp.info.name, loc: loc.info.name };
        break;
      }
    }
    if (dualSceneHit) {
      const message = `[全能参考双场景提醒] ${seg} 同时绑定合成参考「${dualSceneHit.comp}」与独立空景「${dualSceneHit.loc}」，全能参考模式易致双场景空间冲突，建议仅保留单一背景锚点`;
      warnings.push(message);
      entries.push({ seg, itemIndex, message });
    }

    let candidate;
    for (const comp of composites) {
      if (comp.info.isUnmannedLayout) continue;
      const ids = refCharacterIds(comp.ref);
      for (const face of faces) {
        if (face === comp || sameOmniRefAsset(comp.ref, comp.info, face.ref, face.info)) continue;
        const faceIds = refCharacterIds(face.ref);
        const matched = ids.some(id => faceIds.includes(id));
        const isId = id => /(?:^|-)CHAR-\d+$/iu.test(id);
        const all = [...ids, ...faceIds];
        const comparable = ids.length && faceIds.length && (all.every(isId) || !all.some(isId));
        if (comparable && !matched) continue;
        if (!candidate || matched) candidate = { comp, face, matched };
      }
    }
    if (candidate) {
      const { comp, face, matched } = candidate;
      const reason = matched ? '含同一角色，核查小脸是否抢权' : '身份未标全，请核对是否同一角色';
      const message = '[全能参考小脸抢权提醒] ' + seg + ' 构图参考「' + comp.info.name + '」与脸特「' + face.info.name + '」' + reason + '，不需人物站位时可用无人布局图';
      warnings.push(message);
      entries.push({ seg, itemIndex, message });
    }
  }
  return { warnings, entries };
}

export function auditBoundImageRefs(items) {
  const errors = [];
  const warnings = [];
  const bindings = new Map();
  for (const { seg, ownerTag, refs, onScreenCast } of items) {
    checkCastImages(seg, onScreenCast, refs, errors, warnings);
    const owner = typeof ownerTag === 'string'
      && /^([A-Z][A-Z0-9_-]{1,39}?)-(?:EP|SHOT)-\d+(?:@\d+(?:\.\d+){0,2})?$/u.exec(ownerTag)?.[1];
    for (const ref of refs ?? []) {
      if (ref?.mediaType !== 'image') continue;
      if (imageNames(ref).some(isHeadlessMannequinAsset)
        || (typeof ref.role === 'string' && /^(?:无头(?:空气|服装)?|空气|服装)人台$/u.test(ref.role.trim()))) {
        errors.push(seg + ' 无头服装人台仅供静态换装，禁止传入视频参考');
      }
      const asset = ref.asset_id || ref.assetId;
      const source = typeof asset === 'string'
        && /^([A-Z][A-Z0-9_-]{1,39}?)-(?:MEDIA|CHAR|LOC|PROP)-\d+$/u.exec(asset)?.[1];
      if (owner && source && owner !== source && typeof ref.role === 'string' && /^画风锚点(?:纯图)?$/u.test(ref.role.trim())) {
        warnings.push(`${seg} 画风锚图来自 ${source}，请核对与本剧 ${owner} 的归属。`);
      }
      const rel = ref.rel ?? ref.file ?? ref.path;
      const { version, sha256 } = ref;
      if (![asset, version, rel, sha256].every(v => typeof v === 'string' && v.trim())
        || !/^[a-f0-9]{64}$/i.test(sha256.trim())) continue;
      const key = JSON.stringify([asset, version, path.posix.normalize(rel.replaceAll('\\', '/'))]);
      const sha = sha256.trim().toLowerCase();
      const first = bindings.get(key);
      if (!first) bindings.set(key, { seg, sha });
      else if (first.sha !== sha) {
        errors.push(`${first.seg} 与 ${seg} 的 ${asset}@${version} 同图 ${rel} 声明了不同 SHA-256。`);
      }
    }
  }
  warnings.push(...auditOmniReferenceWarnings(items).warnings);
  return { errors, warnings };
}

/** Locate working ffmpeg and ffprobe executables on this machine. */
export function resolveMediaTools() {
  const candidates = [
    process.env.FFMPEG_PATH,
    process.env.OPENFILM_FFMPEG_DIR && path.join(process.env.OPENFILM_FFMPEG_DIR, 'ffmpeg.exe'),
    'D:/openfilm/resources/runtime/ffmpeg/ffmpeg.exe',
    'D:/stable/data/ffmpeg/ffmpeg.exe',
    'ffmpeg',
  ].filter(Boolean);

  for (const ff of candidates) {
    if (ff === 'ffmpeg' || fs.existsSync(ff)) {
      const fp = process.env.FFPROBE_PATH || (ff === 'ffmpeg' ? 'ffprobe' : path.join(path.dirname(ff), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'));
      if (ff === 'ffmpeg' || fs.existsSync(fp)) return { ffmpeg: ff, ffprobe: fp };
      return { ffmpeg: ff, ffprobe: 'ffprobe' };
    }
  }
  throw new Error('未找到 ffmpeg，请设置 FFMPEG_PATH 或安装 ffmpeg。');
}

/** Query exact image width and height via ffprobe. */
export function probeImageSize(filePath, ffprobe) {
  const out = execFileSync(ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'csv=p=0:s=x',
    filePath,
  ], { encoding: 'utf8' }).trim();
  const [w, h] = out.split('x').map(Number);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error(`无法读取图片尺寸: ${filePath} (${out})`);
  }
  return { width: w, height: h };
}

/** Decode any image to a raw rgb24 Buffer at its original resolution. */
export function decodeRgb24(filePath, ffmpeg) {
  return execFileSync(ffmpeg, [
    '-v', 'error',
    '-i', filePath,
    '-f', 'rawvideo',
    '-pix_fmt', 'rgb24',
    'pipe:1',
  ], { maxBuffer: 256 * 1024 * 1024 });
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Sample background color from corners and top-edge midpoints. */
function detectBackgroundColor(rgb, W, H) {
  const pts = [
    [2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3],
    [Math.floor(W * 0.37), 2], [Math.floor(W * 0.56), 2], [Math.floor(W * 0.76), 2],
  ];
  const rs = [], gs = [], bs = [];
  for (const [x, y] of pts) {
    const cx = Math.max(0, Math.min(W - 1, x));
    const cy = Math.max(0, Math.min(H - 1, y));
    const i = (cy * W + cx) * 3;
    rs.push(rgb[i]);
    gs.push(rgb[i + 1]);
    bs.push(rgb[i + 2]);
  }
  return [median(rs), median(gs), median(bs)];
}

function isFg(rgb, idx, bg) {
  return Math.abs(rgb[idx] - bg[0]) + Math.abs(rgb[idx + 1] - bg[1]) + Math.abs(rgb[idx + 2] - bg[2]) > BG_DIST_THRESHOLD;
}

/** Split canvas into 4 horizontal character columns using foreground projection. */
function detectFourColumns(rgb, W, H, bg) {
  const colCounts = new Int32Array(W);
  const yStart = Math.floor(H * 0.01);
  const yEnd = Math.floor(H * 0.99);
  for (let y = yStart; y < yEnd; y += 2) {
    const rowOff = y * W * 3;
    for (let x = 0; x < W; x++) {
      if (isFg(rgb, rowOff + x * 3, bg)) colCounts[x]++;
    }
  }
  const minRunPx = Math.max(3, Math.floor((yEnd - yStart) * 0.02));
  const gapMerge = Math.max(4, Math.floor(W * 0.008));
  const rawSegs = [];
  let inSeg = false;
  let segStart = 0;
  for (let x = 0; x < W; x++) {
    const active = colCounts[x] >= minRunPx;
    if (active && !inSeg) {
      inSeg = true;
      segStart = x;
    } else if (!active && inSeg) {
      inSeg = false;
      rawSegs.push([segStart, x - 1]);
    }
  }
  if (inSeg) rawSegs.push([segStart, W - 1]);

  const merged = [];
  for (const seg of rawSegs) {
    if (!merged.length || seg[0] - merged[merged.length - 1][1] > gapMerge) {
      merged.push([...seg]);
    } else {
      merged[merged.length - 1][1] = seg[1];
    }
  }

  const valid = merged.filter(([a, b]) => b - a >= W * 0.04);
  if (valid.length === 4) {
    const res = valid.map(([x1, x2]) => ({ x1, x2 }));
    res.usedFallback = false;
    return res;
  }

  // Fallback: locate actual low-density valleys in 3 split windows before falling back to fixed ratios.
  const findValley = (loRatio, hiRatio, defaultRatio) => {
    const lo = Math.max(4, Math.floor(W * loRatio));
    const hi = Math.min(W - 5, Math.floor(W * hiRatio));
    if (lo > hi) return Math.floor(W * defaultRatio);
    let bestX = Math.floor(W * defaultRatio);
    let bestVal = Infinity;
    const center = (lo + hi) / 2;
    for (let x = lo; x <= hi; x++) {
      const score = colCounts[x] + Math.abs(x - center) * 0.01;
      if (score < bestVal) {
        bestVal = score;
        bestX = x;
      }
    }
    return bestX;
  };
  const v1 = findValley(0.21, 0.39, 0.36);
  const v2 = Math.max(v1 + 16, findValley(0.45, 0.61, 0.56));
  const v3 = Math.max(v2 + 16, findValley(0.68, 0.83, 0.76));
  const fallback = [
    { x1: 0, x2: Math.max(1, v1 - 1) },
    { x1: Math.min(W - 4, v1 + 1), x2: Math.max(v1 + 2, v2 - 1) },
    { x1: Math.min(W - 3, v2 + 1), x2: Math.max(v2 + 2, v3 - 1) },
    { x1: Math.min(W - 2, v3 + 1), x2: W - 1 },
  ];
  fallback.usedFallback = true;
  return fallback;
}

function isSkinPixel(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // 排除极高饱和纯金/明黄发色（g 接近 r 且 b 极低），降低金发误吸进肤色框的风险
  if (g > r * 0.86 && b < 85 && (r - b) > 100) return false;
  return r > 90 && g > 40 && b > 20 && (max - min) > 12 && r > g && r > b && (r - g) >= 6 && (r - b) >= 14;
}

function getColumnHeadInfo(rgb, W, H, bg, xStart, xEnd) {
  let figTop = H;
  let figBottom = 0;
  for (let y = 2; y < H - 2; y += 2) {
    const rowOff = y * W * 3;
    for (let x = xStart; x <= xEnd; x += 2) {
      if (isFg(rgb, rowOff + x * 3, bg)) {
        if (y < figTop) figTop = y;
        if (y > figBottom) figBottom = y;
      }
    }
  }
  if (figTop >= figBottom) {
    throw new Error(`未在列 [${xStart}..${xEnd}] 内检测到前景人物。`);
  }
  const figH = figBottom - figTop;
  const searchYEnd = Math.min(H - 2, figTop + Math.round(figH * 0.22));
  const geomYEnd = Math.min(H - 2, figTop + Math.round(figH * 0.135));

  let hx1 = xEnd, hx2 = xStart, hy1 = geomYEnd, hy2 = figTop;
  let fgSumX = 0, fgCnt = 0;
  const skinPts = [];

  for (let y = figTop; y <= searchYEnd; y++) {
    const rowOff = y * W * 3;
    for (let x = xStart; x <= xEnd; x++) {
      const i = rowOff + x * 3;
      if (isFg(rgb, i, bg)) {
        if (y <= geomYEnd) {
          if (x < hx1) hx1 = x;
          if (x > hx2) hx2 = x;
          if (y < hy1) hy1 = y;
          if (y > hy2) hy2 = y;
        }
        fgSumX += x;
        fgCnt++;
        if (isSkinPixel(rgb[i], rgb[i + 1], rgb[i + 2])) {
          skinPts.push([x, y]);
        }
      }
    }
  }

  let skinBox = null;
  if (skinPts.length >= 25) {
    let minY = searchYEnd;
    for (const [, y] of skinPts) if (y < minY) minY = y;
    const maxFaceY = minY + Math.round(figH * 0.105);
    const facePts = skinPts.filter(([, y]) => y <= maxFaceY);
    if (facePts.length >= 20) {
      let sx1 = xEnd, sx2 = xStart, sy1 = maxFaceY, sy2 = minY, sumX = 0, sumY = 0;
      for (const [x, y] of facePts) {
        if (x < sx1) sx1 = x;
        if (x > sx2) sx2 = x;
        if (y < sy1) sy1 = y;
        if (y > sy2) sy2 = y;
        sumX += x;
        sumY += y;
      }
      skinBox = {
        x1: sx1, x2: sx2, y1: sy1, y2: sy2,
        avgX: sumX / facePts.length,
        avgY: sumY / facePts.length,
        count: facePts.length,
      };
    }
  }

  return {
    x1: hx1, x2: hx2, y1: hy1, y2: hy2,
    figTop, figBottom, figH,
    fgAvgX: fgCnt ? fgSumX / fgCnt : (hx1 + hx2) / 2,
    skinBox,
  };
}

/** Infer whether the side-profile head faces left or right using skin-vs-head centroid or skull geometry. */
function detectSideFacing(rgb, W, bg, info, explicitDir) {
  if (explicitDir === 'left' || explicitDir === 'right') return explicitDir;
  if (info.skinBox) {
    return info.skinBox.avgX < info.fgAvgX ? 'left' : 'right';
  }
  const h = Math.max(10, info.y2 - info.y1);
  const upY1 = info.y1 + Math.round(h * 0.12);
  const upY2 = info.y1 + Math.round(h * 0.44);
  const lowY1 = info.y1 + Math.round(h * 0.46);
  const lowY2 = info.y1 + Math.round(h * 0.86);

  const scanRange = (yA, yB) => {
    let minX = info.x2;
    let maxX = info.x1;
    for (let y = yA; y <= yB; y++) {
      const rowOff = y * W * 3;
      for (let x = info.x1; x <= info.x2; x++) {
        if (isFg(rgb, rowOff + x * 3, bg)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    return { minX, maxX };
  };
  const up = scanRange(upY1, upY2);
  const low = scanRange(lowY1, lowY2);
  return (low.minX - up.minX) >= (up.maxX - low.maxX) ? 'right' : 'left';
}

function clampEllipse(el, minX, maxX, H) {
  const rx = Math.max(8, Math.round(el.rx));
  const ry = Math.max(8, Math.round(el.ry));
  const cx = Math.max(minX + rx + 2, Math.min(maxX - rx - 2, Math.round(el.cx)));
  const cy = Math.max(ry + 2, Math.min(H - ry - 2, Math.round(el.cy)));
  return { cx, cy, rx, ry };
}

/** Auto-compute front and side face blur ellipses with strict protection bounds for Col 0 & Col 3. */
export function computeFaceBlurPlan(rgb, W, H, options = {}) {
  const bg = detectBackgroundColor(rgb, W, H);
  const cols = detectFourColumns(rgb, W, H, bg);
  const protectLeftEndX = cols[0].x2 + 2;
  const protectRightStartX = cols[3].x1 - 2;

  const frontInfo = getColumnHeadInfo(rgb, W, H, bg, cols[1].x1, cols[1].x2);
  const sideInfo = getColumnHeadInfo(rgb, W, H, bg, cols[2].x1, cols[2].x2);
  const sideDir = detectSideFacing(rgb, W, bg, sideInfo, options.sideDir || 'auto');

  const frontRBase = frontInfo.figH * 0.041;
  const sideRBase = sideInfo.figH * 0.036;

  const autoFront = clampEllipse(frontInfo.skinBox ? {
    cx: (frontInfo.skinBox.x1 + frontInfo.skinBox.x2) / 2,
    cy: frontInfo.skinBox.y1 + Math.max(frontInfo.figH * 0.022, (frontInfo.skinBox.y2 - frontInfo.skinBox.y1) * 0.43),
    rx: Math.max(frontRBase, (frontInfo.skinBox.x2 - frontInfo.skinBox.x1) * 0.62),
    ry: Math.max(frontRBase * 1.05, (frontInfo.skinBox.y2 - frontInfo.skinBox.y1) * 0.56),
  } : {
    cx: (frontInfo.x1 + frontInfo.x2) / 2,
    cy: frontInfo.y1 + Math.max(16, frontInfo.y2 - frontInfo.y1) * 0.50,
    rx: frontRBase,
    ry: frontRBase * 1.05,
  }, protectLeftEndX, protectRightStartX, H);

  const autoSide = clampEllipse(sideInfo.skinBox ? {
    cx: sideDir === 'right'
      ? Math.max(sideInfo.skinBox.avgX, sideInfo.skinBox.x2 - sideRBase * 0.45)
      : Math.min(sideInfo.skinBox.avgX, sideInfo.skinBox.x1 + sideRBase * 0.45),
    cy: sideInfo.skinBox.y1 + Math.max(sideInfo.figH * 0.022, (sideInfo.skinBox.y2 - sideInfo.skinBox.y1) * 0.43),
    rx: sideRBase,
    ry: sideRBase * 1.15,
  } : {
    cx: sideDir === 'right' ? sideInfo.x2 - sideRBase * 0.85 : sideInfo.x1 + sideRBase * 0.85,
    cy: sideInfo.y1 + Math.max(16, sideInfo.y2 - sideInfo.y1) * 0.49,
    rx: sideRBase,
    ry: sideRBase * 1.15,
  }, protectLeftEndX, protectRightStartX, H);

  return {
    bg,
    cols,
    usedColumnFallback: Boolean(cols.usedFallback),
    protectLeftEndX,
    protectRightStartX,
    sideDir,
    front: options.front || autoFront,
    side: options.side || autoSide,
    frontInfo,
    sideInfo,
  };
}

function parseEllipseArg(raw, label) {
  if (!raw) return null;
  const parts = String(raw).split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n) || n <= 0)) {
    throw new Error(`${label} 参数格式应为 cx,cy,rx,ry，实际收到: ${raw}`);
  }
  return { cx: Math.round(parts[0]), cy: Math.round(parts[1]), rx: Math.round(parts[2]), ry: Math.round(parts[3]) };
}

/** Verify zero pixel drift in protected left/back columns and active blur inside both target ellipses. */
export function verifyPixelDiff(origRgb, outRgb, W, H, plan) {
  let leftMaxDiff = 0;
  let backMaxDiff = 0;
  let frontChanged = 0;
  let sideChanged = 0;

  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 3;
    for (let x = 0; x <= plan.protectLeftEndX && x < W; x++) {
      const i = rowOff + x * 3;
      const d = Math.max(Math.abs(origRgb[i] - outRgb[i]), Math.abs(origRgb[i + 1] - outRgb[i + 1]), Math.abs(origRgb[i + 2] - outRgb[i + 2]));
      if (d > leftMaxDiff) leftMaxDiff = d;
    }
    for (let x = Math.max(0, plan.protectRightStartX); x < W; x++) {
      const i = rowOff + x * 3;
      const d = Math.max(Math.abs(origRgb[i] - outRgb[i]), Math.abs(origRgb[i + 1] - outRgb[i + 1]), Math.abs(origRgb[i + 2] - outRgb[i + 2]));
      if (d > backMaxDiff) backMaxDiff = d;
    }
  }

  const countDiffInEllipse = (el) => {
    let changed = 0;
    const x1 = Math.max(0, el.cx - el.rx);
    const x2 = Math.min(W - 1, el.cx + el.rx);
    const y1 = Math.max(0, el.cy - el.ry);
    const y2 = Math.min(H - 1, el.cy + el.ry);
    for (let y = y1; y <= y2; y++) {
      const rowOff = y * W * 3;
      for (let x = x1; x <= x2; x++) {
        const i = rowOff + x * 3;
        if (origRgb[i] !== outRgb[i] || origRgb[i + 1] !== outRgb[i + 1] || origRgb[i + 2] !== outRgb[i + 2]) changed++;
      }
    }
    return changed;
  };
  frontChanged = countDiffInEllipse(plan.front);
  sideChanged = countDiffInEllipse(plan.side);

  return { leftMaxDiff, backMaxDiff, frontChanged, sideChanged };
}

function defaultOutputPath(inputPath) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  if (base.includes('清晰四视图')) {
    return path.join(dir, `${base.replace('清晰四视图', '送模四视图')}.png`);
  }
  return path.join(dir, `${base}_送模四视图.png`);
}

/** Strip clear/blur 4-view tokens and stray edge delimiters from a name or path stem. */
function stripFourViewTokens(raw) {
  return String(raw || '')
    .replace(/(?:[_\-\s]*(?:清晰四视图|送模四视图|四视图))+/gu, '')
    .replace(/^[_\-\s]+|[_\-\s]+$/gu, '');
}

/** Strip clear/blur 4-view markers so split single-view outputs never trigger clear4ViewPatterns. */
export function cleanSplitPrefix(inputPath) {
  const base = path.basename(String(inputPath || ''), path.extname(String(inputPath || '')));
  return stripFourViewTokens(base) || '角色';
}

/** Compute 4 non-overlapping column crop rectangles spanning the full canvas width [0..W). */
export function computeSplitCrops(cols, W, H) {
  if (!Array.isArray(cols) || cols.length !== 4) {
    throw new Error('需要 4 栏边界才能拆出单图。');
  }
  const preferEven = W % 2 === 0 && W >= 16;
  const cuts = [];
  for (let i = 0; i < 3; i++) {
    const minCut = Math.max(i + 1, cols[i].x2 + 1);
    const maxCut = Math.min(W - (3 - i), cols[i + 1].x1);
    let cut = Math.round((cols[i].x2 + 1 + cols[i + 1].x1) / 2);
    if (preferEven) cut = Math.round(cut / 2) * 2;
    if (minCut <= maxCut) {
      cut = Math.max(minCut, Math.min(maxCut, cut));
      if (preferEven && cut % 2 !== 0) {
        if (cut + 1 <= maxCut) cut += 1;
        else if (cut - 1 >= minCut) cut -= 1;
      }
    } else {
      const prev = i > 0 ? cuts[i - 1] + (preferEven ? 2 : 1) : (preferEven ? 2 : 1);
      cut = Math.max(prev, Math.min(W - (3 - i) * (preferEven ? 2 : 1), cut));
    }
    cuts.push(cut);
  }
  const bounds = [0, ...cuts, W];
  const keys = ['face', 'front', 'side', 'back'];
  const crops = {};
  for (let i = 0; i < 4; i++) {
    crops[keys[i]] = { x: bounds[i], y: 0, w: bounds[i + 1] - bounds[i], h: H };
  }
  return crops;
}

function planSplitFiles(input, output, { splitDir, splitPrefix, blurSplitFaces, neutralBg, padBg }) {
  const prefix = stripFourViewTokens(splitPrefix) || cleanSplitPrefix(input);
  if (/[/\\]/u.test(prefix)) throw new Error('拆图前缀禁止包含目录分隔符');
  const outDir = path.resolve(splitDir || path.join(path.dirname(output), `${prefix}_单图送模`));
  const names = { face: '脸部特写', front: '正面全身', side: '侧面全身', back: '背面全身' };
  const specs = Object.entries(names).map(([key, name]) => {
    const blur = blurSplitFaces && (key === 'front' || key === 'side');
    const stem = path.join(outDir, `${prefix}_${name}${blur ? '_面部模糊' : ''}`);
    return {
      key,
      src: blur ? output : input,
      file: stem + '.png',
      paddedFile: padBg ? stem + '_扩边送模.png' : null,
      neutralFile: neutralBg ? stem + '_中性灰送模.png' : null,
    };
  });
  return { outDir, prefix, specs };
}

function checkOutputPaths(input, outputs) {
  const paths = new Set();
  const ids = new Set();
  for (const file of [input, ...outputs.filter(Boolean)]) {
    const stat = file === input ? fs.statSync(file, { bigint: true })
      : fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (file !== input && stat && (stat.isSymbolicLink() || stat.nlink > 1n)) {
      throw new Error(`禁止写入符号链接或多重硬链接输出：${file}`);
    }
    const id = stat?.ino ? stat.dev + ':' + stat.ino : null;
    let ancestor = file;
    while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
    const actual = path.join(fs.realpathSync(ancestor), path.relative(ancestor, file));
    const canonical = process.platform === 'win32' ? actual.toLowerCase() : actual;
    if (paths.has(canonical) || (id && ids.has(id))) {
      throw new Error(`输出路径禁止与输入原图相同或与其他输出重合：${file}`);
    }
    paths.add(canonical);
    if (id) ids.add(id);
  }
}

function measuredSplitSize(file, key, w, h, ffprobe) {
  const { width, height } = probeImageSize(file, ffprobe);
  if (width !== w || height !== h) {
    throw new Error(`单图裁切尺寸异常 (${key}): ${width}x${height} != ${w}x${h}`);
  }
  const bytes = fs.statSync(file).size;
  return { width, height, ...imageReadiness(width, height, bytes), bytes, sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)) };
}

export function commitSplitImages(images, sheet) {
  const writes = [];
  for (const { targetPath, content } of images) {
    if (!fs.existsSync(targetPath)) {
      writes.push({ targetPath, content, expectedSha256: null });
    } else if (!fs.readFileSync(targetPath).equals(content)) {
      throw Error('已有拆图与本次内容不同，禁止覆盖旧图，请另选拆图前缀或目录：' + targetPath);
    }
  }
  if (sheet) writes.push(sheet);
  commitFileBatchAtomically(writes);
}

const NEUTRAL_BG_DEPRECATION_WARNING = '--neutral-bg 已弃用（#7F7F7F 为 8-bit 50% 灰，非摄影 18% 灰 #767676，且阈值抠图易损伤白衣与浅色发丝）；默认请直挂无损原图，窄条扩边请改用 --pad-bg，暗场灰底须在生图阶段原生直出。';

function exportPaddedImage(srcFile, dstFile, w, h, ffmpeg) {
  // 按原图实测背景色无损扩边至偶数分辨率且满足 padW >= h * 0.65，零像素篡改原画芯。
  const padW = Math.ceil(Math.max(w, h * 0.65) / 2) * 2;
  const padH = Math.ceil(h / 2) * 2;
  const ox = Math.floor((padW - w) / 2);
  const oy = Math.floor((padH - h) / 2);
  const rawRgb = execFileSync(ffmpeg, [
    '-v', 'error', '-i', srcFile, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { maxBuffer: Math.max(16 * 1024 * 1024, w * h * 4) });
  const bg = detectBackgroundColor(rawRgb, w, h);
  const outRgb = Buffer.allocUnsafe(padW * padH * 3);
  for (let i = 0; i < outRgb.length; i += 3) {
    outRgb[i] = bg[0];
    outRgb[i + 1] = bg[1];
    outRgb[i + 2] = bg[2];
  }
  const rowBytes = w * 3;
  for (let y = 0; y < h; y++) {
    const srcStart = y * rowBytes;
    const dstStart = ((y + oy) * padW + ox) * 3;
    rawRgb.copy(outRgb, dstStart, srcStart, srcStart + rowBytes);
  }
  execFileSync(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${padW}x${padH}`, '-i', 'pipe:0',
    '-frames:v', '1',
    dstFile,
  ], { input: outRgb });
  return { padW, padH, bg };
}

function exportNeutralGreyImage(srcFile, dstFile, w, h, ffmpeg) {
  // [已弃用] 仅作历史兼容：将连通亮白外底替换为 #7F7F7F（8-bit 50% 灰，非摄影 18% 灰 #767676）；
  // 已移除无连通性全局掏洞并拦截非亮底强抠（防眼白/白衣穿孔与双色套框）。
  const padW = Math.ceil(Math.max(w, h * 0.65) / 2) * 2;
  const padH = Math.ceil(h / 2) * 2;
  const ox = Math.floor((padW - w) / 2);
  const oy = Math.floor((padH - h) / 2);
  const rawRgb = execFileSync(ffmpeg, [
    '-v', 'error', '-i', srcFile, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { maxBuffer: Math.max(16 * 1024 * 1024, w * h * 4) });
  const bg = detectBackgroundColor(rawRgb, w, h);
  const bgMin = Math.min(bg[0], bg[1], bg[2]);
  if (bgMin < 195) {
    throw new Error(`输入图实测底色 RGB(${bg.join(',')}) 非亮白底，--neutral-bg 禁止对非亮底强抠（防双色套框）；请直接送原图或改用 --pad-bg 无损扩边。`);
  }
  const refBg = bg;
  const bgDist = (idx) => {
    const p = idx * 3;
    return Math.max(
      Math.abs(rawRgb[p] - refBg[0]),
      Math.abs(rawRgb[p + 1] - refBg[1]),
      Math.abs(rawRgb[p + 2] - refBg[2]),
    );
  };
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let qHead = 0;
  let qTail = 0;
  const CORE_BG_DIST = 22;
  const HALO_MAX_DIST = 78;
  const enqueue = (x, y) => {
    const idx = y * w + x;
    if (visited[idx] || bgDist(idx) > CORE_BG_DIST) return;
    visited[idx] = 1;
    queue[qTail++] = idx;
  };
  for (let x = 0; x < w; x++) { enqueue(x, 0); enqueue(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { enqueue(0, y); enqueue(w - 1, y); }
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < w) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < h) enqueue(x, y + 1);
  }
  const nearBgRing = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x;
      if (visited[idx]) continue;
      let touchesBg = false;
      for (let dy = -2; dy <= 2 && !touchesBg; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx >= 0 && nx < w && visited[ny * w + nx]) {
            touchesBg = true;
            break;
          }
        }
      }
      if (touchesBg) nearBgRing[idx] = 1;
    }
  }
  const outRgb = Buffer.alloc(padW * padH * 3, 0x7F);
  for (let y = 0; y < h; y++) {
    const rowSrc = y * w;
    const rowDst = (y + oy) * padW + ox;
    for (let x = 0; x < w; x++) {
      const idx = rowSrc + x;
      if (visited[idx]) continue;
      const sp = idx * 3;
      const dp = (rowDst + x) * 3;
      let r = rawRgb[sp];
      let g = rawRgb[sp + 1];
      let b = rawRgb[sp + 2];
      if (nearBgRing[idx]) {
        const d = bgDist(idx);
        if (d < HALO_MAX_DIST) {
          const alpha = Math.max(0.08, Math.min(1, (d - CORE_BG_DIST * 0.5) / (HALO_MAX_DIST - CORE_BG_DIST * 0.5)));
          const unmix = (c, bgC) => Math.max(0, Math.min(255, Math.round((c - (1 - alpha) * bgC) / alpha)));
          const fgR = unmix(r, refBg[0]);
          const fgG = unmix(g, refBg[1]);
          const fgB = unmix(b, refBg[2]);
          r = Math.round(fgR * alpha + 0x7F * (1 - alpha));
          g = Math.round(fgG * alpha + 0x7F * (1 - alpha));
          b = Math.round(fgB * alpha + 0x7F * (1 - alpha));
        }
      }
      outRgb[dp] = r;
      outRgb[dp + 1] = g;
      outRgb[dp + 2] = b;
    }
  }
  execFileSync(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${padW}x${padH}`, '-i', 'pipe:0',
    '-frames:v', '1',
    dstFile,
  ], { input: outRgb });
  return { padW, padH };
}

function splitFourViewOutputs({ outDir, prefix, specs }, cols, W, H, ffmpeg, ffprobe, tempDir) {
  const crops = computeSplitCrops(cols, W, H);
  const images = [];
  const files = {};
  const sizes = {};
  const paddedFiles = {};
  const paddedSizes = {};
  const neutralFiles = {};
  const neutralSizes = {};
  for (const spec of specs) {
    const s = { ...spec, crop: crops[spec.key], file: path.join(tempDir, spec.key + '.png') };
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', s.src,
      '-vf', `format=rgb24,crop=${s.crop.w}:${s.crop.h}:${s.crop.x}:${s.crop.y}`,
      '-frames:v', '1',
      s.file,
    ]);
    files[s.key] = spec.file;
    sizes[s.key] = measuredSplitSize(s.file, s.key, s.crop.w, s.crop.h, ffprobe);
    images.push({ targetPath: spec.file, content: fs.readFileSync(s.file) });

    if (s.paddedFile) {
      const pFile = path.join(tempDir, spec.key + '_padded.png');
      const { padW, padH } = exportPaddedImage(s.file, pFile, s.crop.w, s.crop.h, ffmpeg);
      paddedFiles[s.key] = spec.paddedFile;
      paddedSizes[s.key] = measuredSplitSize(pFile, s.key, padW, padH, ffprobe);
      images.push({ targetPath: spec.paddedFile, content: fs.readFileSync(pFile) });
    }

    if (s.neutralFile) {
      const nFile = path.join(tempDir, spec.key + '_neutral.png');
      const { padW, padH } = exportNeutralGreyImage(s.file, nFile, s.crop.w, s.crop.h, ffmpeg);
      neutralFiles[s.key] = spec.neutralFile;
      neutralSizes[s.key] = measuredSplitSize(nFile, s.key, padW, padH, ffprobe);
      images.push({ targetPath: spec.neutralFile, content: fs.readFileSync(nFile) });
    }
  }
  return {
    images,
    info: {
      dir: outDir,
      prefix,
      crops,
      files,
      sizes,
      ...(Object.keys(paddedFiles).length ? { paddedFiles, paddedSizes } : {}),
      ...(Object.keys(neutralFiles).length ? { neutralFiles, neutralSizes } : {}),
    },
  };
}

function buildCropPreview(origPath, outPath, previewPath, W, H, plan, ffmpeg) {
  const makeCropSpec = (el) => {
    const cw = Math.min(W, Math.max(120, Math.round(el.rx * 3.6)));
    const ch = Math.min(H, Math.max(120, Math.round(el.ry * 3.6)));
    const cx = Math.max(0, Math.min(W - cw, el.cx - Math.floor(cw / 2)));
    const cy = Math.max(0, Math.min(H - ch, el.cy - Math.floor(ch / 2)));
    return { cw, ch, cx, cy };
  };
  const fc = makeCropSpec(plan.front);
  const sc = makeCropSpec(plan.side);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '4vblur-'));
  try {
    const fOrig = path.join(tmpDir, 'f0.png');
    const fOut = path.join(tmpDir, 'f1.png');
    const sOrig = path.join(tmpDir, 's0.png');
    const sOut = path.join(tmpDir, 's1.png');
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', origPath, '-vf', `crop=${fc.cw}:${fc.ch}:${fc.cx}:${fc.cy},scale=360:360:flags=lanczos`, fOrig]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${fc.cw}:${fc.ch}:${fc.cx}:${fc.cy},scale=360:360:flags=lanczos`, fOut]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', origPath, '-vf', `crop=${sc.cw}:${sc.ch}:${sc.cx}:${sc.cy},scale=360:360:flags=lanczos`, sOrig]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${sc.cw}:${sc.ch}:${sc.cx}:${sc.cy},scale=360:360:flags=lanczos`, sOut]);
    fs.mkdirSync(path.dirname(previewPath), { recursive: true });
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', fOrig, '-i', fOut, '-i', sOrig, '-i', sOut,
      '-filter_complex', 'xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0',
      previewPath,
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Generate a video-safe 4-view sheet by blurring only the small front and side faces at native resolution. */
export function makeVideoSafeFourView({
  inputPath,
  outputPath = null,
  sigma = null,
  sideDir = 'auto',
  front = null,
  side = null,
  previewPath = null,
  split = false,
  blurSplitFaces = true,
  padBg = false,
  neutralBg = false,
  splitDir = null,
  splitPrefix = null,
} = {}) {
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`输入图片不存在: ${inputPath}`);
  }
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath || defaultOutputPath(absIn));
  if (padBg && !split && !splitDir) {
    throw Error('--pad-bg 只用于单图。四视图请搭配 --split 或 --split-dir，独立单图请使用 --single。');
  }
  const splitPlan = (split || splitDir)
    ? planSplitFiles(absIn, absOut, { splitDir, splitPrefix, blurSplitFaces, neutralBg, padBg }) : null;
  checkOutputPaths(absIn, [
    absOut, previewPath && path.resolve(previewPath),
    ...(splitPlan?.specs.flatMap(s => [s.file, s.paddedFile, s.neutralFile]) || []),
  ]);
  const sheetHash = splitPlan && fs.existsSync(absOut) ? 文件摘要(absOut).sha256 : null;
  const { ffmpeg, ffprobe } = resolveMediaTools();
  const { width: W, height: H } = probeImageSize(absIn, ffprobe);
  const origRgb = decodeRgb24(absIn, ffmpeg);

  const plan = computeFaceBlurPlan(origRgb, W, H, { sideDir, front, side });
  const usedSigma = Number.isFinite(sigma) && sigma > 0 ? sigma : Math.max(6, Math.round(W * 0.0095));

  const xGateMin = plan.protectLeftEndX + 1;
  const xGateMax = plan.protectRightStartX - 1;
  const lumExpr = `if(between(X,${xGateMin},${xGateMax}),255*max(clip(1.6-1.6*hypot((X-${plan.front.cx})/${plan.front.rx},(Y-${plan.front.cy})/${plan.front.ry}),0,1),clip(1.6-1.6*hypot((X-${plan.side.cx})/${plan.side.rx},(Y-${plan.side.cy})/${plan.side.ry}),0,1)),0)`;
  const filterComplex = `split[a][b];[b]gblur=sigma=${usedSigma}[blur];color=c=black:s=${W}x${H}:r=1,format=gray,geq=lum='${lumExpr}'[mask];[blur][mask]alphamerge[bmask];[a][bmask]overlay=shortest=1:format=rgb`;

  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpOut = path.join(
    path.dirname(absOut),
    `.tmp_4view_${process.pid}_${Date.now()}_${path.basename(absOut)}`,
  );
  let diff, splitInfo = null;
  try {
    execFileSync(ffmpeg, [
      '-y', '-v', 'error',
      '-i', absIn,
      '-filter_complex', filterComplex,
      '-frames:v', '1',
      tmpOut,
    ]);

    const outSizeInfo = probeImageSize(tmpOut, ffprobe);
    if (outSizeInfo.width !== W || outSizeInfo.height !== H) {
      throw new Error(`分辨率漂移: ${W}x${H} -> ${outSizeInfo.width}x${outSizeInfo.height}`);
    }
    const outRgb = decodeRgb24(tmpOut, ffmpeg);
    diff = verifyPixelDiff(origRgb, outRgb, W, H, plan);
    if (diff.leftMaxDiff !== 0 || diff.backMaxDiff !== 0) {
      throw new Error(`保护区像素受损! leftMaxDiff=${diff.leftMaxDiff}, backMaxDiff=${diff.backMaxDiff}`);
    }
    if (diff.frontChanged === 0 || diff.sideChanged === 0) {
      throw new Error(`目标小脸未生效! frontChanged=${diff.frontChanged}, sideChanged=${diff.sideChanged}`);
    }
    if (splitPlan) {
      const stage = fs.mkdtempSync(path.join(os.tmpdir(), '4vsplit-'));
      try {
        for (const spec of splitPlan.specs) if (spec.src === absOut) spec.src = tmpOut;
        const { images, info } = splitFourViewOutputs(splitPlan, plan.cols, W, H, ffmpeg, ffprobe, stage);
        commitSplitImages(images, { targetPath: absOut, content: fs.readFileSync(tmpOut), expectedSha256: sheetHash });
        splitInfo = info;
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    } else fs.renameSync(tmpOut, absOut);
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }

  if (previewPath) {
    buildCropPreview(absIn, absOut, path.resolve(previewPath), W, H, plan, ffmpeg);
  }

  const warnings = [];
  if (neutralBg) warnings.push(NEUTRAL_BG_DEPRECATION_WARNING);
  if (Math.abs(W * 9 / (H * 16) - 1) > 0.01) warnings.push(`母版 ${W}×${H} 偏离 16:9，请核对版式。`);
  if (Math.min(...plan.bg) < 245) warnings.push(`边角采样 RGB(${plan.bg.join(',')})，请核对母版底色是否符合本剧要求。原生灰底无需换白。`);
  if (plan.usedColumnFallback) {
    warnings.push('四栏投影存在粘连，已回退默认比例切分（请肉眼检查裁切边是否擦到手肘/发梢）');
  } else {
    const back = plan.cols[3];
    let bottom = H - 3;
    for (; bottom >= 2; bottom--) {
      let found = false;
      for (let x = back.x1; x <= back.x2; x++) {
        if (isFg(origRgb, (bottom * W + x) * 3, plan.bg)) { found = true; break; }
      }
      if (found) break;
    }
    const feet = [plan.frontInfo.figBottom, plan.sideInfo.figBottom, bottom];
    if (Math.max(...feet) - Math.min(...feet) > H * 0.03) {
      warnings.push(`正、侧、背三栏下沿为 ${feet.join('/')}px，请核对脚底基线。`);
    }
  }
  function checkSize(file, size) {
    const name = path.basename(file);
    if (size.belowMinDim300) warnings.push(name + ' 短边 ' + size.minEdgePx + 'px < 300px，不可送模，须补 ≥768px 纯白底独立单视角图。');
    else if (size.belowPreferred768) warnings.push(`${name} 短边 ${size.minEdgePx}px，优先使用 ≥768px 独立图。`);
    if (imageTooLarge(size.bytes)) warnings.push(`${name} 达到 10 MiB，不可送模。`);
  }
  for (const [key, size] of Object.entries(splitInfo?.sizes || {})) checkSize(splitInfo.files[key], size);
  for (const [key, size] of Object.entries(splitInfo?.paddedSizes || {})) checkSize(splitInfo.paddedFiles[key], size);
  for (const [key, size] of Object.entries(splitInfo?.neutralSizes || {})) checkSize(splitInfo.neutralFiles[key], size);
  const bytes = fs.statSync(absOut).size;
  return {
    ok: true,
    input: absIn,
    output: absOut,
    width: W,
    height: H,
    bytes,
    sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)),
    sizeOver10MiB: imageTooLarge(bytes),
    sigma: usedSigma,
    sideDir: plan.sideDir,
    warnings,
    frontEllipse: plan.front,
    sideEllipse: plan.side,
    protectedBounds: { leftMaxX: plan.protectLeftEndX, backMinX: plan.protectRightStartX },
    diff,
    preview: previewPath ? path.resolve(previewPath) : null,
    split: splitInfo,
  };
}

function defaultSingleOutputPath(inputPath) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext).replace(/(?:_面部模糊)+$/u, '');
  return path.join(dir, `${base}_面部模糊.png`);
}

/** Auto-compute face blur ellipse & lower-body protection line for a standalone single-view full-body image. */
export function computeSingleViewFaceBlurPlan(rgb, W, H, options = {}) {
  const bg = detectBackgroundColor(rgb, W, H);
  const headInfo = getColumnHeadInfo(rgb, W, H, bg, 2, Math.max(2, W - 3));
  const { figTop, figH } = headInfo;
  const bandY1 = Math.max(2, figTop + Math.round(figH * 0.032));
  const bandY2 = Math.min(H - 2, figTop + Math.round(figH * 0.132));
  let sx1 = W, sx2 = 0, sy1 = H, sy2 = 0, sumX = 0, sumY = 0, cnt = 0;
  let bandHx1 = W, bandHx2 = 0;
  for (let y = bandY1; y <= bandY2; y++) {
    const rowOff = y * W * 3;
    for (let x = 2; x < W - 2; x++) {
      const i = rowOff + x * 3;
      if (!isFg(rgb, i, bg)) continue;
      if (x < bandHx1) bandHx1 = x;
      if (x > bandHx2) bandHx2 = x;
      const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
      if (r >= 132 && g >= 85 && b >= 60 && r > g && g >= b - 10 && (r - g) >= 8 && (r - b) >= 16
        && !(g > r * 0.86 && b < 85 && (r - b) > 100)) {
        if (x < sx1) sx1 = x;
        if (x > sx2) sx2 = x;
        if (y < sy1) sy1 = y;
        if (y > sy2) sy2 = y;
        sumX += x;
        sumY += y;
        cnt++;
      }
    }
  }
  const faceBox = cnt >= 25
    ? { x1: sx1, x2: sx2, y1: sy1, y2: sy2, avgX: sumX / cnt, avgY: sumY / cnt, headMidX: bandHx1 <= bandHx2 ? (bandHx1 + bandHx2) / 2 : (headInfo.x1 + headInfo.x2) / 2 }
    : (headInfo.skinBox
      ? { ...headInfo.skinBox, headMidX: (headInfo.x1 + headInfo.x2) / 2 }
      : null);

  const baseName = path.basename(String(options.inputPath || ''));
  const explicitMode = String(options.viewMode || 'auto').trim().toLowerCase();
  let viewMode = explicitMode === 'front' || explicitMode === 'side' ? explicitMode : 'auto';
  if (viewMode === 'auto') {
    if (/侧面/u.test(baseName) || options.sideDir === 'left' || options.sideDir === 'right') viewMode = 'side';
    else if (/正面/u.test(baseName)) viewMode = 'front';
    else if (faceBox && Math.abs(faceBox.avgX - faceBox.headMidX) > Math.max(12, (headInfo.x2 - headInfo.x1) * 0.14)) {
      viewMode = 'side';
    } else viewMode = 'front';
  }
  const sideDir = viewMode === 'side'
    ? ((options.sideDir === 'left' || options.sideDir === 'right')
      ? options.sideDir
      : (faceBox ? (faceBox.avgX < faceBox.headMidX ? 'left' : 'right') : detectSideFacing(rgb, W, bg, headInfo, 'auto')))
    : 'front';
  const rBase = figH * (viewMode === 'side' ? 0.046 : 0.044);
  let autoFace;
  if (viewMode === 'side') {
    const rx = Math.min(figH * 0.064, Math.max(rBase, faceBox ? (faceBox.x2 - faceBox.x1) * 0.48 : rBase));
    const ry = Math.min(figH * 0.078, Math.max(figH * 0.052, faceBox ? (faceBox.y2 - faceBox.y1) * 0.56 : rBase * 1.15));
    autoFace = clampEllipse(faceBox ? {
      cx: sideDir === 'right'
        ? Math.max(faceBox.avgX, faceBox.x2 - rx * 0.72)
        : Math.min(faceBox.avgX, faceBox.x1 + rx * 0.72),
      cy: faceBox.avgY,
      rx,
      ry,
    } : {
      cx: sideDir === 'right' ? headInfo.x2 - rx * 0.85 : headInfo.x1 + rx * 0.85,
      cy: headInfo.y1 + Math.max(16, headInfo.y2 - headInfo.y1) * 0.58,
      rx,
      ry,
    }, 0, W - 1, H);
  } else {
    const rx = Math.min(figH * 0.074, Math.max(rBase, faceBox ? (faceBox.x2 - faceBox.x1) * 0.56 : rBase));
    const ry = Math.min(figH * 0.080, Math.max(figH * 0.052, faceBox ? (faceBox.y2 - faceBox.y1) * 0.58 : rBase * 1.12));
    autoFace = clampEllipse(faceBox ? {
      cx: ((faceBox.x1 + faceBox.x2) / 2) * 0.4 + faceBox.avgX * 0.6,
      cy: faceBox.avgY + figH * 0.004,
      rx,
      ry,
    } : {
      cx: (headInfo.x1 + headInfo.x2) / 2,
      cy: headInfo.y1 + Math.max(16, headInfo.y2 - headInfo.y1) * 0.58,
      rx,
      ry,
    }, 0, W - 1, H);
  }
  const face = options.face ? clampEllipse(options.face, 0, W - 1, H) : autoFace;
  const protectBelowY = Math.min(H - 1, face.cy + face.ry + 4);
  return { bg, headInfo, viewMode, sideDir, face, protectBelowY, placement: options.face ? 'manual' : 'estimated' };
}

function buildSingleCropPreview(origPath, outPath, previewPath, W, H, el, ffmpeg) {
  const cw = Math.min(W, Math.max(140, Math.round(el.rx * 3.8)));
  const ch = Math.min(H, Math.max(140, Math.round(el.ry * 3.8)));
  const cx = Math.max(0, Math.min(W - cw, el.cx - Math.floor(cw / 2)));
  const cy = Math.max(0, Math.min(H - ch, el.cy - Math.floor(ch / 2)));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '1vblur-'));
  try {
    const f0 = path.join(tmpDir, 'f0.png');
    const f1 = path.join(tmpDir, 'f1.png');
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', origPath, '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=360:360:flags=lanczos`, f0]);
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', outPath, '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=360:360:flags=lanczos`, f1]);
    fs.mkdirSync(path.dirname(previewPath), { recursive: true });
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', f0, '-i', f1, '-filter_complex', 'hstack=inputs=2', previewPath]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Generate a face-blurred standalone single-view character image while preserving torso/wardrobe pixels at 0 drift. */
export function makeVideoSafeSingleView({
  inputPath,
  outputPath = null,
  sigma = null,
  sideDir = 'auto',
  viewMode = 'auto',
  face = null,
  previewPath = null,
  padBg = false,
  neutralBg = false,
} = {}) {
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`输入图片不存在: ${inputPath}`);
  }
  if (/背面全身/u.test(path.basename(String(inputPath))) && !face) {
    throw new Error(`背面全身无需面部模糊打码: ${inputPath}`);
  }
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath || defaultSingleOutputPath(absIn));
  const outStem = path.join(path.dirname(absOut), path.basename(absOut, path.extname(absOut)));
  const paddedOut = padBg ? `${outStem}_扩边送模.png` : null;
  const neutralOut = neutralBg ? `${outStem}_中性灰送模.png` : null;
  checkOutputPaths(absIn, [absOut, paddedOut, neutralOut, previewPath && path.resolve(previewPath)]);

  const { ffmpeg, ffprobe } = resolveMediaTools();
  const { width: W, height: H } = probeImageSize(absIn, ffprobe);
  const origRgb = decodeRgb24(absIn, ffmpeg);
  const plan = computeSingleViewFaceBlurPlan(origRgb, W, H, { viewMode, sideDir, face, inputPath: absIn });
  const usedSigma = Number.isFinite(sigma) && sigma > 0 ? sigma : Math.max(12, Math.round(plan.headInfo.figH * 0.024));
  const el = plan.face;
  const lumExpr = `if(lt(Y,${plan.protectBelowY}),255*clip(2.35-2.35*hypot((X-${el.cx})/${el.rx},(Y-${el.cy})/${el.ry}),0,1),0)`;
  const filterComplex = `split[a][b];[b]gblur=sigma=${usedSigma}[blur];color=c=black:s=${W}x${H}:r=1,format=gray,geq=lum='${lumExpr}'[mask];[blur][mask]alphamerge[bmask];[a][bmask]overlay=shortest=1:format=rgb`;

  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const tmpOut = path.join(path.dirname(absOut), `.tmp_1view_${process.pid}_${Date.now()}_${path.basename(absOut)}`);
  let lowerBodyMaxDiff = 0;
  let faceChanged = 0;
  let paddedSize = null;
  let neutralSize = null;
  try {
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', absIn, '-filter_complex', filterComplex, '-frames:v', '1', tmpOut]);
    const outSize = probeImageSize(tmpOut, ffprobe);
    if (outSize.width !== W || outSize.height !== H) {
      throw new Error(`分辨率漂移: ${W}x${H} -> ${outSize.width}x${outSize.height}`);
    }
    const outRgb = decodeRgb24(tmpOut, ffmpeg);
    for (let y = plan.protectBelowY; y < H; y++) {
      const rowOff = y * W * 3;
      for (let x = 0; x < W; x++) {
        const i = rowOff + x * 3;
        const d = Math.max(Math.abs(origRgb[i] - outRgb[i]), Math.abs(origRgb[i + 1] - outRgb[i + 1]), Math.abs(origRgb[i + 2] - outRgb[i + 2]));
        if (d > lowerBodyMaxDiff) lowerBodyMaxDiff = d;
      }
    }
    const x1 = Math.max(0, el.cx - el.rx), x2 = Math.min(W - 1, el.cx + el.rx);
    const y1 = Math.max(0, el.cy - el.ry), y2 = Math.min(H - 1, el.cy + el.ry);
    for (let y = y1; y <= y2; y++) {
      const rowOff = y * W * 3;
      for (let x = x1; x <= x2; x++) {
        const i = rowOff + x * 3;
        if (origRgb[i] !== outRgb[i] || origRgb[i + 1] !== outRgb[i + 1] || origRgb[i + 2] !== outRgb[i + 2]) faceChanged++;
      }
    }
    if (lowerBodyMaxDiff !== 0) {
      throw new Error(`单图躯干保护区像素受损! lowerBodyMaxDiff=${lowerBodyMaxDiff}`);
    }
    if (faceChanged === 0) {
      throw new Error(`单图目标面部未生效! faceChanged=0`);
    }
    if (paddedOut || neutralOut) {
      const tmpPadded = paddedOut ? `${tmpOut}.padded.png` : null;
      const tmpNeutral = neutralOut ? `${tmpOut}.neutral.png` : null;
      try {
        const batch = [{ targetPath: absOut, content: fs.readFileSync(tmpOut) }];
        if (paddedOut) {
          const { padW, padH } = exportPaddedImage(tmpOut, tmpPadded, W, H, ffmpeg);
          paddedSize = measuredSplitSize(tmpPadded, 'single', padW, padH, ffprobe);
          batch.push({ targetPath: paddedOut, content: fs.readFileSync(tmpPadded) });
        }
        if (neutralOut) {
          const { padW, padH } = exportNeutralGreyImage(tmpOut, tmpNeutral, W, H, ffmpeg);
          neutralSize = measuredSplitSize(tmpNeutral, 'single', padW, padH, ffprobe);
          batch.push({ targetPath: neutralOut, content: fs.readFileSync(tmpNeutral) });
        }
        commitSplitImages(batch);
      } finally {
        if (tmpPadded) fs.rmSync(tmpPadded, { force: true });
        if (tmpNeutral) fs.rmSync(tmpNeutral, { force: true });
      }
    } else {
      commitSplitImages([{ targetPath: absOut, content: fs.readFileSync(tmpOut) }]);
    }
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }

  if (previewPath) {
    buildSingleCropPreview(absIn, absOut, path.resolve(previewPath), W, H, el, ffmpeg);
  }

  const bytes = fs.statSync(absOut).size;
  const readiness = imageReadiness(W, H, bytes);
  const warnings = [];
  if (plan.placement === 'estimated' && !previewPath) warnings.push('自动框未核眼口。新画风首例、Q 版或异形请用 --preview 对照，必要时 --face 手调。');
  if (neutralBg) warnings.push(NEUTRAL_BG_DEPRECATION_WARNING);
  if (Math.min(...plan.bg) < 245) warnings.push(`边角采样 RGB(${plan.bg.join(',')})，请核对单图底色是否符合本剧要求。原生灰底无需换白。`);
  if (readiness.belowMinDim300) warnings.push(`${path.basename(absOut)} 短边 ${readiness.minEdgePx}px < 300px，不可送模。`);
  else if (readiness.belowPreferred768) warnings.push(`${path.basename(absOut)} 短边 ${readiness.minEdgePx}px，优先使用 ≥768px 独立单视角图。`);
  if (imageTooLarge(bytes)) warnings.push(`${path.basename(absOut)} 达到 10 MiB，不可送模。`);
  const checkDerivedSize = (file, size) => {
    if (!file || !size) return;
    const name = path.basename(file);
    if (size.belowMinDim300) warnings.push(`${name} 短边 ${size.minEdgePx}px < 300px，不可送模。`);
    else if (size.belowPreferred768) warnings.push(`${name} 短边 ${size.minEdgePx}px，优先使用 ≥768px 独立单视角图。`);
    if (imageTooLarge(size.bytes)) warnings.push(`${name} 达到 10 MiB，不可送模。`);
  };
  checkDerivedSize(paddedOut, paddedSize);
  checkDerivedSize(neutralOut, neutralSize);

  return {
    ok: true,
    mode: 'single',
    input: absIn,
    output: absOut,
    paddedOutput: paddedOut,
    paddedSize,
    neutralOutput: neutralOut,
    neutralSize,
    width: W,
    height: H,
    bytes,
    sizeMiB: Number((bytes / (1024 * 1024)).toFixed(2)),
    sizeOver10MiB: imageTooLarge(bytes),
    ...readiness,
    sigma: usedSigma,
    viewMode: plan.viewMode,
    sideDir: plan.sideDir,
    faceEllipse: plan.face,
    protectBelowY: plan.protectBelowY,
    diff: { lowerBodyMaxDiff, faceChanged },
    warnings,
    preview: previewPath ? path.resolve(previewPath) : null,
  };
}

// === 关键帧（KF）生图参考完整性自动核验门禁 ===

const ESCAPE_RE = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function walkImageFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkImageFiles(abs));
    else if (ent.isFile() && /\.(?:png|jpe?g|webp)$/iu.test(ent.name)) out.push(abs);
  }
  return out;
}

function buildPropEntryFromFile(baseName) {
  const stem = baseName.replace(/\.(?:png|jpe?g|webp)$/iu, '');
  if (/设定板/u.test(stem) && /与/u.test(stem)) return null;
  if (/完好与崩刃双态/u.test(stem)) return null;
  const idMatch = /^(PROP-?\d+[A-Z]?|P\d+)_(.+)$/iu.exec(stem);
  const propId = idMatch ? idMatch[1].toUpperCase().replace(/^PROP(\d)/, 'PROP-$1') : null;
  const rawDesc = idMatch ? idMatch[2] : stem;

  const isBrokenShovel = /崩刃/u.test(rawDesc) && /木铲/u.test(rawDesc);
  const isIntactShovel = /完好/u.test(rawDesc) && /木铲/u.test(rawDesc);
  const isFullPack = /满载行囊/u.test(rawDesc);

  const cleaned = rawDesc
    .replace(/(?:_?(?:[0-9]+K|v\d+|\d{3}|Gemini纹理修图|正式|参考|定版|单品母版|单品净底|单品|单兽净底|正侧单图|三视图母版|三视图定版|三视图|无獠牙三视图|全身母版|正剧外形母版|无字净底|无字写实单品|写实单品|净底母版|总成净底母版|完好态净底|崩刃态净底|合拢正面净底|摊开内页净底|正反净底|右射朝向|A\d+))+$/giu, '')
    .replace(/(?:_?(?:含鞘|块茎|丛|实体|无手_[A-Z]))+$/giu, '');

  const core = cleaned
    .replace(/^(?:[\u4e00-\u9fa5]{2,3}专属_?|[\u4e00-\u9fa5]{2,3}特制_?|[\u4e00-\u9fa5]{2,3}_常态携行_?|[\u4e00-\u9fa5]{2,3}_后期_?|2321_?)+/gu, '')
    .replace(/^(?:特制|自制|初级|中级|高级|异星|异界|空?古法|精压高纯度|超轻高分子|超轻战术防风|超轻战术|超轻|鞣制|四足完整威压|树皮藤蔓捆绑|带土|枝上|PROP_?)+/gu, '')
    .replace(/_/g, '')
    .trim();

  if (!core || core.length < 3 || /物资组套|果瓤修订|分类运输箱|营地包带/u.test(core)) return null;

  const patterns = new Set();
  if (propId && /^PROP-\d+[A-Z]?$/u.test(propId)) patterns.add(ESCAPE_RE(propId));

  if (isBrokenShovel) {
    patterns.add('废木铲');
    patterns.add('(?:崩刃|锯齿豁口)[^，。；\\n]{0,12}木铲');
  } else if (isIntactShovel) {
    patterns.add('完好(?:态)?[^，。；\\n]{0,8}宽头木铲');
  } else if (isFullPack) {
    patterns.add('(?:纳米渔?网)?满载行囊');
  } else {
    const parts = core.split('与').map(s => s.trim()).filter(s => s.length >= 3);
    for (const part of (parts.length ? parts : [core])) {
      if (part === '黑牙猪') {
        patterns.add('黑牙猪(?!皮|后腿|肉|油)');
        continue;
      }
      patterns.add(ESCAPE_RE(part));
      // 提取高辨识度核心名词尾缀（≥4字，或特指3字异兽/单品），逐条收录同义短称而不拆成“陶罐/木棍”等泛词
      for (const alias of [
        '铬锰合金直刀', '合金直刀', '一体纯石短标枪', '纯石短标枪', '石短标枪',
        '纳米碳钛捕巨兽大网', '纳米碳钛捕巨蟒大网', '捕巨兽大网', '捕巨蟒大网', '纳米细丝渔网兜',
        '战术防风点火器', '双直冲点火器', '防风点火器', '微晶矿盐砖', '传送密封匣', '圆肚双陶罐',
        '黑牙猪皮御寒床垫', '黑牙猪皮床垫', '换购申请函', '黑纹食人花', '细齿龙鱼', '青岩巨蜥',
        '三米长尾鱼', '雪白红刺巨蜂', '变异风蛟',
        '风翼鹰', '雷纹鳄', '黑鳞蟒', '斑星鱼', '戎心芋', '银眼狼', '龙鳄鹰',
      ]) {
        if (part.endsWith(alias)) patterns.add(ESCAPE_RE(alias));
      }
    }
  }
  if (!patterns.size) return null;
  const key = propId || core;
  return {
    key,
    label: propId ? `${propId}（${core}）` : core,
    patterns: [...patterns],
    fileStems: [stem, ...(propId ? [propId] : []), core],
  };
}

/** Build named-character & fixed-prop/creature catalog from a project directory (read-only, 0 SQLite access). */
export function buildProjectKfCatalog(projectDir) {
  const charMap = new Map();
  const propMap = new Map();
  if (!projectDir || !fs.existsSync(projectDir)) return { characters: [], props: [] };

  let extraNonCharPrefixes = [];
  let extraExcludeRoleTokens = [];
  try {
    const syncRulePath = path.join(projectDir, '配置', '同步规则.json');
    if (fs.existsSync(syncRulePath)) {
      const rule = JSON.parse(fs.readFileSync(syncRulePath, 'utf8'));
      if (Array.isArray(rule?.kfCatalogNonCharPrefixes)) extraNonCharPrefixes = rule.kfCatalogNonCharPrefixes;
      if (Array.isArray(rule?.kfCatalogExcludeRoleTokens)) extraExcludeRoleTokens = rule.kfCatalogExcludeRoleTokens;
    }
  } catch { /* fallback to built-in generic defaults */ }
  const escRe = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const nonCharPrefixRe = extraNonCharPrefixes.length
    ? new RegExp(`^(?:EP\\d+|${extraNonCharPrefixes.map(escRe).join('|')})`, 'u')
    : /^(?:EP\d+)/u;
  const excludeRoleRe = extraExcludeRoleTokens.length
    ? new RegExp(`(?:系统|意志|${extraExcludeRoleTokens.map(escRe).join('|')})`, 'u')
    : /系统|意志/u;

  const wsAssets = path.join(projectDir, '生产过程', '制作准备', 'Toonflow工作区', '03_资产');
  const charFiles = walkImageFiles(path.join(wsAssets, '角色定妆'));
  for (const abs of charFiles) {
    const base = path.basename(abs);
    if (!/_(?:脸部特写|[正侧背]面全身|清晰四视图|送模四视图|单人净底)/iu.test(base)) continue;
    const rawName = base.replace(/^(?:\d+|CHAR-\d+|EXT-\d+[A-Z]?)_/iu, '').split('_')[0].trim();
    if (!rawName || /^(?:GRP|EXT|\d)/iu.test(rawName) || rawName.length > 6) continue;
    if (nonCharPrefixRe.test(rawName) && !/_(?:脸部特写|[正侧背]面全身|清晰四视图)/iu.test(base)) {
      continue;
    }
    if (!charMap.has(rawName)) charMap.set(rawName, { name: rawName, hasFaceAsset: false, hasBodyAsset: false });
    const entry = charMap.get(rawName);
    if (/_脸部特写/iu.test(base)) entry.hasFaceAsset = true;
    if (/_(?:[正侧背]面全身|单人净底)/iu.test(base)) entry.hasBodyAsset = true;
  }

  const settingDirs = [
    path.join(projectDir, '制作资料', '剧情与设定'),
    path.join(projectDir, '制作资料', '剧情与设定', '角色'),
  ];
  const GENERIC_ROLE_ALIAS_RE = /^(?:男主|女主|主角|反派|老者|专家|教授|部长|室长|总长|主持|主持人|老总|父亲|母亲|爸爸|妈妈|哥哥|妹妹|大叔|医生|军人|护士|参谋)$/u;
  const expandNameVariants = raw => {
    const clean = String(raw || '').trim().replace(/^["']|["']$/g, '').trim();
    if (!clean || clean.length < 2 || clean.length > 8 || excludeRoleRe.test(clean) || GENERIC_ROLE_ALIAS_RE.test(clean)) return [];
    const dotless = clean.replace(/[·•・]/gu, '').trim();
    return dotless && dotless !== clean && dotless.length >= 2 ? [clean, dotless] : [clean];
  };
  for (const ch of charMap.values()) {
    ch.matchTokens = new Set(expandNameVariants(ch.name));
  }
  for (const sDir of settingDirs) {
    if (!fs.existsSync(sDir)) continue;
    for (const fname of fs.readdirSync(sDir).filter(f => f.endsWith('.md'))) {
      if (path.basename(sDir) !== '角色' && !/^CHAR-/iu.test(fname)) continue;
      const txt = fs.readFileSync(path.join(sDir, fname), 'utf8');
      const m = /^name:\s*(.+)$/mu.exec(txt);
      const cname = m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
      if (!cname || cname.length > 8 || excludeRoleRe.test(cname)) continue;
      const aliasList = [];
      const am = /^aliases:\s*\[([^\]]*)\]/mu.exec(txt);
      if (am) {
        for (const part of am[1].split(',')) {
          const al = part.trim().replace(/^["']|["']$/g, '').trim();
          if (al) aliasList.push(al);
        }
      }
      const cardTokens = new Set([
        ...expandNameVariants(cname),
        ...aliasList.flatMap(expandNameVariants),
      ]);
      if (!cardTokens.size) continue;
      // 合并磁盘已有的同人异名条目（如 03_刘芬兰.md aliases:["田母"] 与磁盘 田母_搬后家居_*.png，或 04_田国华.md aliases:["田父"]）
      const hitKeys = [];
      for (const [k, entry] of charMap.entries()) {
        if (cardTokens.has(k) || [...(entry.matchTokens || [])].some(t => cardTokens.has(t))) {
          hitKeys.push(k);
        }
      }
      if (hitKeys.length > 0) {
        const primary = charMap.get(hitKeys[0]);
        for (const t of cardTokens) primary.matchTokens.add(t);
        for (const extraKey of hitKeys.slice(1)) {
          const extra = charMap.get(extraKey);
          if (extra.hasFaceAsset) primary.hasFaceAsset = true;
          if (extra.hasBodyAsset) primary.hasBodyAsset = true;
          for (const t of extra.matchTokens || []) primary.matchTokens.add(t);
          charMap.delete(extraKey);
        }
      } else {
        charMap.set(cname, { name: cname, hasFaceAsset: false, hasBodyAsset: false, matchTokens: cardTokens });
      }
    }
  }

  for (const abs of walkImageFiles(path.join(wsAssets, '道具与怪物'))) {
    const entry = buildPropEntryFromFile(path.basename(abs));
    if (!entry) continue;
    const prev = propMap.get(entry.key);
    if (!prev) {
      propMap.set(entry.key, {
        key: entry.key,
        label: entry.label,
        patterns: new Set(entry.patterns),
        fileStems: new Set(entry.fileStems),
      });
    } else {
      for (const p of entry.patterns) prev.patterns.add(p);
      for (const s of entry.fileStems) prev.fileStems.add(s);
    }
  }

  return {
    characters: [...charMap.values()].map(c => ({
      name: c.name,
      hasFaceAsset: c.hasFaceAsset,
      hasBodyAsset: c.hasBodyAsset,
      matchTokens: [...(c.matchTokens || [c.name])],
    })),
    props: [...propMap.values()].map(p => ({
      key: p.key,
      label: p.label,
      regex: new RegExp([...p.patterns].join('|'), 'iu'),
      fileStems: [...p.fileStems],
    })),
  };
}

function normalizeKfCatalog(catalog, projectDir) {
  if (catalog && (Array.isArray(catalog.characters) || Array.isArray(catalog.props))) {
    const characters = (catalog.characters || [])
      .map(c => {
        if (typeof c === 'string') {
          const dotless = c.replace(/[·•・]/gu, '').trim();
          return { name: c, matchTokens: dotless && dotless !== c ? [c, dotless] : [c] };
        }
        if (!c?.name) return null;
        const baseToks = Array.isArray(c.matchTokens) && c.matchTokens.length ? c.matchTokens : [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])];
        const expanded = new Set();
        for (const t of baseToks) {
          const s = String(t || '').trim();
          if (s.length >= 2) {
            expanded.add(s);
            const dl = s.replace(/[·•・]/gu, '').trim();
            if (dl.length >= 2) expanded.add(dl);
          }
        }
        return { ...c, matchTokens: [...expanded] };
      })
      .filter(Boolean);
    const props = (catalog.props || []).map(p => {
      if (typeof p === 'string') {
        return { key: p, label: p, regex: new RegExp(ESCAPE_RE(p), 'iu'), fileStems: [p] };
      }
      const pats = Array.isArray(p.patterns) && p.patterns.length ? p.patterns.map(x => p.rawRegex ? x : ESCAPE_RE(x)) : [ESCAPE_RE(p.key || p.label)];
      return {
        key: p.key || p.label,
        label: p.label || p.key,
        regex: p.regex instanceof RegExp ? p.regex : new RegExp(pats.join('|'), 'iu'),
        fileStems: p.fileStems || [p.key, p.label].filter(Boolean),
      };
    });
    return { characters, props };
  }
  return buildProjectKfCatalog(projectDir);
}

function stripKfNonOnscreenText(prompt) {
  return String(prompt || '')
    // 剥离显式否定/防穿帮排除分句
    .replace(/(?:严禁|禁止|绝不|绝无|切勿|不得|不可|不要|严守无|绝对无|无任何|不含|屏蔽|排除|零|禁(?!军|区|卫|地|闭|锢))[^，。；！？,\n）)】\]]*/gu, ' ')
    // 剥离“比XX还要庞大/大数倍”尺度比喻句
    .replace(/比[^，。；！？,\n]{1,18}(?:还要|更)?(?:庞大|巨大|大上?|小|快|粗|宽)/gu, ' ')
    // 剥离武器归属修饰前缀（避免从道具名误判物主出镜）
    .replace(/[\u4e00-\u9fa5]{2,3}(?:特制|专属|同款)/gu, ' ');
}

function extractFrameOrLayoutStem(label) {
  return extractKfStem(label) || extractLayoutStem(label);
}
function isLayoutRefLabel(label) {
  const s = String(label || '');
  if (!s.trim() || /(?:^|[^A-Z0-9])(?:KF|IF)[_-]/iu.test(s)) return false;
  return frameUse(s).isLayout;
}

// 仅对导演点名的角色逐处区分。只处理紧邻该姓名的明确标记，不能用一句画外说明抹掉另一处正向描写。
function declaredKfPresence(text, tokens) {
  const names = new RegExp([...tokens].sort((a, b) => b.length - a.length).map(ESCAPE_RE).join('|'), 'gu');
  let result = 'absent';
  for (const m of text.matchAll(names)) {
    const before = text.slice(0, m.index).trimEnd();
    const after = text.slice(m.index + m[0].length).trimStart();
    if (/(?:没有|不画|不出现|不见|无|画外(?:音)?[：:的]?|只听见|只闻)\s*$/u.test(before)
      || /^(?:[〔（【(]?(?:只|仅)?(?:在|位于|留在)?(?:画外|镜外|镜头外)|(?:不|未)(?:入画|出镜|出现|在画面)|的?(?:主观视角|主观镜|第一人称|POV|画外音|声音|喊声))/iu.test(after)) continue;
    if (/(?:留出|预留|空出|供)\s*$/u.test(before)
      && /^(?:即将|待|后续|稍后|接下来)?(?:坐下|落座|站立|站位|入画|进入|使用|放置)?(?:的)?(?:空位|座位|位置|站位|空间|区域|桌前|席位)/u.test(after)) continue;
    if (/^的(?!正脸|侧脸|背影|面部|全身|半身)/u.test(after)) {
      result = 'unclear';
      continue;
    }
    return 'present';
  }
  return result;
}

// 只读出图单头部已指明的项目内导演表。独立依据不能从待查的提示词或参考图反推。
function readKfDirector(header, projectDir, sourceAbs, errors, warnings, supplied) {
  const fallback = { director: supplied ?? '', directorSource: sourceAbs };
  if (!projectDir || !sourceAbs || !header) return fallback;
  const linked = new Set(), selected = new Set();
  let explicit = false;
  for (const line of header.split(/\r?\n/u)) {
    const field = /^\s*(?:[-*]\s*)?(依据|导演分镜表?)\s*[:：](.*)$/u.exec(line.replaceAll('**', ''));
    if (!field) continue;
    const director = field[1] !== '依据';
    explicit ||= director;
    for (const m of field[2].matchAll(/\[([^\]]+)\]\((?:<([^>]+)>|([^)]+))\)/gu)) {
      const link = (m[2] || m[3]).split('#')[0].trim();
      if (director) selected.add(link);
      else if (/导演分镜|导演表|分镜表/u.test(m[1] + ' ' + path.basename(link))) linked.add(link);
    }
  }
  const links = explicit ? selected : linked;
  if (!links.size && !explicit) return fallback;
  try {
    if (links.size !== 1) throw Error('请在单头给出唯一的导演分镜表链接');
    const file = decodeURIComponent([...links][0]);
    if (/^(?:[\\/]|[a-z]+:)/iu.test(file) || !/\.md$/iu.test(file)) throw Error('仅支持项目内相对路径的 Markdown 表');
    const target = 本地路径(projectDir, path.relative(projectDir, path.resolve(path.dirname(sourceAbs), file)));
    // 即便表格正文由调用方传入，表内图片仍相对导演表所在目录。
    return { director: supplied ?? fs.readFileSync(target, 'utf8'), directorSource: target };
  } catch (e) {
    (explicit ? errors : warnings).push('[KF导演依据] 未能核对必见角色：' + e.message);
    return fallback;
  }
}

function kfShotKey(seg, episode) {
  const m = /^(?:(?:KF|IF|REF_LAYOUT)_)?(?:EP?(\d+)[_-])?S?(\d+)((?:[A-Z][A-Z0-9]*)?(?:-[A-Z0-9]+)*)(?:_START|_END)?$/iu.exec(seg);
  return m ? 'E' + Number(m[1] || episode) + '-S' + Number(m[2]) + (m[3] || '').toUpperCase() : '';
}

function kfOutfitState(raw) {
  const text = raw.replace(/(?:无|未见|没有|未)(?:战损|破损|破洞|破裂|刮破|裂口)/gu, '完好');
  const intact = /完好|战前|无损/u.test(text);
  const damaged = /战损|破损|破洞|裂背|破袖|破衣|撕裂|刮破|撕破|爪裂|破裂|裂口/u.test(text);
  return intact === damaged ? '' : damaged ? '战损' : '完好';
}

// 按槽位核对单视角图。相邻两人、完好底衣加战损细节、上衣撕裂但裤膝完好都不能整段判成一种状态。
function checkKfOutfit(seg, prompt, refs, errors, bound = []) {
  const view = s => /脸部特写|[正侧背]面全身/u.exec(s)?.[0];
  const bodies = refs.map((r, i) => ({
    slot: i + 1, file: path.posix.basename(String(r.file || '').replace(/\\/gu, '/')), label: String(r.label || ''),
    source: path.basename(bound[i]?.同单角色图 || ''),
  })).filter(r => /[正侧背]面全身|单人净底|全身立绘|单人全身|全身净底|后期妆造|战损派生/u.test(r.file + ' ' + r.label + ' ' + r.source));
  if (!bodies.length) return;
  const bySlot = new Map(bodies.map(b => [b.slot, new Set([kfOutfitState(b.label)])]));
  const clauses = prompt.replace(/\{\{\s*ref\s*(\d+)\s*\}\}/giu, '@图片$1').split(/[，。；！？,\n;、]/u);
  for (const clause of clauses) {
    if (!/服装|衣装|冬装|夏装|外套|上衣|夹克|战袍|制服|盔甲|衣袍|长袍|战甲/u.test(clause)) continue;
    const slots = [...clause.matchAll(/@图片\s*(\d+)/gu)].map(m => Number(m[1])).filter(n => bySlot.has(n));
    const slot = slots[0] ?? (bodies.length === 1 ? bodies[0].slot : null);
    if (slot && slots.every(s => s === slot)) bySlot.get(slot).add(kfOutfitState(clause));
  }
  for (const { slot, file, label, source } of bodies) {
    const which = seg + ' 参考 #' + slot + '「' + file + '」';
    const actualView = view(source) || view(file);
    if (actualView && view(label) && actualView !== view(label)) {
      errors.push('[KF角色视角冲突] ' + which + ' 与清单的' + view(label) + '不符');
    }
    const actual = kfOutfitState(source) || kfOutfitState(file);
    // 纯提示词预检没有实物，不把尚未绑定的服装要求当作图源声明。
    if (!actual && !source && bySlot.get(slot).has('战损') && (bound[slot - 1] || kfOutfitState(label) === '战损')) {
      errors.push('[KF角色服装冲突] ' + which + ' 声明战损，实际参考未标状态且未核到同单角色成图');
    }
    if (!actual) continue;
    const conflict = actual === '完好' ? '战损' : '完好';
    if (bySlot.get(slot).has(conflict)) errors.push('[KF角色服装冲突] ' + which + ' 为' + actual + '，清单或提示要求' + conflict);
  }
}

function kfVisibility(markdown, header, items, errors, onlyPending, projectDir) {
  const map = new Map();
  const scopes = [...header.replaceAll('**', '').matchAll(/^[-* \t]*核验范围[：:][ \t]*(.*)$/gmu)].map(m => m[1].trim());
  if (scopes.length > 1 || scopes.some(s => !['整单', '单项'].includes(s))) errors.push('[KF核验范围] 请唯一注明整单或单项');
  const full = scopes.includes('整单') && !onlyPending;
  if (full && !markdown) errors.push('[KF整单] 缺少导演分镜表，不能确认图号是否齐全');
  if (!markdown) return map;
  const episodes = new Set(items.map(x => /(?:KF|IF|REF_LAYOUT)_EP?(\d+)_/iu.exec(x.id || x.label)?.[1]).filter(Boolean).map(Number));
  const boardEpisode = parseEpisodeNumber(markdown.split('\n')[0]);
  const sheetEpisode = parseEpisodeNumber(header) || (episodes.size === 1 ? [...episodes][0] : null);
  if (full && boardEpisode && sheetEpisode && boardEpisode !== sheetEpisode) errors.push('[KF整单] 导演表与出图单集号不一致');
  const episode = boardEpisode || sheetEpisode;
  const required = new Map();
  for (const {seg,line,value} of directorReferenceRows(markdown)) {
    const cell = value.replaceAll('**', '').replace(/<br\s*\/?>/giu, '；');
    const roles = { 必见: new Set(), 画外: new Set(), line };
    for (const part of cell.split(/[；;。]/u)) {
      const m = /^(必见|画外)\s*[:：](.+)$/u.exec(part.trim());
      if (!m) continue;
      for (const name of m[2].split(/[、,，]/u).map(s => s.trim()).filter(Boolean)) roles[m[1]].add(name);
    }
    // 片中镜号可与旧图号错位。写了图号只认所指图，区分首、尾；否则按集号和完整段号匹配。
    const bindings = directorRefs(cell);
    const keys = [...new Set(bindings.map(b => b.id))];
    // 已成图交美术联检逐图核对。出图前也要拦住导演表中互斥的职责。
    for (const key of new Set(bindings.filter(b => b.roleConflict).map(b => b.id))) {
      const item = items.find(i => !i.process && extractFrameOrLayoutStem(i.id || i.label) === key);
      if ((!item && !full) || (onlyPending && item?.pending === false) || (projectDir && item?.output)) continue;
      errors.push('[KF用途冲突] 导演表 L' + line + ' ' + key + ' REF_LAYOUT 布局图不得声明为起幅或尾幅，请改写为布局参考或构图参考');
    }
    // 整单只数参考取舍中明确指定的本集图号。实际末帧接镜没有独立出图任务。
    if (full) for (const key of keys) {
      const ep = /_EP?(\d+)_/iu.exec(key);
      if (!ep || !episode || Number(ep[1]) === episode) required.set(key, line);
    }
    if (!roles.必见.size && !roles.画外.size) continue;
    if (!keys.length) keys.push(kfShotKey(seg, episode));
    for (const key of keys) {
      if (!key) continue;
      const prev = map.get(key);
      if (!prev) map.set(key, roles);
      else map.set(key, { line: prev.line + '、' + line,
        必见: new Set([...prev.必见, ...roles.必见]), 画外: new Set([...prev.画外, ...roles.画外]) });
    }
  }
  if (full) {
    const hasAnyFrameOrLayoutItem = items.some(i => !i.process && (
      extractFrameOrLayoutStem(i.id || i.label) || i.isLayoutRef
      || (i.isKf && !/(?:^|[^A-Z0-9])UI[_-]?\d|片内界面|私域浮卡|全息面板/iu.test(i.label || i.id))
    ));
    if (!required.size && hasAnyFrameOrLayoutItem) errors.push('[KF整单] 导演表参考取舍未识别到本集 KF/IF/REF_LAYOUT 图号，请核对依据');
    const ids = items.filter(i => !i.process && (i.prompt || i.output || (i.mode && i.refs?.length)))
      .map(i => extractFrameOrLayoutStem(i.id || i.label));
    for (const [key, line] of required) {
      const count = ids.filter(id => id === key).length;
      if (count !== 1) errors.push('[KF整单] 导演表 L' + line + ' 所需 ' + key + (count ? ' 重复列出' : ' 缺项'));
    }
  }
  return map;
}

function isKfGenerationLabel(label) {
  const s = String(label || '');
  if (!s.trim()) return false;
  if (isLayoutRefLabel(s)) return false;
  if (/四视图|常驻空景|空景[（(]|\bLOC[_-][A-Z0-9]+.*空景|单品母版|单兽净底|设定板/iu.test(s)) return false;
  if (/(?:^|[^A-Z0-9])(?:KF|IF|UI)[_-]?\d?/iu.test(s)) return true;
  if (/^(?:美术资产|片内界面|关键帧|战损参考)/iu.test(s)) return true;
  return /关键(?:首|尾)?帧|首帧|尾帧|片内界面|私域浮卡|全息面板/iu.test(s);
}

function isAnyArtGenerationLabel(label) {
  const s = String(label || '').trim();
  if (!s) return false;
  if (isLayoutRefLabel(s) || isKfGenerationLabel(s)) return true;
  return /(?:^|[^A-Z0-9])(?:CHAR|PROP|LOC|EXT|GRP|UI)[_-]?[A-Z]?\d+/iu.test(s)
    || /定妆|空景|单品母版|单兽净底|战损|界面|卡片|轮盘|角标/u.test(s);
}

function parseCanvasKfItems(canvasObj) {
  const nodes = Array.isArray(canvasObj?.nodes) ? canvasObj.nodes : [];
  const edges = Array.isArray(canvasObj?.edges) ? canvasObj.edges : [];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const items = [];
  for (const node of nodes) {
    if (!/imageGenerationNode$/i.test(String(node?.type || ''))) continue;
    const label = String(node?.data?.label || node?.id || '').trim();
    const isKf = isKfGenerationLabel(label);
    const hasGenerated = Boolean(node?.data?.outputs?.image?.value?.url);
    let orderedEdges = [];
    try {
      orderedEdges = orderIncomingEdges(node, edges);
    } catch {
      orderedEdges = edges.filter(e => e.target === node.id && (!e.targetHandle || e.targetHandle === 'in'));
    }
    const refs = [];
    for (const edge of orderedEdges) {
      const src = byId.get(edge.source);
      if (!src) continue;
      const file = src?.data?.outputs?.image?.value?.url || src?.data?.filePath || src?.data?.url || '';
      const srcLabel = String(src?.data?.label || '').trim();
      if (/textNode$/i.test(String(src?.type || ''))) continue;
      refs.push({
        slot: refs.length + 1,
        file: String(file || ''),
        label: srcLabel,
      });
    }
    items.push({
      id: extractFrameOrLayoutStem(label) || label.split(/\s+/u)[0],
      label,
      prompt: String(node?.data?.prompt || ''),
      refs,
      pending: !hasGenerated,
      output: node?.data?.outputs?.image?.value?.url,
      tool: node.data?.工具 || node.data?.tool,
      model: node.data?.model,
      use: node.data?.美术用途,
      limit: node.data?.参考上限,
      mask: node.data?.遮罩,
      mode: node.data?.制作方式,
      stateIntent: node.data?.stateIntent ?? node.data?.状态要求 ?? node.data?.入口状态,
      domain: node.data?.界面归属,
      isKf,
      isLayoutRef: isLayoutRefLabel(label),
      tagStyle: 'toonflow',
    });
  }
  return items;
}

function parseMarkdownKfItems(markdownText) {
  const text = String(markdownText || '').replace(/\r\n/g, '\n');
  const sections = [...text.matchAll(/(?:^|\n)#{2,3}[ \t]+([^\n]+)\n([\s\S]*?)(?=\n#{2,3}\s+|$)/gu)];
  const items = [];
  for (const [, heading, body] of sections) {
    const codeMatch = /```(?:text|markdown|prompt)?\s*\n([\s\S]*?)```/iu.exec(body);
    const bodyWithoutCode = body.replace(/```[\s\S]*?```/gu, '');
    const field = name => bodyWithoutCode.match(new RegExp('^(?:[-*]\\s*)?' + name + '[：:][ \\t]*(.+)$', 'mu'))?.[1]?.trim();
    const published = /^(候选|成图|过程参照)[^\n]*?\]\(<?([^)>\n]+)>?\)/mu.exec(bodyWithoutCode);
    const output = published?.[2] || field('输出图');
    const mode = field('制作方式');
    const mask = field('遮罩');
    const tool = field('工具');
    const model = field('模型') || field('model');
    const use = field('美术用途');
    const domain = field('界面归属');
    const rawLimit = field('参考上限');
    const refs = [];
    for (const m of bodyWithoutCode.matchAll(/[-*]\s*`?@(图片\s*\d+)`?\s*[:：]\s*(?:\[([^\]]+)\]\(([^)]+)\)|([^\n]+))/gu)) {
      const rawTag = '@' + m[1].replace(/\s+/gu, '');
      const linkText = (m[2] || m[4] || '').trim();
      let target = (m[3] || linkText || '').trim().replace(/^<|>$/g, '');
      try { target = decodeURIComponent(target); } catch { /* keep raw */ }
      refs.push({
        slot: refs.length + 1,
        tag: rawTag,
        file: target,
        label: linkText,
      });
    }
    // 依据标题或实体字段（制作方式/遮罩/输出图/参考槽/工具用途）共同识别任务，不再因非标准标题漏检
    const hasOperationalFields = Boolean(mode || mask || output || refs.length > 0 || (codeMatch && (tool || model || use || domain || rawLimit !== undefined)));
    const isKnownHeading = isAnyArtGenerationLabel(heading)
      && Boolean(codeMatch || output || mode || mask || refs.length > 0 || extractFrameOrLayoutStem(heading) || /(?:^|[^A-Z0-9])(?:KF|IF|UI|CHAR|PROP|LOC)[_-]?\d/iu.test(heading));
    if (!hasOperationalFields && !isKnownHeading) continue;
    items.push({
      id: extractFrameOrLayoutStem(heading) || heading.trim().slice(0, 32),
      label: heading.trim(),
      prompt: codeMatch?.[1].trim() || '',
      refs,
      output, process: published?.[1] === '过程参照',
      mask, mode, tool, model, use, domain,
      stateIntent:field('stateIntent')??field('状态要求')??field('入口状态'),
      limit: rawLimit === undefined ? undefined : Number(rawLimit),
      pending: !output,
      isKf: isKfGenerationLabel(heading),
      isLayoutRef: isLayoutRefLabel(heading),
      tagStyle: 'oiioii',
    });
  }
  return items;
}

/**
 * Audit Toonflow keyframe `imageGenerationNode`s or OiiOii/manual KF Markdown sheets for:
 * 1) Slot reference parity (`{{ref 1..N}}` / `@图片1..N`)
 * 2) Ban feeding unsplit 4-view composite sheets (`四视图`) directly to KF generation
 * 3) Named-character dual-ref lock (`脸部特写` + `正/侧面全身` for visible face; `背面全身` for pure back-view) & P1 unblurred full-body warning
 * 4) Positive on-screen mention of existing project props/packs/creatures without binding their master image
 */
export function auditKeyframeImageGenNodes({
  projectDir = null,
  ctx = null,
  sourceAbs = null,
  text = null,
  canvasObj = null,
  items = null,
  catalog = null,
  directorMarkdown = null,
  onlyPending = false,
} = {}) {
  const errors = [];
  const warnings = [];
  let header = '';
  let rawItems = Array.isArray(items) ? items : null;
  if (!rawItems) {
    if (canvasObj) rawItems = parseCanvasKfItems(canvasObj);
    else if (typeof text === 'string') {
      const trimmed = text.trim();
      if (!trimmed.startsWith('{')) header = trimmed.split(/\n##/u)[0];
      rawItems = trimmed.startsWith('{') ? parseCanvasKfItems(JSON.parse(trimmed)) : parseMarkdownKfItems(text);
    } else if (sourceAbs && fs.existsSync(sourceAbs)) {
      const content = fs.readFileSync(sourceAbs, 'utf8');
      if (!/\.json$/iu.test(sourceAbs)) header = content.trim().split(/\n##/u)[0];
      rawItems = /\.json$/iu.test(sourceAbs) ? parseCanvasKfItems(JSON.parse(content)) : parseMarkdownKfItems(content);
    } else {
      rawItems = [];
    }
  }

  const effectiveCatalog = normalizeKfCatalog(catalog, projectDir);
  const { director, directorSource } = readKfDirector(header, projectDir, sourceAbs, errors, warnings, directorMarkdown);
  const visibility = kfVisibility(director, header, rawItems, errors, onlyPending, projectDir);
  const audited = [];
  const art = projectDir ? 美术联检({
    ctx: ctx || { dir: projectDir }, source: sourceAbs || path.join(projectDir, '出图单.md'),
    header, director, directorSource, items: rawItems, onlyPending, errors, warnings, ffmpeg: resolveMediaTools().ffmpeg,
  }) : [];
    if (!onlyPending && (!rawItems.length && !art.length)) {
      if (projectDir) errors.push('[美术来源] 未识别出可核验的图片任务');
    }

  for (const item of rawItems) {
    if (onlyPending && item.pending === false) continue;
    const seg = String(item.id || item.label || 'KF').trim();
    const prompt = String(item.prompt || '');
    const refs = Array.isArray(item.refs) ? item.refs : [];
    const refTexts = refs.map(r => `${path.posix.basename(String(r.file || '').replace(/\\/g, '/'))} ${r.label || ''}`.trim());

    // 1. 槽位引用对齐（{{ref 1..N}} / @图片1..N）
    const usedSlots = new Set();
    for (const m of prompt.matchAll(/\{\{\s*ref\s*(\d+)\s*\}\}/giu)) usedSlots.add(Number(m[1]));
    for (const m of prompt.matchAll(/@图片\s*(\d+)/gu)) usedSlots.add(Number(m[1]));
    if (item.tagStyle === 'oiioii') {
      refs.forEach((r, idx) => {
        if (r.tag && r.tag !== `@图片${idx + 1}`) {
          errors.push(`[KF槽位引用悬空] ${seg} 参考清单第 ${idx + 1} 项标签为 ${r.tag}，应按顺序标为 @图片${idx + 1}`);
        }
      });
    }
    for (const slot of usedSlots) {
      if (!Number.isInteger(slot) || slot < 1 || slot > refs.length) {
        errors.push(`[KF槽位引用悬空] ${seg} 提示词引用了槽位 #${slot}，但实际仅绑定 ${refs.length} 张参考图`);
      }
    }
    if (usedSlots.size > 0 && refs.length > 0) {
      for (let slot = 1; slot <= refs.length; slot++) {
        if (!usedSlots.has(slot)) {
          warnings.push(`[KF槽位未声明职责] ${seg} 已绑定第 #${slot} 张参考图（${refTexts[slot - 1].slice(0, 36)}），但提示词未显式指派其参考职责`);
        }
      }
    }

    // 2. 禁喂四视图拼板 & 全身未打码检测
    for (let i = 0; i < refs.length; i++) {
      const base = path.posix.basename(String(refs[i].file || '').replace(/\\/g, '/'));
      const combined = refTexts[i];
      if (/(?:清晰|送模)?四视图/u.test(base) || /(?:清晰|送模)四视图/u.test(combined)) {
        errors.push(`[KF禁喂四视图拼板] ${seg} 绑定了整张四视图拼板「${base || combined}」，生关键帧须改绑拆分后的独立单视角图`);
      } else if (isUnblurredFrontOrSideBodyName(base || combined) && !/(?:面部模糊|打码|无五官|无脸|素面)/u.test(combined)) {
        warnings.push(`[KF全身参考未打码提醒] ${seg} 绑定的正/侧全身参考「${base || combined}」未做面部模糊或无五官素面处理，易与脸部特写争抢五官权重，建议换挂 *_面部模糊.png`);
      }
    }

    const posPrompt = stripKfNonOnscreenText(prompt);

    // 3. 出镜具名角色「脸部特写 + 全身单图」双锁核查（纯无人 REF_LAYOUT 豁免人物双锁与必见检查，保留道具母版核查）
    const isLayoutRef = Boolean(item.isLayoutRef || isLayoutRefLabel(seg) || isLayoutRefLabel(item.label));
    const titleUse = frameUse([item.label, seg].join(' '));
    if (isLayoutRef && titleUse.locked && !(projectDir && item.output && !item.process)) {
      errors.push(`[KF用途冲突] ${seg} REF_LAYOUT 布局图标题不得声明为首帧/起幅或尾帧/尾幅，请改写为布局参考或构图参考`);
    }
    if (titleUse.isLayout && extractKfStem(seg) && !item.process) {
      errors.push(`[KF用途冲突] ${seg} 布局参考请用 REF_LAYOUT 图号，勿与 KF/IF 混用`);
    }
    const explicitCharRefRe = /(?:脸部特写|面特|(?:正面|侧面|背面)全身|单人净底|全身立绘|单人全身|全身净底|后期妆造|战损派生|(?:^|[_-])CHAR[-_]\d+)/iu;
    const nonCharFallbackRe = /(?:画风锚点|风格锚点|材质锚点|画风基准|颜艺锚点|仅借|仅取|空景|建立图|区域消息|私域浮卡|全息面板|界面|弹幕|(?:^|[_/-])(?:PROP|LOC|UI)[_-]?\d+|REF_LAYOUT)/iu;
    const matchesRefCharToken = (rt, tok) => {
      if (!tok) return false;
      if (/^[A-Za-z0-9_-]+$/u.test(tok)) {
        return new RegExp(`(?<![A-Za-z0-9])${ESCAPE_RE(tok)}(?![A-Za-z0-9])`, 'iu').test(rt);
      }
      return rt.includes(tok);
    };
    const hasCharAssetRef = refTexts.some(rt => {
      if (/(?:画风锚点|风格锚点|材质锚点|画风基准|(?:^|[_-])PROP[-_]\d+)/iu.test(rt)) return false;
      if (explicitCharRefRe.test(rt)) return true;
      if (nonCharFallbackRe.test(rt)) return false;
      return effectiveCatalog.characters.some(ch => {
        const charToks = Array.isArray(ch.matchTokens) && ch.matchTokens.length ? ch.matchTokens : [ch.name];
        return charToks.some(tok => matchesRefCharToken(rt, tok));
      });
    });
    const hasPresentCatalogChar = effectiveCatalog.characters.some(ch => {
      const charToks = Array.isArray(ch.matchTokens) && ch.matchTokens.length ? ch.matchTokens : [ch.name];
      return declaredKfPresence(posPrompt, charToks) === 'present';
    });
    const isUnmannedLayoutItem = isLayoutRef && !hasCharAssetRef && !hasPresentCatalogChar;
    const skipKfSemantic = ['分层', '套版', '原图复用'].includes(item.mode) || (item.isKf === false && !isLayoutRef);
    const skipCharChecks = skipKfSemantic || isUnmannedLayoutItem;
    // 美术联检按同一顺序筛选待生成项，散落交付物只追加在末尾。
    if (!skipCharChecks) checkKfOutfit(seg, posPrompt, refs, errors, art[audited.length]?.参考);
    const stem = extractFrameOrLayoutStem(seg) || extractFrameOrLayoutStem(item.label);
    const roles = !skipCharChecks && stem && (visibility.get(stem) || visibility.get(kfShotKey(stem)));
    const unmatched = new Set(roles?.必见);
    if (!skipCharChecks) for (const ch of effectiveCatalog.characters) {
      const cname = ch.name;
      if (!cname) continue;
      const charToks = Array.isArray(ch.matchTokens) && ch.matchTokens.length ? ch.matchTokens : [cname];
      if (roles) {
        const required = charToks.find(t => roles.必见.has(t));
        const offscreen = charToks.find(t => roles.画外.has(t));
        for (const token of charToks) unmatched.delete(token);
        if (required && offscreen) {
          errors.push(`[KF角色冲突] ${seg} 导演表 L${roles.line}「${required}」同时标为必见和画外`);
          continue;
        }
        if (required || offscreen) {
          const presence = declaredKfPresence(posPrompt, charToks);
          const at = `${seg} 导演表 L${roles.line}「${required || offscreen}」`;
          if (presence === 'unclear') {
            warnings.push(`[KF角色待核] ${at} 仅凭归属修饰无法判断本人是否入画，请复核`);
            if (offscreen) continue;
          } else if (presence === 'absent') {
            if (required) errors.push(`[KF必见角色遗漏] ${at} 要求入画，提示词缺正向描写，请核对构图和人物参考`);
            continue;
          } else if (offscreen) {
            errors.push(`[KF角色冲突] ${at} 标为画外，提示词有正向描写，请核对人物位置`);
          }
        }
      }
      const subjectRefMatches = refTexts.filter(rt =>
        charToks.some(t => matchesRefCharToken(rt, t))
        && (explicitCharRefRe.test(rt) || !nonCharFallbackRe.test(rt)));
      const matchedPromptTok = charToks.find(t => posPrompt.includes(t)) || null;
      const mentionedInPrompt = Boolean(matchedPromptTok);
      if (!mentionedInPrompt && !subjectRefMatches.length) continue;
      const displayChar = matchedPromptTok || cname;

      const hasFaceRef = subjectRefMatches.some(rt => /脸部特写|面特/u.test(rt));
      const hasFrontOrSideBody = subjectRefMatches.some(rt => /(?:正面|侧面)全身|单人净底|全身立绘|单人全身|全身净底|后期妆造|战损派生/u.test(rt));
      const hasBackBody = subjectRefMatches.some(rt => /背面全身/u.test(rt));

      const hasFaceWords = /(?:正脸|侧颜|侧脸|五官|面容|眼神|眉宇|眉眼|表情|嘴角|双眼|目光|笑意|神情|怒目|凝视)/u.test(posPrompt);
      const hasBackWords = /(?:正背面|背影|背身|背侧|背斜侧|背向镜头|后背)/u.test(posPrompt);
      const isBackOnly = (hasBackWords && !hasFaceWords) || (hasBackBody && !hasFaceWords && !hasFrontOrSideBody);
      const isHeadCloseUpOnly = /(?:面部|脸部|五官|眼部|怼脸)大?特写/u.test(posPrompt)
        && !/(?:全身|半身|中景|中近景|远景|全景|身穿|冬装|指挥服|军礼|正装|睡衣|双腿|腰间|右胯|仰卧|稳坐)/u.test(posPrompt);

      if (isBackOnly) {
        if (!hasBackBody) {
          errors.push(`[KF角色参考不全] ${seg} 角色「${displayChar}」为纯背影构图，漏绑背面全身参考图`);
        }
      } else if (isHeadCloseUpOnly) {
        if (!hasFaceRef) {
          errors.push(`[KF角色参考不全] ${seg} 角色「${displayChar}」露脸特写漏绑脸部特写参考图`);
        }
      } else {
        if (!hasFaceRef) {
          errors.push(`[KF角色参考不全] ${seg} 露脸角色「${displayChar}」漏绑独立脸部特写（仅挂全身图会导致人物五官锁不住）`);
        }
        if (!hasFrontOrSideBody && !hasBackBody) {
          errors.push(`[KF角色参考不全] ${seg} 角色「${displayChar}」漏绑匹配朝向全身单图（仅挂脸部特写会导致服装体型漂移）`);
        }
      }
    }

    for (const name of unmatched) {
      warnings.push(`[KF必见角色待核] ${seg} 导演表 L${roles.line}「${name}」未匹配角色目录，请核对卡名或别名`);
    }

    // 4. 正文正向入画的固定道具 / 行囊 / 异兽母版防漏绑核查（分层/套版/单品母版不误拦）
    if (!skipKfSemantic) for (const prop of effectiveCatalog.props) {
      if (!prop.regex.test(posPrompt)) continue;
      const isBound = refTexts.some(rt =>
        prop.fileStems.some(stem => stem && rt.toLowerCase().includes(String(stem).toLowerCase()))
        || prop.regex.test(rt)
        || (prop.key === 'PROP-008F' && /纳米捕蟒网囊与猪皮卷|满载行囊/u.test(rt)));
      if (!isBound) {
        errors.push(`[KF漏挂出镜道具/行囊/生物母版] ${seg} 提示词正向描写了固定资产「${prop.label}」，但参考槽未绑定对应净底母版`);
      }
    }

    audited.push({ id: seg, refs: refs.length, pending: item.pending !== false,
      ...(roles && { 必见: [...roles.必见], 画外: [...roles.画外] }) });
  }

  const needsReview = art.some(x => !x.过程 && x.输出 && !x.独立审图?.validApproved);
  return {
    ok: errors.length === 0 && !needsReview,
    status: errors.length ? 'blocked' : needsReview ? 'pending_review' : 'passed',
    auditedCount: audited.length,
    audited,
    art,
    errors,
    warnings,
  };
}

export function 检查关键帧出图(ctx, request = {}) {
  const srcRaw = String(request.来源 || '').trim();
  if (!srcRaw) throw new Error('质检 关键帧出图 需要 --来源 <关键帧画布.json 或 首帧出图单.md>');
  const sourceAbs = 本地路径(ctx.dir, path.relative(ctx.dir, path.resolve(ctx.dir, srcRaw)));
  if (!fs.existsSync(sourceAbs)) throw new Error(`找不到关键帧来源文件：${srcRaw}`);
  const rep = auditKeyframeImageGenNodes({
    ctx,
    projectDir: ctx.dir,
    sourceAbs,
    onlyPending: Boolean(request.仅待生成),
  });
  const pending = rep.art.filter(r => !r.过程 && r.输出 && !r.独立审图?.validApproved);
  const out = {
    状态: rep.status,
    来源: path.relative(ctx.dir, sourceAbs).replace(/\\/g, '/'),
    已检关键帧数: rep.auditedCount,
    错误数: rep.errors.length,
    警告数: rep.warnings.length,
    错误: rep.errors,
    警告: rep.warnings,
    明细: rep.audited,
    待看图数: pending.length,
    美术核对: rep.art,
  };
  if (request.输出) {
    const outAbs = 安全输出路径(ctx.dir, request.输出);
    if (path.relative(outAbs, sourceAbs) === '' || /\.(?:png|jpe?g|webp|svg|mp4)$/iu.test(outAbs)) throw Error('质检输出不能覆盖来源或素材');
    const body = /\.html$/iu.test(outAbs) ? 静帧对照页(ctx.dir, outAbs, out) : JSON.stringify(out, null, 2);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, body, 'utf8');
  }
  return out;
}

function runCli() {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', short: 'i' },
      output: { type: 'string', short: 'o' },
      sigma: { type: 'string', short: 's' },
      'side-dir': { type: 'string' },
      'view-mode': { type: 'string' },
      single: { type: 'boolean' },
      face: { type: 'string' },
      front: { type: 'string' },
      side: { type: 'string' },
      preview: { type: 'string' },
      split: { type: 'boolean' },
      'blur-split-faces': { type: 'boolean' },
      'keep-clear-split': { type: 'boolean' },
      'pad-bg': { type: 'boolean' },
      'neutral-bg': { type: 'boolean' },
      'split-dir': { type: 'string' },
      'split-prefix': { type: 'string' },
      json: { type: 'boolean' },
      帮助: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  const wantHelp = Boolean(values.help || values.帮助);
  if (wantHelp || !values.input) {
    console.log('用法: node 工作室/源码/制作送模四视图.mjs --input <图片路径> [--single [--face cx,cy,rx,ry] [--view-mode auto|front|side]] [--output <输出路径>] [--sigma <模糊半径>] [--side-dir auto|left|right] [--front cx,cy,rx,ry] [--side cx,cy,rx,ry] [--preview <对比拼图路径>] [--split [--keep-clear-split] [--split-dir <单图输出目录>] [--split-prefix <前缀>]] [--pad-bg] [--json] [--帮助|-h]');
    console.log('--pad-bg 仅用于 --single 单图或 --split / --split-dir 拆分的单图。已有不同内容的单图不会被覆盖。');
    process.exit(wantHelp ? 0 : 1);
  }

  if (values.single) {
    const res = makeVideoSafeSingleView({
      inputPath: values.input,
      outputPath: values.output || null,
      sigma: values.sigma ? Number(values.sigma) : null,
      sideDir: values['side-dir'] || 'auto',
      viewMode: values['view-mode'] || 'auto',
      face: parseEllipseArg(values.face, '--face'),
      previewPath: values.preview || null,
      padBg: Boolean(values['pad-bg']),
      neutralBg: Boolean(values['neutral-bg']),
    });
    if (values.json) console.log(JSON.stringify(res, null, 2));
    else {
      console.log(`✅ 单视角全身面部打码生成并校验通过: ${res.output}`);
      console.log(`   分辨率: ${res.width}x${res.height} | 体积: ${res.sizeMiB} MiB | sigma=${res.sigma} | 模式=${res.viewMode}(${res.sideDir})`);
      console.log(`   椭圆坐标: (${res.faceEllipse.cx},${res.faceEllipse.cy},${res.faceEllipse.rx},${res.faceEllipse.ry}) | 躯干保护线 Y>=${res.protectBelowY} | lowerBodyMaxDiff=${res.diff.lowerBodyMaxDiff}`);
      for (const message of res.warnings) console.warn(message);
    }
    return;
  }

  const blurSplitFaces = values['keep-clear-split']
    ? false
    : (values['blur-split-faces'] ?? true);

  const res = makeVideoSafeFourView({
    inputPath: values.input,
    outputPath: values.output,
    sigma: values.sigma ? Number(values.sigma) : null,
    sideDir: values['side-dir'] || 'auto',
    front: parseEllipseArg(values.front, '--front'),
    side: parseEllipseArg(values.side, '--side'),
    previewPath: values.preview || null,
    split: Boolean(values.split),
    blurSplitFaces,
    padBg: Boolean(values['pad-bg']),
    neutralBg: Boolean(values['neutral-bg']),
    splitDir: values['split-dir'] || null,
    splitPrefix: values['split-prefix'] || null,
  });

  if (values.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`✅ 送模四视图生成并校验通过: ${res.output}`);
    console.log(`   分辨率: ${res.width}x${res.height} | 体积: ${res.sizeMiB} MiB | sigma=${res.sigma} | 侧面朝向=${res.sideDir}`);
    console.log(`   椭圆坐标: 正面(${res.frontEllipse.cx},${res.frontEllipse.cy},${res.frontEllipse.rx},${res.frontEllipse.ry}) / 侧面(${res.sideEllipse.cx},${res.sideEllipse.cy},${res.sideEllipse.rx},${res.sideEllipse.ry})`);
    console.log(`   差分门禁: leftMaxDiff=${res.diff.leftMaxDiff}, backMaxDiff=${res.diff.backMaxDiff}, frontChanged=${res.diff.frontChanged}, sideChanged=${res.diff.sideChanged}`);
    for (const message of res.warnings) console.warn(message);
    if (res.split) {
      console.log(`   路径 A 单图拆出: ${res.split.dir} (face/front/side/back 共 4 张)`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
