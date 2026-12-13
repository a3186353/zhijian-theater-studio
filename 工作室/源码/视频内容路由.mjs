const CONTACT_MIN_SEC = 3;
const CONTACT_MAX_SEC = 5;

const PROFILES = new Map([
  ['精确分镜', { platform: 'oiioii', reason: '优先按指定构图与关键帧对齐' }],
  ['2D动画', { platform: 'oiioii', reason: '优先保住二维动画画风与构图' }],
  ['特效奇观', { platform: 'oiioii', reason: '优先表现风格化特效与运镜' }],
  ['视频局改', { platform: 'oiioii', reason: '优先使用视频参考保持原构图并续写或局改' }],
  ['长段连戏', { platform: 'oiioii', reason: '优先保住同场连拍与跨拍状态' }],
  ['克制微表演', { platform: 'toonflow', reason: '优先保住贴脸文戏里克制的表情与反应' }],
  ['复杂空间调度', { platform: 'toonflow', reason: '优先保住多条动线、前后站位或跨地标空间关系' }],
  ['刚体接触', { platform: 'oiioii', reason: '走位和刚体接触分开处理，核心接触沿用 3–5s 首尾帧双锁' }],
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
    ? { platform: 'oiioii', reason: '已绑定视频参考，使用支持视频输入的 HappyWan 通道' }
    : (PROFILES.get(profile) || { platform: 'oiioii', reason: '常规镜头沿用 HappyWan' });
  const needsSplit = (explicit === '刚体接触' || cue === '刚体接触') && Number(duration) > CONTACT_MAX_SEC;
  return needsSplit ? { ...route, needsSplit } : { ...route };
}

// 标题、对白和运镜词只能建议分流。只有清单明确申报接触镜时，才核对时长和绑定槽。
export function inspectDeclaredContact({ seg, contentProfile, duration, refs }) {
  const errors = [], warnings = [];
  if (typeof contentProfile !== 'string' || contentProfile.trim() !== '刚体接触') return { errors, warnings };
  if (!Number.isFinite(duration)) {
    warnings.push('[刚体接触时长待核] ' + seg + ' 未提供可核实的秒数');
  } else if (duration < CONTACT_MIN_SEC || duration > CONTACT_MAX_SEC) {
    errors.push('[刚体接触时长P0] ' + seg + ' 接触镜为 ' + duration + 's，须在 ' + CONTACT_MIN_SEC + '–' + CONTACT_MAX_SEC + 's 内');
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
    let frame;
    if (/^(?:首帧|起始帧|(?:first|start)[_-]?frame)$/iu.test(role)) frame = '首帧';
    else if (/^(?:尾帧|末帧|结束帧|(?:last|end)[_-]?frame)$/iu.test(role)) frame = '尾帧';
    else {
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
