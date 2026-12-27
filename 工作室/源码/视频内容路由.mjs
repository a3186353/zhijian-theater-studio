import { layoutLockConflict, layoutConflictMessage } from './参考图用途.mjs';

const CONTACT_MIN_SEC = 3;
const CONTACT_MAX_SEC = 5;

const PROFILES = new Map([
  ['精确分镜', { platform: 'oiioii', reason: '优先按指定构图与关键帧对齐' }],
  ['2D动画', { platform: 'oiioii', reason: '优先保住二维动画画风与构图' }],
  ['特效奇观', { platform: 'oiioii', reason: '优先表现风格化特效与运镜' }],
  ['视频局改', { platform: 'edit_pending', reason: '先在 OpenFilm 保画保声。视频参考和续写均不证明平台实选了局部编辑' }],
  ['长段连戏', { platform: 'oiioii', reason: '优先保住同场连拍与跨拍状态' }],
  ['克制微表演', { platform: 'toonflow', reason: '优先保住贴脸文戏里克制的表情与反应' }],
  ['复杂空间调度', { platform: 'toonflow', reason: '优先保住多条动线、前后站位或跨地标空间关系' }],
  ['刚体接触', { platform: 'oiioii', reason: '精确控制接触终态，双锁须首尾实图，3–5s 只作试排参考' }],
]);

const CONTENT_CUES = [
  ['刚体接触', /刚体接触|致命接触|首尾帧双锁|\bFLF2V\b/iu],
  ['精确分镜', /精确分镜|分镜(?:复刻|锁定)|(?:严格|精确|精准)(?:按|对齐|复刻|匹配)[^，。；\n]{0,12}(?:分镜|关键帧|构图)|按[^，。；\n]{0,8}(?:分镜|关键帧)[^，。；\n]{0,8}(?:对齐|复刻|锁定)/iu],
  ['2D动画', /(?:\b2D\s*|二维|赛璐珞|手绘)动画|赛璐珞画风|手绘逐帧/iu],
  ['特效奇观', /特效奇观|魔法对轰|光粒子召唤|超现实转场|奇观铺陈/u],
  ['复杂空间调度', /复杂(?:空间|多人)(?:调度|走位|动线|站位)|(?:多人|多个角色|[三四五六七八九]人)(?:分别|各自|交错)(?:走位|穿行|移动|完成独立动作)|多条动线(?:交错|交叉)|跨(?:多|[三四五六七八九]|[3-9])(?:处|个|座|道)?地标/u],
  ['克制微表演', /克制(?:的)?(?:微表情|微表演|文戏)|(?:贴脸|特写)[^，。；\n]{0,12}微表情|(?:微表情|微表演)[^，。；\n]{0,12}(?:克制|收着演|轻微反应)/u],
  ['长段连戏', /长段连戏|整场多镜|全场多镜|长段(?:道具|时序)连续/u],
];

function describeShot(title, prompt) {
  return `${title || ''}\n${prompt || ''}`
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu, '')
    .replace(/^\s*(?:对白|台词|旁白|心声)[^\n：:]*[：:][^\n]*/gmu, '')
    .split(/[\n，。；！？]/u)
    .map(part => part.trim())
    .filter(part => part && !/^(?:\d+(?:\.\d+)?\s*(?:[-–—~～]\s*\d+(?:\.\d+)?\s*)?[s秒]\s*[：:]\s*)?(?:不(?:得|要|用|拍|出现|采用)|禁(?:止|用|拍)?|严禁|避免|无(?:需|须|(?=复杂|克制|微表情|多人|贴脸|特写)))/u.test(part));
}

export function selectHappyWanContentRoute({ title, prompt, refs = [], contentProfile, duration } = {}) {
  const explicit = String(contentProfile ?? '').trim();
  const shotDescription = describeShot(title, prompt);
  const cue = CONTENT_CUES.find(([, pattern]) => shotDescription.some(part => pattern.test(part)))?.[0];
  const hasVideoRef = Array.isArray(refs) && refs.some(ref => (
    ref?.mediaType === 'video' || /\.(?:mp4|mov|webm|mkv)$/iu.test(ref?.rel || ref?.file || ref?.path || '')
  ));
  const profile = PROFILES.has(explicit) ? explicit : cue;
  const route = hasVideoRef && profile !== '视频局改'
    ? { platform: 'oiioii', reason: '已绑视频只作参考，走支持视频输入的通道。复杂调度另核路径，不能据此当作局改' }
    : (PROFILES.get(profile) || { platform: 'oiioii', reason: '常规镜头沿用 HappyWan' });
  // 描述中的接触词可以帮助推荐模型，不能代替导演选择锁定终态。
  const requestedPair = !explicit && shotDescription.some(part => /首尾帧双锁|\bFLF2V\b/iu.test(part));
  const needsSplit = (explicit === '刚体接触' || (requestedPair && cue === '刚体接触')) && Number(duration) > CONTACT_MAX_SEC;
  return needsSplit ? { ...route, needsSplit } : { ...route };
}

export function frameRole(role) {
  const value = String(role ?? '').trim();
  if (/^(?:首帧|起始帧|start|(?:first|start)[_-]?frame)$/iu.test(value)) return '首帧';
  if (/^(?:尾帧|末帧|结束帧|end|(?:last|end)[_-]?frame)$/iu.test(value)) return '尾帧';
  return null;
}

