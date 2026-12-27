import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { 本地路径, SHA } from './存储.mjs';
import { imageHeader } from './图片头.mjs';
import { parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { 读取美术取用, 读取静帧验收记录, 匹配静帧验收, 停用图源原因 } from './美术取用.mjs';
import { framePosition, frameUse, frameOrLayoutPattern } from './参考图用途.mjs';
import { directorReferenceRows } from './卡片表格.mjs';

const rel = (dir, f) => path.relative(dir, f).replaceAll('\\', '/');
const key = f => path.parse(f).name;
const scope = s => s?.match(/(?:KF|IF|REF_LAYOUT)[_-]EP?(\d+)[_-]/iu)?.[1];
const sameSize = (a, b) => a.width === b.width && a.height === b.height;
const size = a => a.width + '×' + a.height;

const VALID_MODES = new Set(['整图', '局修', '套版', '分层', '合成', '原图复用']);

function files(dir, source) {
  const cache = new Map();
  const baseDir = path.dirname(source);
  const wsDir = 本地路径(dir, '生产过程/制作准备/Toonflow工作区');
  const isJsonCanvas = /\.json$/iu.test(source);
  const resolveFile = spec => {
    const direct = 本地路径(dir, rel(dir, path.resolve(baseDir, spec)));
    if (fs.existsSync(direct) || !isJsonCanvas) return direct;
    // 已完结画布/ 等子目录下的画布仍使用相对 Toonflow 工作区根目录的路径（如 03_资产/...、assets/...）
    if (fs.existsSync(wsDir)) {
      const fromWs = 本地路径(dir, rel(dir, path.resolve(wsDir, spec)));
      if (fs.existsSync(fromWs)) return fromWs;
    }
    return direct;
  };
  return (spec, role, optionalMissing = false) => {
    if (!spec || /^(?:[a-z]{2,}:|[\\/]{2})/iu.test(spec)) throw Error(role + ' 缺少可核的本地图');
    const file = resolveFile(spec);
    if (!cache.has(file)) {
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!st && optionalMissing) return null;
      if (!st?.isFile() || st.size === 0 || st.size > 64 * 1024 * 1024) throw Error(role + ' 不存在或大小异常 ' + spec);
      const bytes = fs.readFileSync(file), header = imageHeader(bytes);
      if (!header || !(/\.(?:png|jpe?g)$/iu.test(file)) || (header.type === 'image/png') !== /\.png$/iu.test(file)) {
        throw Error(role + ' 不是有效的 PNG/JPEG ' + spec);
      }
      cache.set(file, { ...header, 路径: rel(dir, file), sha256: SHA(bytes), bytes: bytes.length });
    }
    return cache.get(file);
  };
}

// 只在一张出图单所属的批次检查散落交付物。过程参照参与溯源，不计入交付数。
function looseItems(dir, source, items) {
  const base = path.dirname(source);
  if (path.basename(base) !== '依据') return [];
  const known = new Set(items.filter(x => x.output).map(x => path.resolve(base, x.output)));
  const other = [];
  for (const type of ['界面', '关键帧', '战损参考']) {
    const folder = 本地路径(dir, rel(dir, path.join(base, '..', type)));
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name);
      if (!/\.(?:png|jpe?g|webp)$/iu.test(name) || known.has(file)) continue;
      other.push({ label: key(file), id: key(file), output: rel(base, file), loose: true, refs: [], pending: false });
    }
  }
  return other;
}

// 白区可改，黑区（含透明通道）逐像素不动。只在局修时解码，原图与遮罩全程只读。
function verifyMask(dir, base, mask, result, ffmpeg) {
  if (!sameSize(base, mask)) throw Error('遮罩与底图尺寸不同');
  const n = base.width * base.height;
  if (n > 24 * 1024 * 1024) throw Error('超大遮罩须分片核验');
  function rgba(ref) {
    const input = fs.readFileSync(本地路径(dir, ref.路径));
    if (SHA(input) !== ref.sha256) throw Error('图像在核验中变动');
    return execFileSync(ffmpeg, ['-v', 'error', '-f', 'image2pipe', '-i', 'pipe:0', '-frames:v', '1',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input, windowsHide: true, maxBuffer: n * 4 + 4096 });
  }
  const m = rgba(mask), a = result && rgba(base), b = result && rgba(result);
  let changed = 0, area = 0;
  for (let i = 0; i < n * 4; i += 4) {
    if (m[i] !== m[i+1] || m[i] !== m[i+2] || m[i+3] !== 255) throw Error('须用不透明灰度遮罩');
    if (m[i]) area++;
    else if (a && a.readUInt32LE(i) !== b.readUInt32LE(i)) changed++;
  }
  if (!area || area === n) throw Error('遮罩无有效局部范围');
  if (changed) throw Error('遮罩外改动 ' + changed + ' 像素');
}

