import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { imageHeader } from './图片头.mjs';
import { directorReferenceRows } from './卡片表格.mjs';
import { 文件摘要 } from './存储.mjs';
import { resolveMediaBinaries } from './后期/环境与锁.mjs';
import { frameRole, inspectOiiModePlan } from './视频内容路由.mjs';

// 只读本地计划、取帧实物和既有干跑回执。不调用 Oii CLI，不写画布，不签发生成权限。
function localFile(base, name) {
  if (typeof name !== 'string' || !name.trim() || /^(?:[\\/]{2}|[a-z]+:\/\/)/iu.test(name.trim())) {
    throw Error('须指定本地文件路径');
  }
  const file = path.resolve(base, name);
  if (!fs.statSync(file).isFile()) throw Error('不是普通文件');
  return file;
}

function readJson(base, name) {
  return JSON.parse(fs.readFileSync(localFile(base, name), 'utf8').replace(/^\uFEFF/u, ''));
}

// 实尾须有导演表或首槽来源。文件名只作冲突提示，不能证明来源。
const shotKey = value => String(value ?? '').trim().toUpperCase().replace(/^EP?\d+[-_]/u, '');

const episode = seg => Number(/^EP?(\d+)[-_]/iu.exec(String(seg).trim())?.[1]) || null;
function directorRefs(base, source) {
  const refs = new Map();
  const seen = new Set();
  for (const {seg, detail, value} of directorReferenceRows(fs.readFileSync(localFile(base, source), 'utf8'))) {
    const key = shotKey(seg);
    const slot = (detail ? 'detail/' : 'main/') + key;
    if (seen.has(slot)) throw Error('导演表镜号重复 ' + key);
    seen.add(slot);
    refs.set(key,[refs.get(key),value].filter(Boolean).join('；'));
  }
  return refs;
}

// 限定本地解码、末端 0.25s（24fps 约六帧）。按解码像素比对，PNG 元数据不影响核验。
function frameHashes(file, tail) {
  const { ffmpeg, env } = resolveMediaBinaries();
  return execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-threads', '1',
    ...(tail ? ['-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi', '-sseof', '-0.25'] : []),
    '-i', file, '-map', '0:v:0', '-filter_threads', '1', '-threads', '1',
    '-frames:v', tail ? '24' : '1', '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'framehash', '-'],
    { env, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })
    .match(/[a-f0-9]{64}$/gimu) ?? [];
}