// 标题、对白和运镜词只能建议分流。只有清单明确申报接触镜时，才核对时长和绑定槽。
export function inspectDeclaredContact({ seg, contentProfile, duration, refs }) {
  const errors = [], warnings = [];
  if (typeof contentProfile !== 'string' || contentProfile.trim() !== '刚体接触') return { errors, warnings };
  if (!Number.isFinite(duration)) {
    warnings.push('[刚体接触时长待核] ' + seg + ' 未提供可核实的秒数');
  } else if (duration < CONTACT_MIN_SEC || duration > CONTACT_MAX_SEC) {
    warnings.push('[刚体接触时长提醒] ' + seg + ' 接触镜为 ' + duration + 's，先看动作能否读清，试排参考 ' + CONTACT_MIN_SEC + '–' + CONTACT_MAX_SEC + 's');
  }
  if (!Array.isArray(refs)) {
    warnings.push('[刚体首尾帧待核] ' + seg + ' 缺少参考槽清单');
    return { errors, warnings };
  }
  const missing = new Set(['首帧', '尾帧']);
  const slots = new Map();
  let uncertain = 0;
  for (const ref of refs) {
    if (ref?.mediaType === 'audio' || ref?.mediaType === 'video') continue;
    if (ref?.mediaType !== 'image') { uncertain++; continue; }
    const role = String(ref.role ?? '').trim();
    const frame = frameRole(role);
    if (!frame) {
      if (!/^(?:画风锚点(?:纯图)?|画风参考|风格参考)$/u.test(role)) uncertain++;
      continue;
    }
    missing.delete(frame);
    const tag = String(ref.tag ?? '').replace(/\s+/gu, '').toLowerCase();
    if (!tag) continue;
    if (slots.has(tag) && slots.get(tag) !== frame) {
      warnings.push('[刚体首尾帧待核] ' + seg + ' 首尾帧声明使用同一槽 ' + ref.tag);
    }
    slots.set(tag, frame);
  }
  if (missing.size > uncertain) {
    errors.push('[刚体首尾帧P0] ' + seg + ' 实绑图槽不足以覆盖' + [...missing].join('、'));
  } else if (missing.size) {
    warnings.push('[刚体首尾帧待核] ' + seg + ' 请核实未标明职责的图槽是否对应' + [...missing].join('、'));
  }
  return { errors, warnings };
}

// 这是本地意图。画布的普通 references 没有证明命中首尾帧模式的能力。
export function inspectOiiModePlan(shot) {
  const refs = Array.isArray(shot.refs) ? shot.refs : [];
  const mode = String(shot.mode ?? 'auto').trim();
  const roles = refs.map(ref => frameRole(ref?.role));
  const contact = String(shot.contentProfile ?? '').trim() === '刚体接触';
  const pair = contact || mode === 'frame2Video' || roles.includes('尾帧') && roles.includes('首帧');
  const required = pair ? 'frame2Video'
    : mode === 'endframe2Video' || roles.includes('尾帧') ? 'endframe2Video'
      : mode === 'firstframe2Video' || roles.includes('首帧') ? 'firstframe2Video' : null;
  const errors = [];
  if (String(shot.contentProfile ?? shot.拍摄重点 ?? '').trim() === '视频局改') {
    const sources = refs.filter(r => r.mediaType === 'video' && (r.rel || r.file) && /^[\da-f]{64}$/iu.test(r.sha256));
    if (sources.length !== 1) errors.push('视频局改缺唯一实绑源片和摘要');
    errors.push('先在 OpenFilm 保画保声。常规生成接口不能核实平台局改模式，转独立核对坏窗、实选编辑与付费授权');
  }
  if (refs.some(layoutLockConflict)) errors.push(layoutConflictMessage);
  if (contact) errors.push(...inspectDeclaredContact(shot).errors);
  if (required === 'endframe2Video' || mode === 'endframe2Video') {
    errors.push('HappyWan 90/91 不支持单尾帧 endframe2Video，需补首帧或改切点');
  } else if (required && mode !== required) {
    errors.push(`锁帧必须显式选择 ${required}，${mode} 不能证明锁帧`);
  }
  const imagesOnly = refs.every(ref => ref?.mediaType === 'image');
  if (pair && (!imagesOnly || refs.length !== 2 || roles[0] !== '首帧' || roles[1] !== '尾帧')) {
    errors.push('frame2Video 只能按首帧、尾帧依次绑定两张图，不可追加图、音频或视频');
  }
  if (required === 'firstframe2Video' && (!imagesOnly || refs.length !== 1 || roles[0] !== '首帧')) {
    errors.push('firstframe2Video 仅允许一张明确标注的首帧，不可追加图、音频或视频');
  }
  if (!['auto', 'text2Video', 'image2Video', 'omni2Video', 'firstframe2Video', 'frame2Video', 'endframe2Video'].includes(mode)) {
    errors.push('未知 HappyWan 模式 ' + mode);
  } else if (mode === 'text2Video' && refs.length) {
    errors.push('text2Video 不接受参考素材');
  } else if (mode === 'image2Video' && (!refs.length || !imagesOnly)) {
    errors.push('image2Video 只接受图片参考');
  } else if (mode === 'omni2Video' && !refs.length) {
    errors.push('omni2Video 至少需要一个参考');
  }
  return { required, mode: mode === 'auto' ? (refs.length ? 'omni2Video' : 'text2Video') : mode, errors };
}