function uiText(dir, source, item) {
  if (!item.output || !/(?:^|[^A-Z0-9])UI[_-]?\d/iu.test(key(item.output))) return '';
  const svg = 本地路径(dir, rel(dir, path.resolve(path.dirname(source), '矢量版', key(item.output) + '.svg')));
  if (!fs.existsSync(svg)) return '';
  return fs.readFileSync(svg, 'utf8').replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim();
}

// 编号是明确声明。未知编号不能通过标题猜成已有界面，显式用途也不能改写编号。
function matchUiMaster(job, list, fail) {
  // 出图单的 id 可能只是标题前 32 字，不能把截断的编号再匹配一次。
  const token = [job.label, job.label?.startsWith(job.id) ? '' : job.id, job.output && key(job.output)].filter(Boolean).join(' ');
  const codes = new Set([...token.matchAll(/(?<![A-Z0-9])UI[_-]?(\d+[A-Z]*)(?![A-Z0-9])/giu)]
    .map(m => 'UI' + m[1].toUpperCase()));
  const byUse = list.界面母版.find(m => m.用途 === job.use);
  const matched = new Set(), unresolved = [];
  for (const code of codes) {
    const choices = list.界面母版.filter(m => m.标识.some(w => w.toUpperCase() === code));
    if (choices.length !== 1) unresolved.push(code);
    else matched.add(choices[0]);
  }
  if (unresolved.length) fail('UI继承', unresolved.join('、') + ' 未唯一登记母版，请核对编号。首次定调须先拍板。');
  if (job.use && (codes.size || job.mode === '套版') && !byUse) fail('UI用途', '未登记的美术用途「' + job.use + '」');
  if (byUse && [...matched].some(m => m !== byUse)) fail('UI用途', '显式用途与已登记编号冲突，请核对母版和公私域');
  if (codes.size) return [...matched];
  if (byUse) return [byUse];
  if (job.mode !== '套版' && !/片内界面|私域浮卡|全息面板/u.test(token)) return [];
  return list.界面母版.filter(m => m.标识.some(w => !/^UI\d+[A-Z]*$/iu.test(w) && token.includes(w)));
}

// 画布的 model 可能是 [供应商, 模型]、相同内容的 JSON 字符串，或普通模型名。
function channelLimit(job, header, limits) {
  const caps = new Map(Object.entries(limits || {}).map(([k, v]) => [k.toLowerCase(), v]));
  function names(raw) {
    if (Array.isArray(raw)) return raw.flatMap(names);
    if (raw && typeof raw === 'object') return [raw.model, raw.name, raw.id].flatMap(names);
    const s = String(raw ?? '').trim().toLowerCase();
    if (s.startsWith('[') || s.startsWith('{')) {
      try { return names(JSON.parse(s)); } catch { return []; }
    }
    if (caps.has(s)) return [s];
    return s.split(/[\s,，/|、:：()（）]+/u).filter(Boolean);
  }
  const labels = [job.tool, job.model].filter(Boolean);
  const values = (labels.length ? labels : [header]).flatMap(names).map(k => caps.get(k)).filter(v => v != null);
  if (job.limit !== undefined) {
    const value = typeof job.limit === 'string' && /^\d+$/u.test(job.limit.trim()) ? Number(job.limit) : job.limit;
    values.push(value);
  }
  if (!values.length) return null;
  if (values.some(n => !Number.isSafeInteger(n) || n < 1)) return 0;
  return Math.min(...values);
}