export function inspectTailFrame(shot, { director = '', upstream, resolve, errors, pending = errors }) {
  const first = shot.refs?.[0];
  // 实尾作全能图一仍须比对原片，不能因未锁帧而跳过串行检查。
  const declared=r=>r?.from!=null || r?.sourceVideo!=null || r?.sourceFrame!=null || r?.sourceVideoSha256!=null;
  if (shot.refs?.slice(1).some(declared)) return errors.push('[实尾接镜] '+shot.seg+' 来源凭据须在首图，禁止错槽绕过比对');
  const omniTail = shot.mode === 'omni2Video' && (/实尾/u.test(first?.role || '') || declared(first));
  const ref = frameRole(first?.role) === '首帧' || omniTail || declared(first) ? first : null;
  if (omniTail && !first.from) return pending.push('[实尾接镜] ' + shot.seg + ' 全能图一须注明上镜 from');
  const decision = [director, shot.参考取舍].join('；');
  const cue = decision.replace(/[*\x60\s]/gu, '')
    .replace(/实际(?:末|尾)帧|实拍尾帧|实尾帧/gu, '实尾')
    .replace(/(?:不再?|禁(?:止)?|无需)(?:首帧)?(?:取|接|用)[^，。；,;]*/gu, '');
  const named = cue.match(/(?:首(?:帧|幅)?(?:取自?|接|用|[:：])|接)((?:EP?\d+[-_])?S\d+[A-Z0-9]*)的?实尾/iu)?.[1]
    || cue.match(/((?:EP?\d+[-_])?S\d+[A-Z0-9]*)的?实尾(?:作|用|当|设)(?:为|作)?首(?:帧|幅)/iu)?.[1];
  const from = shotKey(ref?.from || named);
  if (!from && !declared(ref) && !/CHAIN_TAIL_FRAME|(?:取自?|接|用)(?:上|前)一?(?:镜|段)(?:的)?实尾/iu.test(cue)) {
    // 旧稿可能丢失 from。首图指向另一镜尾幅时，先对导演取舍，避免把预制尾图当成并发许可。
    if (ref && !/切角|换景别|独立(?:起幅|起拍|试拍)|另起|不接(?:上|前)|ANGLE_CUT_REFRAME/iu.test(decision)) {
      const name = path.basename(String(ref.file || ref.rel || ref.path || ''));
      const other = name.match(/(?:^|[-_])(S\d+[A-Z0-9]*)[-_](?:END(?:[_.-]|$)|[^.]*实尾)/iu)?.[1];
      if (other && shotKey(other) !== shotKey(shot.seg)) {
        pending.push('[实尾接镜] ' + shot.seg + ' 首图疑似取自 ' + other + ' 尾幅，需对照 directorSource 或参考取舍，不能仅凭文件名确认');
      }
    }
    return;
  }
  const where = '[实尾接镜] ' + (pending === errors ? shot.seg + ' ' : '');
  if (!from || !ref || ref.mediaType !== 'image') return pending.push(where + '须在首帧图槽注明上镜 from');
  const ep = episode(shot.seg) ?? shot.epNum;
  const sourceEp = episode(ref.from) ?? episode(named) ?? ep;
  if (named && (from !== shotKey(named) || (episode(named) && episode(named) !== sourceEp))) {
    return errors.push(where + '首帧来源与导演表 ' + named + ' 不符');
  }
  const matches = (seg, n) => shotKey(seg) === from && (sourceEp == null || (episode(seg) ?? n ?? ep) === sourceEp);
  const prior = upstream(matches);
  if (matches(shot.seg, ep) || prior?.blocked) return errors.push(where + from + ' 未就绪，须串行，不可同批并发');
  const video = prior?.file || ref.sourceVideo;
  const frame = ref.file || ref.rel || ref.path;
  if (!frame || !video) return pending.push(where + '等待 ' + from + ' 回片并抽帧，需实图和原片 sourceVideo');
  try {
    const source = resolve(video);
    if (prior?.file && ref.sourceVideo && source !== resolve(ref.sourceVideo)) {
      return errors.push(where + '声明的 sourceVideo 与登记上游原片不一致');
    }
    if (!/\.(?:mp4|mov|m4v|webm|mkv|avi)$/iu.test(source)) throw Error('需视频原片');
    const tail = frameHashes(source, true);
    const image=resolve(frame), wanted=frameHashes(image,false)[0];
    if (tail.length < 2 || !tail.includes(wanted)) {
      return errors.push(where + '首帧未对上 ' + from + ' 实尾，预制图不可替代，修脸等改图请按新用途复审');
    }
    const {ffprobe,env}=resolveMediaBinaries();
    const total=Number(execFileSync(ffprobe,['-v','error','-protocol_whitelist','file','-select_streams','v:0',
      '-count_frames','-show_entries','stream=nb_read_frames','-of','csv=p=0',source],{
      env,encoding:'utf8',windowsHide:true,timeout:15000,stdio:['ignore','pipe','pipe']}).trim());
    if (!Number.isSafeInteger(total) || total<tail.length || tail.length===24) throw Error('无法定位实际帧号');
    const possible=tail.flatMap((hash,i)=>hash===wanted?[total-tail.length+i]:[]);
    const sourceSha256=文件摘要(source).sha256;
    if ((ref.sourceFrame!=null && !possible.includes(ref.sourceFrame)) ||
        (ref.sourceVideoSha256!=null && ref.sourceVideoSha256!==sourceSha256)) {
      return errors.push(where+'上游取帧位置或原片摘要变化，请复核动作接点');
    }
    return {from:ref.from,sourceSha256,imageSha256:文件摘要(image).sha256,
      frame:ref.sourceFrame??(possible.length===1?possible[0]:null),possible,scope:'像素出处。另核前后动作与落音'};
  } catch (err) {
    errors.push(where + '无法核验 ' + from + ' 原片与实尾（' + (err.code ?? err.message) + '）');
  }
}

const mediaTypes = ['image', 'video', 'audio'];

function inspectReceipt(receipt, spec, refs, errors) {
  const body = receipt?.data ?? receipt;
  const resolved = body?.resolved;
  const args = resolved?.arguments;
  if (receipt?.ok === false || body?.valid !== true || resolved?.media_type !== 'video' || !args) {
    errors.push('缺有效 Oii 视频干跑回执，空草稿和普通参考不能证明锁帧');
    return null;
  }
  if (Number(resolved.model_id) !== spec.modelId) errors.push('干跑模型 ID 与稿件不符');
  for (const [key, expected] of Object.entries(spec.args)) {
    if (args[key] !== expected) errors.push('干跑 ' + key + ' 与稿件不符');
  }
  // CLI 分媒体打包，组内顺序决定首尾槽。不能只看图数，也不能只看计划里的 mode。
  const ordered = mediaTypes.flatMap(type => refs.filter(ref => ref?.mediaType === type));
  const actual = resolved.references ?? [];
  if (!Array.isArray(actual) || actual.length !== ordered.length || ordered.some((ref, i) =>
    actual[i]?.kind !== 'media' || actual[i].mediaType !== ref.mediaType || actual[i].uri !== ref.uri)) {
    errors.push('干跑实绑媒体、URI 或顺序与计划不符');
  }
  for (const type of mediaTypes) {
    const urls = args[type + 'Url'] ?? [];
    const expected = ordered.filter(ref => ref.mediaType === type).map(ref => ref.uri);
    if (!isDeepStrictEqual(urls, expected)) errors.push('干跑参数 ' + type + 'Url 的实际槽位不符');
  }
  return args.generateMode ?? null;
}