// 先取出链接，路径里的标点、图号和历史用途都不能改写当前声明。
export function directorRefs(cell) {
  const links = [], refs = [];
  const pattern = frameOrLayoutPattern;
  const text = String(cell || '').replaceAll('**', '').replace(/\[([^\]]*)\]\((?:<([^>]+)>|([^)]+))\)/gu,
    (_, label, angle, bare) => {
      let target = (angle || bare).split('#')[0].trim();
      try { target = decodeURIComponent(target); } catch { /* 保留原路径报错 */ }
      const named = label.match(pattern);
      const ids = named || path.posix.basename(target.replaceAll('\\', '/')).match(pattern);
      if (!ids) return label;
      links.push({ ids, target, named: !!named, label });
      return '\x01' + (links.length - 1) + '\x02';
    });
  const tokenPattern = new RegExp('\\x01(\\d+)\\x02|' + pattern.source, 'giu');
  for (const part of text.split(/[；;。+＋]|<br\s*\/?>/iu)) {
    const tokens = [...part.matchAll(tokenPattern)];
    for (const [i, token] of tokens.entries()) {
      const link = links[token[1]];
      const before = part.slice(i ? tokens[i - 1].index + tokens[i - 1][0].length : 0, token.index)
        .split(/[,，、/|｜]|(?:\s*(?:与|和|兼|及|配)\s*)/u).at(-1);
      const after = part.slice(token.index + token[0].length, tokens[i + 1]?.index);
      // “现用图（停用旧图）”仍须核验。停用词只约束紧跟的图号或明确标为“已停用”的前一图号。
      if (/(?:停用|弃用|禁挂|禁用|废弃|不再使用|退回)(?:[：:旧原版图件\s]|穿帮)*$/u.test(before)
          || /^\s*[（(【]?\s*(?:已)?(?:停用|弃用|禁挂|禁用|废弃|不再使用|退回)(?=$|[，,）)】])/u.test(after)) continue;
      const label = link && !/\.(?:png|jpe?g|webp)$/iu.test(link.label) ? link.label.replace(pattern, '') : '';
      const rawUsage = link ? after : after.replace(/^_\S+?\.(?:png|jpe?g|webp)/iu, '');
      const afterSegments = rawUsage.split(/[,，、/|｜]|(?:\s*(?:与|和|兼|及|配)\s*)/u);
      const usage = i + 1 < tokens.length
        ? (afterSegments.length > 1
          ? afterSegments.slice(0, -1).join('，')
          : rawUsage.replace(/(?:^|\s)(?:首帧|起始帧|起幅|首幅|尾帧|末帧|尾幅|(?:start|first|end|last)(?:[_ -]?frame)?)\s*$/iu, ''))
        : rawUsage;
      const idsForToken = link?.ids || [token[0]];
      const isLayoutToken = idsForToken.some(id => /^REF_LAYOUT_/iu.test(id));
      const rawRoleText = label + ' ' + usage.split(/[,，]/u)[0];
      const hasExplicitLayoutUsage = /布局参考|构图参考|过程参考/u.test(rawRoleText);
      const layoutLockConflict = isLayoutToken && (
        frameUse(rawRoleText).locked || frameUse(usage).locked
        || (!(i > 0 && hasExplicitLayoutUsage) && frameUse(before).locked)
      );
      const role = layoutLockConflict ? '' : (isLayoutToken ? 'reference' : (framePosition(rawRoleText) || framePosition(before)));
      for (const id of idsForToken) refs.push({ id: id.toUpperCase(), target: link?.target, named: link?.named, role, roleConflict: layoutLockConflict });
    }
  }
  return refs;
}

// 整单清点和验收共用同一组有效引用。
export function 挂图编号(cell) {
  return [...new Set(directorRefs(cell).map(r => r.id))];
}

// 调序后旧图号可以保留。只认导演表参考取舍的明确绑定，不看待验结果图的路径。
function directorShots(director) {
  const shots = new Map();
  for (const {seg,line,value} of directorReferenceRows(director)) {
    for (const entry of directorRefs(value)) {
      if (!shots.has(entry.id)) shots.set(entry.id, []);
      shots.get(entry.id).push({ ...entry, line, seg });
    }
  }
  return shots;
}

const roleNames = { start: '起幅（start）', end: '尾幅（end）', reference: '过程参考（reference）' };
function directorMismatch(binding, result, sheetRole, read, hasSource) {
  const { line, seg, role, roleConflict, target, named } = binding;
  const where = '导演表 L' + line + ' ' + seg + ' ';
  if (roleConflict) return where + 'REF_LAYOUT 布局图不得声明为起幅或尾幅，请改写为布局参考或构图参考';
  // 旧接口可只传一段无路径的表格，例如 [实图](旧图号.png) 用于镜号映射。
  if (target !== undefined) {
    if (/^(?:[\\/]|[a-z]+:)/iu.test(target)) return where + '仅支持项目内相对路径的图片';
    let image;
    const legacy = !hasSource && !named && !role && target === path.basename(target);
    try { image = read(target, '导演挂图', legacy); } catch (e) { return where + e.message; }
    if (!image) return '';
    if (image.sha256 !== result.sha256) return where + '链接实图与出图单成图摘要不符：' + image.路径;
    if (named && !role && sheetRole) return where + '链接后须明确起幅、尾幅或过程参考，不能沿用文件名判断';
  }
  if (role && sheetRole !== role) return where + '声明' + roleNames[role] + '，出图单为' + (roleNames[sheetRole] || '用途不明或冲突');
  return '';
}

const charId = s => /(?<![A-Z0-9])CHAR[-_]\d+[A-Z0-9]*/iu.exec(s)?.[0].toUpperCase().replace('_', '-');