function inspectShot(shot, base, defaults) {
  const refs = Array.isArray(shot.refs) ? shot.refs : [];
  const { mode, required, errors } = inspectOiiModePlan(shot);
  const pending = [];
  const modelId = Number(shot.modelId ?? defaults.modelId ?? 90);
  const aspectRatio = shot.ratio ?? defaults.ratio ?? '16:9';
  const resolution = shot.resolution ?? defaults.resolution ?? '1080p';
  const { duration, prompt } = shot;
  if (![90, 91].includes(modelId)) errors.push('本预检仅支持 HappyWan 90/91');
  if (!Number.isInteger(duration) || duration < 2 || duration > 45) errors.push('时长须为 2–45 的整数秒');
  if (typeof prompt !== 'string' || !prompt.trim()) errors.push('缺少本镜提示词');
  if (shot.refs != null && !Array.isArray(shot.refs)) errors.push('refs 必须为数组');
  const hashes = new Set();
  const uris = new Set();
  for (const [i, ref] of refs.entries()) {
    const label = '槽 ' + (i + 1) + ' ' + (ref?.role ?? '参考') + ' ';
    if (!mediaTypes.includes(ref?.mediaType)) {
      errors.push(label + '须指定 image、video 或 audio');
      continue;
    }
    if (ref.uri != null) {
      if (typeof ref.uri !== 'string' || !ref.uri.startsWith('hogi://' + ref.mediaType + '/')
        || !/^hogi:\/\/\w+\/(?!(?:pending_|dryrun_))[^/?#\\\s]+$/iu.test(ref.uri)) {
        errors.push(label + 'URI 无效或仍是占位符');
      } else if (uris.has(ref.uri)) errors.push(label + '重复绑定同一 URI');
      uris.add(ref.uri);
    }
    if (shot.dryRun && (!ref.uri || !ref.sha256)) pending.push(label + '缺少 URI 或 SHA-256，无法核实回执与实物绑定');
    const name = ref.file ?? ref.rel ?? ref.path;
    if (!name) {
      pending.push(label + '缺实物' + (ref.from ? '，待取自 ' + ref.from : ''));
      continue;
    }
    try {
      const data = fs.readFileSync(localFile(base, name));
      if (!data.length || (ref.mediaType === 'image' && !imageHeader(data))) {
        errors.push(label + '素材为空或不是可核验的 PNG/JPEG');
      }
      const sha = createHash('sha256').update(data).digest('hex');
      if (ref.sha256 != null && sha !== String(ref.sha256).toLowerCase()) errors.push(label + '实物 SHA-256 与稿件不符');
      if (required === 'frame2Video' && hashes.has(sha)) errors.push(label + '首尾帧实物相同，请核实取帧');
      hashes.add(sha);
    } catch (err) {
      errors.push(label + '无法读取素材 ' + name + '（' + (err.code ?? err.message) + '）');
    }
  }
  let observedMode = null;
  if (shot.dryRun) {
    const args = { generateMode: mode, duration, prompt, aspectRatio, resolution };
    try {
      observedMode = inspectReceipt(readJson(base, shot.dryRun), { modelId, args }, refs, errors);
    } catch (err) {
      errors.push('无法读取干跑 JSON（' + (err.code ?? err.message) + '）');
    }
  } else {
    pending.push('缺本镜 CLI 干跑回执，空草稿不能证明实际模式');
  }
  return { seg: shot.seg, mode, required, observedMode, errors, pending };
}

export function checkOiiVideoModes(source) {
  const file = localFile(process.cwd(), source);
  const plan = readJson(path.dirname(file), path.basename(file));
  if (!Array.isArray(plan?.shots) || !plan.shots.length) throw Error('JSON 须包含非空 shots 数组');
  const base = path.dirname(file);
  const board = plan.directorSource == null ? null : directorRefs(base, plan.directorSource);
  const seen = new Set();
  const shots = plan.shots.map(shot => {
    const seg = typeof shot?.seg === 'string' ? shot.seg.trim() : '';
    if (!seg || seen.has(seg)) throw Error('镜号 seg 缺失或重复 ' + seg);
    seen.add(seg);
    const result = inspectShot(shot, base, plan);
    const director = board?.get(shotKey(seg));
    if (board && !director) result.errors.push('导演表未找到本镜参考取舍');
    const tail=inspectTailFrame(shot, { director, upstream: matches => ({ blocked: plan.shots.some(s => matches(s?.seg, s?.epNum)) }),
      resolve: name => localFile(base, name), errors: result.errors, pending: result.pending });
    if (tail?.sourceSha256) result.tailEvidence=tail;
    return result;
  });
  const errors = shots.flatMap(s => s.errors.map(error => s.seg + ' ' + error));
  const pending = shots.flatMap(s => s.pending.map(issue => s.seg + ' ' + issue));
  return {
    ok: !errors.length && !pending.length, scope: '仅核本地稿件与 CLI 干跑，不能证明画布锁帧或授权生成',
    errors, pending, shots,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { 来源: { type: 'string' } } });
    if (!values.来源) throw Error('用法 node 工作室/源码/Oii视频模式预检.mjs --来源 <分镜稿.json>');
    const report = checkOiiVideoModes(values.来源);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
  }
}