// 纯客观物理硬检：文件存在/有效 PNG·JPEG/送模规格/防覆盖/通道容量/遮罩0漂移/漏列交付/UI母版绑定/独立审图状态。
// 不再靠脆弱关键词正则猜测创作语义、否定意图或写死单集原句。
export function 美术联检({ ctx, source, header, director = '', directorSource, items, onlyPending, errors, warnings, ffmpeg }) {
  const dir = ctx.dir;
  const jobs = items.filter(x => !onlyPending || x.pending !== false);
  if (!onlyPending && /\.md$/iu.test(source)) jobs.push(...looseItems(dir, source, items));
  if (!jobs.length) return [];
  const read = files(dir, source);
  const readDirector = directorSource && path.dirname(directorSource) !== path.dirname(source) ? files(dir, directorSource) : read;
  // 先收齐同单产物，避免出图项顺序和“仅待生成”过滤改变参考的身份核对。
  const characters = new Map();
  for (const item of items) {
    const id = charId(item.label || item.id);
    if (!id || item.process || scope(String(item.id)) || !item.output) continue;
    if (!characters.has(id)) characters.set(id, []);
    characters.get(id).push(item.output);
  }
  const episode = parseEpisodeNumber(header.split('\n')[0]) || parseEpisodeNumber(path.basename(source)) ||
    Number(jobs.map(x => scope(x.label || x.id || '')).find(Boolean)) || parseEpisodeNumber(path.basename(path.dirname(path.dirname(source))));
  const { list, classify, policy } = 读取美术取用(ctx, episode, warnings);
  const reviews = 读取静帧验收记录(dir);
  const shotBindings = directorShots(director);
  if (reviews.error) errors.push('[静帧验收] ' + reviews.error);

  const version = header.split('\n')[0]?.match(/\d+\.\d+\.\d+/u)?.[0];
  if (version && list.剧本 && !list.剧本.endsWith('@' + version)) errors.push('[美术版次] 出图单与 ' + list.剧本 + ' 不一致');
  for (const note of list.待核) {
    if (note.includes('配置文件') || note.includes('多份采用剧本') || note.includes('对照实物')) errors.push('[美术依据] ' + note);
    else warnings.push('[美术依据] ' + note);
  }

  const rows = [], outputs = new Map();
  for (const job of jobs) {
    const label = job.label || job.id, text = job.prompt || '';
    const fail = (tag, why) => errors.push('[' + tag + '] ' + label + ' ' + why);
    const mode = job.mode || (job.mask ? '局修' : '整图');
    if (job.mode && !VALID_MODES.has(job.mode)) {
      fail('制作方式', '未知制作方式「' + job.mode + '」，请显式标注：' + [...VALID_MODES].join(' / '));
    }
    if (scope(label) && episode && Number(scope(label)) !== episode) fail('美术集号', '混入其他集');
    if (job.loose) fail('漏列资产', '未列入出图单，缺实际取用与制作记录');
    else if (!text.trim() && !['套版', '原图复用', '局修', '合成'].includes(mode)) {
      fail('空出图项', '缺提示词或本地制作方式');
    }

    const get = (spec, type) => {
      try { return read(spec, type); }
      catch (e) { fail('美术实物', e.message); return null; }
    };
    const refs = (job.refs || []).map((ref, i) => {
      const r = get(ref.file, '@图片' + (i + 1));
      if (!r) return null;
      if (r.bytes >= 10 * 1024 * 1024 || Math.min(r.width, r.height) < 300) fail('美术送模', '不合送模规格 ' + r.路径);
      const stop = 停用图源原因(reviews, list.限用按摘要, r.sha256, episode);
      if (stop) fail('美术停用', '@图片' + (i + 1) + ' ' + r.路径 + ' ' + stop);
      const info = { ...r, ...classify(r.sha256, r.路径) };
      const id = charId(ref.label);
      const sources = characters.get(id);
      if (sources) {
        const matched = sources.map(s => get(s, id)).find(x => x?.sha256 === r.sha256);
        if (matched) info.同单角色图 = matched.路径;
        else fail('KF角色图源冲突', '@图片' + (i + 1) + ' 声明 ' + id + '，实际图与同单成图摘要不符：' + r.路径);
      }
      return info;
    });
    const result = job.output ? get(job.output, '出图') : null;
    if (!job.loose) {
      if (mode === '原图复用' && refs.length === 0) {
        fail('空复用项', '原图复用须在参考槽绑定可核的原件图，禁止空任务通过');
      } else if (mode === '合成' && refs.length === 0) {
        fail('空合成项', '合成任务须绑定来源图层（@图片1..N），禁止空任务通过');
      } else if (mode === '套版' && refs.length === 0 && !result) {
        fail('空套版项', '套版任务须绑定视觉母版参考或指定输出图，禁止空任务通过');
      }
    }
    if (result && (outputs.has(result.路径) || refs.some(r => r?.路径 === result.路径))) {
      fail('美术输出', '同路径重复交付或覆盖参考');
    }

    const bound = new Set(refs.filter(Boolean).map(x => x.sha256));
    // 1. 明确登记为“限用”的旧图直接提示，防止误把带错状态的旧图当母版
    for (const r of refs.filter(Boolean)) {
      const limitNote = list.限用按摘要[r.sha256];
      if (limitNote && !limitNote.停用起集) {
        warnings.push('[美术限用] ' + label + ' 挂入了限用对照图「' + limitNote.名称 + '」：' + limitNote.限用);
      }
    }

    // 工具和模型同时出现时取最严上限。纯本地制作无需虚构生图通道。
    const cap = channelLimit(job, header, policy.通道上限);
    const remote = job.tool || job.model || mode === '整图' || mode === '分层';
    if (cap === null && refs.length && remote) {
      fail('参考容量待核', '未确认生图通道容量，须核实通道或填写实际参考上限，禁止擅自删图');
    } else if (cap === 0 || (cap !== null && refs.length > cap)) {
      fail('参考容量', '当前挂图 ' + refs.length + '，通道上限 ' + cap + '。请核实容量、换通道或分层制作，禁止擅自删减关键母版');
    }

    // 3. 局修硬门禁（仅当显式标注 制作方式=局修 或提供 遮罩 时触发，不再靠自然语言关键词猜）
    const local = mode === '局修' || Boolean(job.mask);
    const parent = outputs.get(refs[0]?.路径);
    if (parent && mode === '整图') {
      warnings.push('[全图连洗提醒] ' + label + ' 首槽引用了同批过程/候选图，如非分层合成请退回一代原母版或改走 1:1 遮罩局修');
    }
    let mask = null;
    if (local) {
      const base = refs[0];
      if (!base) fail('局修底图', '首槽须挂原底图');
      if (!job.mask) fail('局修遮罩', '显式局修缺 1:1 遮罩，不能放行');
      else mask = get(job.mask, '遮罩');
      if (result && base && !sameSize(base, result)) fail('局修尺寸', size(base) + ' → ' + size(result));
      else if (base && mask) {
        try { verifyMask(dir, base, mask, result, ffmpeg); }
        catch (e) { fail('局修范围', e.message.slice(0, 120)); }
      }
    }

    // 4. UI 视觉母版绑定硬检（只核已登记母版有没有挂、公私域标对没有；语义与审美交独立审图）
    const svg = uiText(dir, source, job);
    const isUi = /(?:^|[^A-Z0-9])UI[_-]?\d|片内界面|私域浮卡|全息面板/iu.test([label, job.id, job.output].join(' '))
      || mode === '套版' || Boolean(job.domain);
    const beforeUI = errors.length;
    const uiMasters = list.配置存在 ? matchUiMaster(job, list, fail) : [];
    if (new Set(uiMasters.map(m => m.界面)).size > 1) fail('UI权限', '同一界面任务混入公播和私域母版');
    if (isUi && !list.配置存在) {
      fail('美术依据', '未找到 配置/美术取用.json，无法核实 UI 母版');
    } else if (isUi && !uiMasters.length && errors.length === beforeUI) {
      fail('UI继承', '未匹配已定调界面母版，首次定调或改版须先交带桥两案拍板并登记母版');
    }
    for (const m of uiMasters) {
      if (job.domain && m.界面 && job.domain !== m.界面) {
        fail('UI权限', '归属冲突，应属「' + m.界面 + '」');
      }
      const missingMasters = m.母版.filter(k => !bound.has(list.对照图[k]?.sha256));
      if (missingMasters.length) {
        fail('UI母版', '未绑定已定调视觉母版：' + missingMasters.join('、'));
      }
    }

    const comparisonSha256 = SHA(JSON.stringify([label, mode, list.剧本 || null, refs.map(r => r?.sha256), result?.sha256, mask?.sha256, text]));
    // 5. 同图跨镜须逐一有据。错用时不把其他镜的通过意见带到当前对照页。
    let review = result && job.process ? reviews.bySha256.get(result.sha256) || null : null;
    if (result && !job.process) {
      const id = job.id || label;
      const role = label + ' ' + id;
      for (const binding of shotBindings.get(id.toUpperCase()) || [{ seg: id }]) {
        const pos = framePosition(role);
        const layoutTitleConflict = job.isLayoutRef && frameUse(role).locked;
        if (layoutTitleConflict) {
          review = { sha256: result.sha256, approved: false, validApproved: false, scopeError: 'REF_LAYOUT 布局图标题不得声明为首帧/起幅或尾帧/尾幅，请改写为布局参考或构图参考' };
          break;
        }
        const scopeError = directorMismatch(binding, result, pos, readDirector, !!directorSource);
        if (scopeError) {
          review = { sha256: result.sha256, approved: false, validApproved: false, scopeError };
          break;
        }
        review = 匹配静帧验收(reviews, result.sha256, { episode, seg: binding.seg, role, isKeyFrame: Boolean(job.isKf || (job.isLayoutRef && !pos)),
          stateIntent: job.stateIntent, comparisonSha256, comparisonGenerated: true }) || null;
        if (!review?.validApproved) break;
      }
    }
    if (review?.scopeError) {
      fail('静帧用途', review.scopeError);
    } else if (review?.conflict) {
      fail('静帧冲突', '独立审图记录存在冲突结论（' + review.conflictDetail + '），核清前禁止放行');
    } else if (review?.rejected) {
      fail('静帧退回', '独立审图已退回该图（' + (review.note || '见静帧验收记录') + '）');
    } else if (review?.approved && !review?.validApproved) {
      fail('静帧缺项', '独立审图通过记录缺少审图人或审图依据/意见，补齐前不能判为通过');
    }
    const reviewStatus = job.process ? '过程不取用'
      : !result ? '未出图'
      : review?.validApproved ? '已独立审图通过'
      : review?.scopeError ? '静帧用途不符'
      : review?.conflict ? '独立审图冲突'
      : review?.rejected ? '独立审图退回'
      : '待实看与独立复审';

    const anchors = {};
    for (const m of uiMasters) {
      for (const k of m.母版) {
        if (list.对照图[k]?.路径) anchors[k] = list.对照图[k].路径;
      }
    }
    const row = {
      名称: label,
      过程: !!job.process,
      来源: list.剧本 || null,
      制作方式: mode,
      方式: mode,
      参考: refs,
      对照图: anchors,
      仅对照: [],
      输出: result,
      矢量文字: svg || undefined,
      独立审图: review,
    };
    if (parent) row.一代底图 = parent.一代底图 || parent.参考[0]?.路径;
    if (list.上集实片) row.上集实片 = list.上集实片;
    if(job.stateIntent) row.状态要求=job.stateIntent;
    row.对照摘要 = comparisonSha256;
    if (review?.legacyComparison) warnings.push(label + ' 旧审图未绑定对照摘要，只证明原图原用途，请实看当前状态');
    row.验收 = reviewStatus;
    rows.push(row);
    if (result) outputs.set(result.路径, row);
  }
  return rows;
}
