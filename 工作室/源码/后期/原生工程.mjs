import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { SHA, 文件摘要, 本地路径 } from '../存储.mjs';
import { assertOpenFilmWritable, probeMedia } from './环境与锁.mjs';

const CLIP_TAGS = new Set(['video', 'audio', 'img', 'iframe']);
const MANAGED_TRACK = /^(?:track_main_picture(?:_(?:[ab]|dissolve))?|track_v2_cutaways|layer_(?:overlays(?:_\d+)?|impact_fx)|track_(?:vo_(?:main|system|cosmic|danmaku|native_.+)|sfx(?:_ui)?|ambience|bgm))(?:_auto)?$/u;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TAGS = new Set(['script', 'style', 'textarea', 'title']);
const WRITE_LOCK = new AsyncLocalStorage();
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function decodeAttr(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu, (entity, token) => {
    if (token[0] !== '#') return ENTITY[token.toLowerCase()] ?? entity;
    const code = token[1]?.toLowerCase() === 'x' ? Number.parseInt(token.slice(2), 16) : Number(token.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

export function escapeFilmAttr(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function readAttrs(markup) {
  const entries = new Map();
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gu;
  for (const match of markup.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    if (!entries.has(name)) entries.set(name, { raw: match[0], value: decodeAttr(match[2] ?? match[3] ?? match[4] ?? '') });
  }
  return entries;
}

function htmlTree(html) {
  const root = { children: [] };
  const stack = [root];
  const tags = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/?([a-z][a-z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/giu;
  for (let tag; (tag = tags.exec(html));) {
    if (!tag[1]) continue;
    const name = tag[1].toLowerCase();
    const data = tag[0];
    if (data.startsWith('</')) {
      const match = stack.findLastIndex(node => node.tag === name);
      if (match > 0) {
        for (const unclosed of stack.slice(match + 1)) unclosed.end = tag.index;
        const node = stack[match];
        node.innerEnd = tag.index;
        node.end = tags.lastIndex;
        stack.length = match;
      }
      continue;
    }
    const entries = readAttrs(tag[2].replace(/\/$/u, ''));
    const node = {
      tag: name, id: entries.get('id')?.value, entries,
      attrs: Object.fromEntries([...entries].map(([key, entry]) => [key, entry.value])),
      start: tag.index, startEnd: tags.lastIndex, innerEnd: tags.lastIndex, end: tags.lastIndex, children: [],
    };
    stack.at(-1).children.push(node);
    if (VOID_TAGS.has(name) || data.endsWith('/>')) continue;
    if (RAW_TAGS.has(name)) {
      const close = new RegExp('</' + name + '\\s*>', 'giu');
      close.lastIndex = tags.lastIndex;
      const end = close.exec(html);
      node.innerEnd = end?.index ?? html.length;
      node.end = end ? close.lastIndex : html.length;
      tags.lastIndex = node.end;
    } else {
      stack.push(node);
    }
  }
  for (const node of stack.slice(1)) {
    node.innerEnd = html.length;
    node.end = html.length;
  }
  return root;
}

function flatten(node) {
  return node.children.flatMap(child => [child, ...flatten(child)]);
}

export function parseOpenFilmDocument(html) {
  const root = htmlTree(html);
  const nodes = flatten(root);
  const body = nodes.find(node => node.tag === 'body');
  const head = nodes.find(node => node.tag === 'head');
  const container = body ?? nodes.find(node => node.tag === 'film') ?? nodes.find(node => node.tag === 'html') ?? root;
  const raw = node => html.slice(node.start, node.end);
  const tracks = container.children.filter(node => node.tag === 'section').map(node => ({
    ...node, raw: raw(node),
    clips: node.children.filter(child => CLIP_TAGS.has(child.tag)).map(child => ({ ...child, raw: raw(child) })),
  }));
  const styles = (head?.children ?? []).filter(node => node.tag === 'style' || (node.tag === 'link' && node.attrs.rel?.toLowerCase() === 'stylesheet'));
  return { tracks, head, body, styles, nodes, raw };
}

const has = (item, key) => Object.hasOwn(item.attrs, key);
const isManaged = track => MANAGED_TRACK.test(track.id ?? '') || track.attrs['data-pipeline-track'] === 'true';
const isManual = clip => clip.attrs['data-manual'] === 'true' || has(clip, 'data-link');

function openTag(tag, entries) {
  return '<' + tag + (entries.length ? ' ' + entries.join(' ') : '') + '>';
}

function closeTag(node) {
  return VOID_TAGS.has(node.tag) ? '' : '</' + node.tag + '>';
}

export function applyDeclaredOpenFilmOverrides(html, byId) {
  if (!byId.size) return html;
  const clips = parseOpenFilmDocument(html).tracks.flatMap(track => track.clips).filter(clip => byId.has(clip.id));
  let result = html;
  for (const clip of clips.reverse()) {
    const entries = byId.get(clip.id);
    if (!Array.isArray(entries)) throw new Error('OpenFilm 片段 ' + clip.id + ' 的声明式 overrides 需要 JSON 数组');
    const attrs = new Map(clip.entries);
    attrs.delete('data-generated-fade');
    attrs.set('data-pipeline-overrides', { raw: 'data-pipeline-overrides="explicit"' });
    attrs.set('overrides', { raw: 'overrides="' + escapeFilmAttr(JSON.stringify(entries)) + '"' });
    result = result.slice(0, clip.start) + openTag(clip.tag, [...attrs.values()].map(entry => entry.raw)) + result.slice(clip.startEnd);
  }
  return result;
}

export function openFilmLocalRef(ref, { decode = true } = {}) {
  const link = ref?.trim().split(/[?#]/u)[0]?.trim();
  if (!link || (/^[a-z][a-z\d+.-]*:/iu.test(link) && !/^[a-z]:[/\\]/iu.test(link))) return null;
  if (!decode) return link;
  try { return decodeURIComponent(link); } catch { return null; }
}

function pathFromRef(root, ref, fromRel = 'film.html') {
  const decoded = openFilmLocalRef(ref);
  if (!decoded || /^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(decoded)) return null;
  const rel = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), decoded.replaceAll('\\', '/')));
  if (rel === '..' || rel.startsWith('../')) return null;
  try { return { rel, abs: 本地路径(root, rel) }; } catch { return null; }
}

function pathsInHtml(html) {
  const nodes = flatten(htmlTree(html));
  const refs = [];
  const css = [];
  for (const node of nodes) {
    for (const name of ['src', 'href', 'poster', 'data-src', 'data-dependency', 'data-dependencies']) {
      if (!has(node, name)) continue;
      const value = node.attrs[name];
      if (name === 'data-dependencies') {
        try {
          const parsed = JSON.parse(value);
          if (Array.isArray(parsed)) refs.push(...parsed.filter(ref => typeof ref === 'string'));
          else refs.push(...value.split(/\s*,\s*/u));
        } catch { refs.push(...value.split(/\s*,\s*/u)); }
      } else refs.push(value);
    }
    if (has(node, 'srcset')) refs.push(...node.attrs.srcset.split(',').map(item => item.trim().split(/\s+/u)[0]));
    if (has(node, 'style')) css.push(node.attrs.style);
    if (node.tag === 'style') css.push(html.slice(node.startEnd, node.innerEnd));
  }
  return [...refs, ...css.flatMap(cssReferences), ...scriptReferences(html)];
}

function cssReferences(content) {
  return [...content.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|@import\s+["']([^"']+)["']/giu)]
    .map(match => match[1] ?? match[2] ?? match[3] ?? match[4]);
}

function scriptReferences(content) {
  return [...content.matchAll(/["'\x60]((?:\.{1,2}\/|assets\/|pages\/|fonts\/|scenes\/|vendor\/)[^"'\x60<>\r\n$]+?\.[a-z0-9]{2,6}(?:[?#][^"'\x60<>\r\n]*)?)["'\x60]/giu)]
    .map(match => match[1]);
}

function projectFiles(dir, prefix = '') {
  if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.')) return [];
    const rel = prefix + entry.name;
    if (entry.isDirectory()) return projectFiles(path.join(dir, entry.name), rel + '/');
    return entry.isFile() ? [rel] : [];
  });
}

function hasOpaqueDynamicAssetRef(content) {
  // 豁免清透公播内置反射层解码内存 base64 采样条的固定语句，避免自产 HUD 页误吸进无关 assets
  const cleaned = String(content || '').replace(/this\.im\.src\s*=\s*src\s*;\s*await\s+this\.im\.decode\(\)/gu, '');
  if (/(?:\b(?:fetch|import)\s*\(\s*(?!["'])|\.(?:src|href)\s*=\s*(?!["'])|\bnew\s+URL\s*\(\s*(?!["']))/u.test(cleaned)) {
    return true;
  }
  for (const m of cleaned.matchAll(/[\x60]([^\x60]*\$\{[\s\S]*?)[\x60]/gu)) {
    const body = m[1];
    if (/(?:^|[\s"'(=:])(?:assets|pages|fonts|scenes|\.\.?)\/|\.(?:png|jpe?g|webp|svg|gif|bmp|mp4|mov|webm|wav|mp3|m4a|ogg|html?|css|m?js|ttf|otf|ttc|woff2?)\b/iu.test(body)) {
      return true;
    }
  }
  return false;
}

export function collectOpenFilmDependencies(projDir, html, { fromRel = 'film.html', readFile = null, conservative = false } = {}) {
  const result = new Set();
  const missing = new Set();
  const pending = pathsInHtml(html).map(ref => [ref, fromRel]);
  const read = readFile ?? (rel => {
    const abs = 本地路径(projDir, rel);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : null;
  });
  let opaque = false;
  while (pending.length) {
    const [ref, source] = pending.pop();
    const target = pathFromRef(projDir, ref, source);
    if (!target || result.has(target.rel) || missing.has(target.rel)) continue;
    if (!/\.(?:html?|css|m?js|svg)$/iu.test(target.rel)) {
      if (fs.existsSync(target.abs) || readFile?.(target.rel, { existsOnly: true })) result.add(target.rel);
      else missing.add(target.rel);
      continue;
    }
    const content = read(target.rel);
    if (content === null) {
      missing.add(target.rel);
      continue;
    }
    result.add(target.rel);
    const refs = /\.css$/iu.test(target.rel) ? cssReferences(content)
      : /\.(?:html?|svg)$/iu.test(target.rel) ? pathsInHtml(content) : scriptReferences(content);
    pending.push(...refs.map(next => [next, target.rel]));
    if (conservative && hasOpaqueDynamicAssetRef(content)) opaque = true;
  }
  const references = opaque ? new Set(result) : result;
  if (opaque) {
    for (const top of ['assets', 'pages', 'fonts', 'scenes']) {
      for (const rel of projectFiles(path.join(projDir, top), top + '/')) result.add(rel);
    }
  }
  return { files: result, references, missing, opaque };
}

export function openFilmDependencyHash(files, hashFile) {
  return SHA(JSON.stringify([...files].sort().map(rel => [rel, hashFile(rel)])));
}

function dossier(projDir, oldHtml) {
  const oldDoc = parseOpenFilmDocument(oldHtml);
  const fragments = oldDoc.styles.map(oldDoc.raw);
  for (const track of oldDoc.tracks) {
    if (has(track, 'locked') || !isManaged(track)) fragments.push(track.raw);
    else fragments.push(...track.clips.filter(clip => isManual(clip) || has(clip, 'overrides') || has(clip, 'style')).map(clip => clip.raw));
  }
  const deps = collectOpenFilmDependencies(projDir, fragments.join('\n'), { conservative: true });
  const protectedPaths = deps.files;
  const sideTimelines = projectFiles(path.join(projDir, 'timelines'), 'timelines/').filter(rel => rel.endsWith('/film.html'));
  for (const relative of sideTimelines) {
    protectedPaths.add(relative);
    const sub = collectOpenFilmDependencies(projDir, fs.readFileSync(本地路径(projDir, relative), 'utf8'), { fromRel: relative, conservative: true });
    for (const rel of sub.files) protectedPaths.add(rel);
  }
  for (const top of ['assets', 'pages', 'scenes']) {
    for (const rel of projectFiles(path.join(projDir, top), top + '/')) {
      if (top === 'scenes' || path.posix.basename(rel).startsWith('manual_')) protectedPaths.add(rel);
    }
  }
  return { protectedPaths, sideTimelines };
}

function tryProjectLock(file, payload) {
  const temp = file + '.' + payload.token + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(payload), { flag: 'wx' });
  try {
    fs.linkSync(temp, file);
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const current = readIfFile(file, 'utf8');
    if (!current) return false;
    let pid;
    try { pid = JSON.parse(current).pid; } catch { return false; }
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); }
      catch (test) {
        if (test.code === 'ESRCH' && readIfFile(file, 'utf8') === current) {
          fs.rmSync(file, { force: true });
          try {
            fs.linkSync(temp, file);
            return true;
          } catch (retryErr) {
            if (retryErr.code !== 'EEXIST') throw retryErr;
          }
        }
      }
    }
    return false;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function withOpenFilmWriteLock(projDir, label, action) {
  const dir = assertOpenFilmWritable(projDir);
  const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
  if (WRITE_LOCK.getStore()?.has(key)) return action();
  const held = new Set(WRITE_LOCK.getStore());
  held.add(key);
  fs.mkdirSync(dir, { recursive: true });
  const file = 本地路径(dir, '.openfilm-pipeline.write.lock');
  const payload = { pid: process.pid, token: randomUUID(), label };
  const release = () => {
    if (readIfFile(file, 'utf8') === JSON.stringify(payload)) fs.rmSync(file, { force: true });
  };
  function run() {
    try {
      const result = WRITE_LOCK.run(held, action);
      if (result && typeof result.then === 'function') return Promise.resolve(result).finally(release);
      release();
      return result;
    } catch (err) { release(); throw err; }
  }
  if (tryProjectLock(file, payload)) return run();
  if (action.constructor.name !== 'AsyncFunction') throw new Error('OpenFilm 工程正在写入：' + projDir);
  return (async () => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
      if (tryProjectLock(file, payload)) return run();
    }
    throw new Error('等待 OpenFilm 工程写锁超时：' + projDir);
  })();
}

const OWNED_DATA = /^data-(?:silent-ok|ambient-only|transition-in|replace-windows|cutaway|impact-.+|pipeline-.+|generated-fade|jl-(?:source(?:-sha)?|anchor|split))$/u;

function clipWithAttributes(clip, old, report, { manualAudioBinding, previousBaseline, sameTimeline, protectedPaths }) {
  if (!old) return clip.raw;
  const attrs = new Map(clip.entries);
  const owned = new Set(['id', 'src', 'at', 'speed', 'volume', 'muted']);
  const base = previousBaseline?.[old.id];
  const hasStudioOverrides = has(old, 'overrides') && (base
    ? base.attrs.overrides !== old.attrs.overrides
    : !has(old, 'data-generated-fade'));
  for (const [key, value] of old.entries) {
    const manual = !owned.has(key) && !OWNED_DATA.test(key) && (!key.startsWith('data-') || !attrs.has(key));
    if (!manual || (key === 'overrides' && (!hasStudioOverrides || clip.attrs['data-pipeline-overrides'] === 'explicit'))) continue;
    if (key === 'style' && has(old, 'data-pipeline-anim')) {
      const animation = old.attrs['data-pipeline-anim'];
      const oldStyle = value.value.split(';').filter(declaration => !(declaration.trim().startsWith('animation:') && declaration.includes(animation))).join(';').trim();
      const style = [oldStyle, clip.attrs.style].filter(Boolean).join('; ');
      if (style) attrs.set(key, { raw: 'style="' + escapeFilmAttr(style) + '"' });
    } else if (key !== 'data-pipeline-anim') {
      if (key === 'style' && attrs.has(key)) {
        attrs.set(key, { raw: 'style="' + escapeFilmAttr(value.value + '; ' + clip.attrs.style) + '"' });
      } else attrs.set(key, value);
    }
  }
  if (hasStudioOverrides && clip.attrs['data-pipeline-overrides'] !== 'explicit') report.retainedOverrides.push(clip.id);
  const isImpactSlice = has(clip, 'data-impact-group') || Boolean(clip.id?.startsWith('fx_impact_'));
  if (sameTimeline && base && !isImpactSlice && !(clip.tag === 'audio' && has(old, 'data-jl-manual'))) {
    for (const key of ['at', 'speed', 'volume', 'muted']) {
      const oldHas = has(old, key);
      const baseHas = Object.hasOwn(base.attrs ?? {}, key);
      if (oldHas !== baseHas || (oldHas && old.attrs[key] !== base.attrs[key])) {
        if (old.entries.has(key)) attrs.set(key, old.entries.get(key));
        else attrs.delete(key);
      }
    }
    if ((old.attrs.src ?? null) !== (base.attrs?.src ?? null) && old.attrs.src) {
      const [oldRel, ...oldFrags] = String(old.attrs.src).split('#');
      const [baseRel] = String(base.attrs?.src ?? '').split('#');
      const [newRel] = String(clip.attrs.src ?? '').split('#');
      if (oldRel === baseRel && newRel) {
        const nextSrc = oldFrags.length ? `${newRel}#${oldFrags.join('#')}` : newRel;
        attrs.set('src', { value: nextSrc, raw: 'src="' + escapeFilmAttr(nextSrc) + '"' });
      } else if (protectedPaths?.has(oldRel) && old.entries.has('src')) {
        attrs.set('src', old.entries.get('src'));
      }
    }
  }
  if (clip.tag === 'audio' && has(old, 'data-jl-manual')) {
    const bindingMatches = old.attrs['data-jl-source-sha'] && old.attrs['data-jl-anchor']
      && old.attrs['data-jl-source-sha'] === clip.attrs['data-jl-source-sha']
      && old.attrs['data-jl-anchor'] === clip.attrs['data-jl-anchor'];
    if (bindingMatches && (!manualAudioBinding || manualAudioBinding(old, clip))) {
      for (const key of ['src', 'at', 'speed', 'volume', 'muted']) {
        if (old.entries.has(key)) attrs.set(key, old.entries.get(key));
        else attrs.delete(key);
      }
    } else {
      attrs.delete('data-jl-manual');
      report.bindingConflicts.push(clip.id);
    }
  }
  if (attrs.size === clip.entries.size && [...attrs].every(([key, value]) => value.raw === clip.entries.get(key)?.raw)) return clip.raw;
  return openTag(clip.tag, [...attrs.values()].map(attr => attr.raw)) + closeTag(clip);
}

function indexed(nodes, kind) {
  const index = new Map();
  for (const node of nodes) {
    if (!node.id) continue;
    if (index.has(node.id)) throw new Error('OpenFilm ' + kind + ' ID 重复：' + node.id);
    index.set(node.id, node);
  }
  return index;
}

function mergeTrack(track, generated, oldClips, frozenIds, report, options) {
  const fresh = generated?.clips ?? [];
  const freshIds = new Map(fresh.map(clip => [clip.id, clip]));
  const attrs = new Map((generated ?? track).entries);
  for (const [key, val] of track.entries) {
    if (!attrs.has(key) || !['id', 'data-pipeline-track'].includes(key)) attrs.set(key, val);
  }
  if (!track.clips.length && !generated?.clips.length) return track.raw;
  const clipRows = [];
  for (const clip of fresh) {
    if (frozenIds.has(clip.id)) {
      report.skippedLockedIds.push(clip.id);
      continue;
    }
    clipRows.push({ node: clip, html: clipWithAttributes(clip, oldClips.get(clip.id), report, options) });
  }
  const manual = track.clips.filter(clip => !options.generatedIds.has(clip.id) && !frozenIds.has(clip.id) && isManual(clip));
  for (const clip of manual) {
    const next = track.clips.find(candidate => candidate.start > clip.start && freshIds.has(candidate.id));
    const at = next ? clipRows.findIndex(row => row.node.id === next.id) : -1;
    if (at < 0) clipRows.push({ node: clip, html: clip.raw });
    else clipRows.splice(at, 0, { node: clip, html: clip.raw });
    report.manualClips.push(clip.id ?? clip.attrs.src);
  }
  if (!clipRows.length && !track.clips.length) return '';
  return [openTag('section', [...attrs.values()].map(attr => attr.raw)),
    ...clipRows.map(row => '  ' + row.html), '</section>'].join('\n');
}

export function mergeOpenFilmDocument(oldHtml, generatedHtml, options = {}) {
  const { readPage } = options;
  const oldDoc = parseOpenFilmDocument(oldHtml);
  const generated = parseOpenFilmDocument(generatedHtml);
  if (!generated.body || !generated.head) throw new Error('编译生成的 film.html 缺少 head/body');
  const report = { lockedTracks: [], manualTracks: [], manualClips: [], retainedOverrides: [], skippedLockedIds: [], bindingConflicts: [], unresolvedSelectors: [] };
  const target = indexed(generated.tracks, '轨道');
  const oldTracks = indexed(oldDoc.tracks, '轨道');
  const oldClips = indexed(oldDoc.tracks.flatMap(t => t.clips), '片段');
  indexed(generated.tracks.flatMap(t => t.clips), '片段');
  const frozenIds = new Set(oldDoc.tracks.filter(t => has(t, 'locked') || !isManaged(t)).flatMap(t => t.clips.map(c => c.id).filter(Boolean)));
  options.generatedIds = new Set(generated.tracks.flatMap(track => track.clips.map(clip => clip.id).filter(Boolean)));
  const pending = new Map(target);
  const trackRows = [];
  for (const track of oldDoc.tracks) {
    if (track.id?.endsWith('_auto') && oldTracks.has(track.id.slice(0, -5)) && has(oldTracks.get(track.id.slice(0, -5)), 'locked')) continue;
    const next = target.get(track.id);
    if (has(track, 'locked') || (!next && !isManaged(track))) {
      trackRows.push({ id: track.id, html: track.raw });
      report[has(track, 'locked') ? 'lockedTracks' : 'manualTracks'].push(track.id);
      if (next && has(track, 'locked')) {
        const newClips = next.clips.filter(clip => {
          if (!frozenIds.has(clip.id)) return true;
          report.skippedLockedIds.push(clip.id);
          return false;
        });
        const autoId = track.id + '_auto';
        const oldAuto = oldTracks.get(autoId);
        if (newClips.length || oldAuto?.clips.some(isManual)) {
          if (oldAuto && has(oldAuto, 'locked')) throw new Error('OpenFilm 锁轨旁路已被锁定：' + autoId);
          const placeholder = { ...next, id: autoId, entries: new Map(next.entries), clips: newClips };
          placeholder.entries.set('id', { raw: 'id="' + escapeFilmAttr(autoId) + '"' });
          const oldSide = oldAuto ?? { ...placeholder, clips: [] };
          trackRows.push({ id: autoId, html: mergeTrack(oldSide, placeholder, oldClips, frozenIds, report, options) });
        }
      }
    } else {
      trackRows.push({ id: track.id, html: mergeTrack(track, next, oldClips, frozenIds, report, options) });
    }
    pending.delete(track.id);
  }
  for (const [id, track] of pending) {
    const next = { ...track, clips: [] };
    const row = { id, html: mergeTrack(next, track, oldClips, frozenIds, report, options) };
    const nextTrack = generated.tracks.slice(generated.tracks.indexOf(track) + 1).find(other => trackRows.some(existing => existing.id === other.id));
    const index = nextTrack ? trackRows.findIndex(existing => existing.id === nextTrack.id) : trackRows.length;
    trackRows.splice(index, 0, row);
  }
  const legacyMain = trackRows.findIndex(row => row.id === 'track_main_picture');
  const legacyCut = trackRows.findIndex(row => row.id === 'track_v2_cutaways');
  if (!options.previousBaseline && legacyMain >= 0 && legacyCut === legacyMain + 1
    && !['track_main_picture', 'track_v2_cutaways'].some(id => report.lockedTracks.includes(id))) {
    const [cut] = trackRows.splice(legacyCut, 1);
    trackRows.splice(legacyMain, 0, cut);
  }
  const styles = oldDoc.styles.filter(node => node.attrs['data-pipeline-style'] !== 'true').map(oldDoc.raw);
  const oldBodyExtras = oldDoc.body?.children.filter(node => node.tag !== 'section').map(oldDoc.raw) ?? [];
  const html = generatedHtml.slice(0, generated.head.innerEnd) + (styles.length ? styles.join('\n') + '\n' : '')
    + generatedHtml.slice(generated.head.innerEnd, generated.body.startEnd) + '\n'
    + [...oldBodyExtras, ...trackRows.map(row => row.html).filter(Boolean)].join('\n') + '\n'
    + generatedHtml.slice(generated.body.innerEnd);
  if (readPage) {
    for (const track of parseOpenFilmDocument(html).tracks) {
      for (const clip of track.clips) {
        if (clip.tag !== 'iframe' || !has(clip, 'overrides')) continue;
        let overrides;
        try { overrides = JSON.parse(clip.attrs.overrides); } catch { overrides = null; }
        if (!Array.isArray(overrides)) {
          report.unresolvedSelectors.push((clip.id ?? clip.attrs.src) + '：overrides 需要 JSON 数组');
          continue;
        }
        const page = readPage(clip.attrs.src.split('#')[0]);
        const checkable = page === null ? [] : flatten(htmlTree(page));
        for (const override of overrides) {
          if (typeof override?.at !== 'string' || !/^#[\w-]+$/u.test(override.at)) continue;
          if (!checkable.some(node => '#' + node.id === override.at)) report.unresolvedSelectors.push((clip.id ?? clip.attrs.src) + '：' + override.at);
        }
      }
    }
  }
  return { html, report };
}

function readIfFile(abs, encoding) {
  try { return fs.readFileSync(abs, encoding); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function stamp(abs) {
  return fs.existsSync(abs) ? 文件摘要(abs).sha256 : null;
}

export function beginOpenFilmCompile(projDir, timelinePath) {
  const filmPath = 本地路径(projDir, 'film.html');
  const previous = readIfFile(filmPath, 'utf8') ?? '';
  const { protectedPaths, sideTimelines } = dossier(projDir, previous);
  const protectedHashes = new Map([...protectedPaths].map(rel => [rel, stamp(本地路径(projDir, rel))]));
  const timelineHash = stamp(timelinePath);
  const stageBase = 本地路径(projDir, '.pipeline-cache');
  fs.mkdirSync(stageBase, { recursive: true });
  const stage = fs.mkdtempSync(path.join(stageBase, '.compile-'));
  const staged = new Map();
  const remappedPaths = new Map();
  let saveStage = false;

  const find = rel => staged.get(rel) ?? 本地路径(projDir, rel);
  const read = (rel, { existsOnly = false } = {}) => existsOnly ? fs.existsSync(find(rel)) : readIfFile(find(rel), 'utf8');
  const working = rel => {
    const file = 本地路径(stage, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
  };
  const protect = (rel, sha) => {
    if (!protectedPaths.has(rel) || protectedHashes.get(rel) === sha) return rel;
    const ext = path.posix.extname(rel);
    const stem = ext ? rel.slice(0, -ext.length) : rel;
    const replacement = stem + '_pipeline_' + sha.slice(0, 16) + ext;
    if (protectedPaths.has(replacement) && protectedHashes.get(replacement) !== sha) {
      throw new Error('OpenFilm 生成文件与受保护路径冲突：' + replacement);
    }
    remappedPaths.set(rel, replacement);
    return replacement;
  };
  function queueFile(rel, file, sha, { resource = false } = {}) {
    const destRel = resource ? protect(rel, sha) : rel;
    const dest = 本地路径(projDir, destRel);
    if (!staged.has(destRel) && stamp(dest) === sha) return destRel;
    const queued = working('publish/' + destRel);
    if (file !== queued) fs.copyFileSync(file, queued);
    staged.set(destRel, queued);
    return destRel;
  }
  function copy(src, rel, { resource = true } = {}) {
    return queueFile(rel, src, 文件摘要(src).sha256, { resource });
  }
  function write(rel, data, { resource = true } = {}) {
    const sha = SHA(data);
    const destRel = resource ? protect(rel, sha) : rel;
    const dest = 本地路径(projDir, destRel);
    if (!staged.has(destRel) && stamp(dest) === sha) return destRel;
    const queued = working('publish/' + destRel);
    fs.writeFileSync(queued, data);
    staged.set(destRel, queued);
    return destRel;
  }
  function assertCurrent() {
    const currentSide = projectFiles(path.join(projDir, 'timelines'), 'timelines/').filter(rel => rel.endsWith('/film.html'));
    const changed = (readIfFile(filmPath, 'utf8') ?? '') !== previous || stamp(timelinePath) !== timelineHash
      || JSON.stringify(currentSide.sort()) !== JSON.stringify([...sideTimelines].sort())
      || [...protectedHashes].some(([rel, old]) => stamp(本地路径(projDir, rel)) !== old);
    if (changed) {
      saveStage = true;
      throw new Error('编译期间工程文件被修改，请基于 Studio 最新保存重新编译。暂存位于 ' + stage);
    }
  }
  function commit({ validate } = {}) {
    assertCurrent();
    const touched = [];
    try {
      const entries = [...staged].sort(([a], [b]) => Number(a === 'film.html') - Number(b === 'film.html'));
      for (const [rel, temp] of entries) {
        if (rel === 'film.html') assertCurrent();
        const dest = 本地路径(projDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const backup = fs.existsSync(dest) ? working('rollback/' + rel) : null;
        if (backup) fs.copyFileSync(dest, backup);
        const newHash = stamp(temp);
        fs.renameSync(temp, dest);
        touched.push({ dest, backup, newHash });
      }
      validate?.();
    } catch (error) {
      for (const { dest, backup, newHash } of touched.reverse()) {
        if (stamp(dest) !== newHash) continue;
        if (backup) fs.renameSync(backup, dest);
        else fs.rmSync(dest, { force: true });
      }
      throw error;
    }
  }
  function finish() {
    if (!saveStage) fs.rmSync(stage, { force: true, recursive: true });
  }
  return { previous, protectedPaths, remappedPaths, timelineHash, find, read, working, copy, write, commit, finish };
}

export function cleanUnusedOpenFilmFiles(projDir, html, keepAssetRels, keepPageRels, protectedPaths) {
  if (readIfFile(本地路径(projDir, 'film.html'), 'utf8') !== html) return false;
  const dependencies = collectOpenFilmDependencies(projDir, html, { conservative: true });
  const currentProtected = dossier(projDir, html).protectedPaths;
  const keep = new Set([...keepAssetRels, ...keepPageRels, ...protectedPaths, ...currentProtected, ...dependencies.files]);
  for (const top of ['assets', 'pages']) {
    for (const relative of projectFiles(path.join(projDir, top), top + '/')) {
      if (!keep.has(relative) && !path.posix.basename(relative).startsWith('manual_')) fs.rmSync(本地路径(projDir, relative), { force: true });
    }
  }
  return true;
}

function seconds(value) {
  const text = String(value ?? '').replace(/^npt:/u, '');
  if (/^\d+(?:\.\d+)?$/u.test(text)) return Number(text);
  const parts = text.split(':');
  return parts.length > 1 && parts.length <= 3 && parts.every(part => /^\d+(?:\.\d+)?$/u.test(part))
    ? parts.reduce((sum, part) => sum * 60 + Number(part), 0) : NaN;
}

export function splitOpenFilmSrc(rawSrc) {
  const [rel, ...fragments] = String(rawSrc ?? '').split('#');
  const params = fragments.join('#').split('&');
  const time = params.find(fragment => fragment.startsWith('t='));
  const [first, last] = time?.slice(2).split(',') ?? [];
  return {
    rel, start: first ? seconds(first) : null, end: last ? seconds(last) : null,
    stream: Number(params.find(fragment => fragment.startsWith('track='))?.slice(6) ?? 1),
  };
}

export function openFilmClipSpan(clip, sourceDuration = NaN) {
  const attr = clip.attrs;
  const { rel: src, start, end, stream } = splitOpenFilmSrc(attr.src);
  const sourceIn = start ?? 0;
  const sourceOut = end ?? sourceDuration;
  const at = Number(attr.at ?? 0);
  const speed = clip.tag === 'img' ? 1 : Number(attr.speed ?? 1);
  const volume = has(clip, 'muted') ? 0 : Number(attr.volume ?? 1);
  return { src, at, in: sourceIn, out: sourceOut, duration: (sourceOut - sourceIn) / speed, speed, volume, stream, reverse: has(clip, 'reverse'), muted: volume === 0 };
}

const EASE = { 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] };
const BACKWARDS = { 'ease-in': 'ease-out', 'ease-out': 'ease-in', 'ease-in-out': 'ease-in-out' };

export function openFilmGainPoints(keys, span) {
  if (!span.reverse) return keys.map(([at, value, ease]) => [(at - span.in) / span.speed, value, ease]);
  return keys.map((_, index) => {
    const n = keys.length - index - 1;
    const [at, value] = keys[n];
    return [(span.out - at) / span.speed, value, BACKWARDS[keys[n - 1]?.[2]]];
  });
}

function heldGainExpression(points) {
  const num = n => Number(n.toFixed(10));
  const bezier = ([a, b], param) => {
    const rest = '(1-' + param + ')';
    return '(3*' + a + '*' + param + '*' + rest + '^2+3*' + b + '*' + param + '^2*' + rest + '+' + param + '^3)';
  };
  function easeExpr(ease, progress) {
    if (!Object.hasOwn(EASE, ease)) return progress;
    const [x1, y1, x2, y2] = EASE[ease];
    const param = 'ld(4)';
    const iterate = 'st(4,(ld(5)+ld(6))/2);if(lt(' + bezier([x1, x2], param) + ',ld(8)),st(5,ld(4)),st(6,ld(4)));st(7,ld(7)+1)';
    return '(st(5,0);st(6,1);st(7,0);st(8,' + progress + ');while(lt(ld(7),30),' + iterate + ');' + bezier([y1, y2], '((ld(5)+ld(6))/2)') + ')';
  }
  let expr = String(points.at(-1)[1]);
  for (let i = points.length - 2; i >= 0; i -= 1) {
    const [a, va, ease] = points[i];
    const [b, vb] = points[i + 1];
    const progress = 'clip((t-(' + num(a) + '))/' + num(b - a) + ',0,1)';
    const start = num(Math.cbrt(va));
    const delta = num(Math.cbrt(vb) - start);
    const interp = '(' + start + '+(' + delta + ')*' + easeExpr(ease, progress) + ')^3';
    expr = 'if(lt(t,' + num(b) + '),' + interp + ',' + expr + ')';
  }
  return expr;
}

export function buildNativeGainFilter({ duration, fade, volume }) {
  const factors = [];
  if (fade && duration > 0) {
    const totalFade = fade[0] + fade[1];
    const scale = totalFade > duration ? duration / totalFade : 1;
    if (fade[0] > 0) factors.push('clip(t/' + (fade[0] * scale) + ',0,1)');
    if (fade[1] > 0) factors.push('clip((' + duration + '-t)/' + (fade[1] * scale) + ',0,1)');
  }
  if (volume?.length) factors.push(heldGainExpression(volume));
  if (!factors.length) return null;
  return "asetnsamples=n=64:p=0,volume='if(isnan(t),1," + factors.map(expr => '(' + expr + ')').join('*') + ")':eval=frame";
}

function impactGroupId(clip) {
  return clip.attrs['data-impact-group'] ?? clip.attrs['data-shot-id'];
}

function impactClipChanged(clip, trackId, expected, projDir, hashFile) {
  const attrs = ['src', 'at', 'speed', 'style', 'class', 'size', 'reverse', 'overrides', 'muted', 'volume'];
  if (trackId !== expected.trackId || clip.tag !== expected.tag || attrs.some(attr => clip.attrs[attr] !== expected.attrs[attr])) return true;
  return Boolean(expected.resourceSha256 && hashFile(pathFromRef(projDir, clip.attrs.src)?.rel) !== expected.resourceSha256);
}

export function nativeClipBaseline(html, hashFile) {
  return Object.fromEntries(parseOpenFilmDocument(html).tracks.flatMap(track => track.clips.filter(clip => clip.id).map(clip => {
    const expected = { trackId: track.id, tag: clip.tag, attrs: clip.attrs };
    // Pin compiled media and reconstructed impact resources. Other pages are intentionally editable.
    if (hashFile && (['audio', 'video'].includes(clip.tag)
      || (clip.tag === 'img' && impactGroupId(clip)) || (clip.tag === 'iframe' && clip.id.startsWith('fx_impact_')))) {
      expected.resourceSha256 = hashFile(openFilmClipSpan(clip).src);
    }
    return [clip.id, expected];
  })));
}

export function ownClipSettings(clip, errors) {
  if (!has(clip, 'overrides')) return {};
  try {
    const entries = JSON.parse(clip.attrs.overrides);
    if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'object' || !entry)) throw new Error();
    const owned = entries.filter(entry => entry.at === undefined);
    if (owned.length > 1 || (clip.tag !== 'iframe' && entries.length !== owned.length)) throw new Error();
    const { fade, volume } = owned[0] ?? {};
    if (fade !== undefined && (!Array.isArray(fade) || fade.length !== 2 || !fade.every(n => Number.isFinite(n) && n >= 0))) throw new Error();
    if (volume !== undefined && (!Array.isArray(volume) || !volume.length || volume.length > 256 || volume.some((p, i) => (
      !Array.isArray(p) || p.length < 2 || p.length > 3 || !p.slice(0, 2).every(n => Number.isFinite(n) && n >= 0)
      || (p[2] !== undefined && p[2] !== 'linear' && !Object.hasOwn(EASE, p[2])) || (i > 0 && p[0] <= volume[i - 1][0])
    )))) throw new Error();
    return { fade, volume };
  } catch {
    errors.push((clip.id ?? clip.attrs.src) + ' 的 overrides 格式无效');
    return {};
  }
}

function hasPictureEdit(clip, expected) {
  return ['style', 'class', 'size'].some(attr => has(clip, attr) && clip.attrs[attr] !== expected?.attrs?.[attr]);
}

function mediaProperties(span, abs, fps) {
  const startFrame = Math.round(span.at * fps);
  const durationFrames = Math.max(1, Math.round(span.duration * fps));
  return {
    assetRel: span.src, absVideoPath: abs,
    at: startFrame / fps, endAt: (startFrame + durationFrames) / fps, duration: durationFrames / fps,
    startFrame, endFrame: startFrame + durationFrames, durationFrames,
    clipIn: span.in, clipOut: span.out, speed: span.speed, muted: span.muted, volume: span.volume,
  };
}

function recordTrackSpan(spans, id, { at, duration }) {
  if (Number.isFinite(at) && Number.isFinite(duration) && duration > 0) spans.push({ id, at, end: at + duration });
}

function checkTrackOverlaps(spans, trackId, errors) {
  const roundingTolerance = 0.001 + 1e-9;
  spans.sort((left, right) => left.at - right.at);
  for (const [index, first] of spans.entries()) {
    for (let i = index + 1; i < spans.length; i += 1) {
      const second = spans[i];
      if (second.at >= first.end - roundingTolerance) break;
      errors.push(`轨道 ${trackId} 同轨重叠：${first.id} 结束于 ${first.end.toFixed(6)}s，${second.id} 起于 ${second.at.toFixed(6)}s`);
    }
  }
}

export function applyOpenFilmRuntimeEdits({ projDir, plan, bins, tier = 'preview' }) {
  const html = fs.readFileSync(本地路径(projDir, 'film.html'), 'utf8');
  const doc = parseOpenFilmDocument(html);
  const baseline = plan.nativeClipBaseline ?? {};
  const allDeps = collectOpenFilmDependencies(projDir, html, { conservative: true });
  const dependencyStamps = new Map([...allDeps.files].map(rel => [rel, stamp(本地路径(projDir, rel))]));
  const hashFile = rel => dependencyStamps.get(rel) ?? null;
  const filmSha256 = SHA(html);
  const dependencySha256 = openFilmDependencyHash(allDeps.files, hashFile);
  const nativeState = {
    filmSha256, dependencySha256, hash: SHA(filmSha256 + dependencySha256),
    headHtml: doc.styles.map(doc.raw).join('\n'),
    headDependencies: [...collectOpenFilmDependencies(projDir, doc.styles.map(doc.raw).join('\n'), { conservative: true }).files],
    warnings: [],
  };
  const errors = nativeState.warnings;
  for (const relative of allDeps.missing) errors.push('工程依赖缺失：' + relative);
  indexed(doc.tracks, '轨道');
  indexed(doc.tracks.flatMap(track => track.clips), '片段');

  const map = new Map();
  const manualAudio = [];
  const collectedCutaways = [];
  const collectedPages = [];
  const collectedWindows = [];
  const impactFlashOff = new Set();
  const knownCutaways = new Map((plan.solvedCutaways ?? []).map(cw => [cw.id, cw]));
  const knownAudio = new Map([...(plan.audioEvents ?? []), ...(plan.nativeAudioEvents ?? [])].map(audio => [audio.id, audio]));
  const knownPages = new Map((plan.overlayPages ?? []).map(page => [page.id, page]));
  const knownShots = new Map((plan.solvedShots ?? []).map(shot => [shot.id, shot]));
  const expanded = new Map();
  const expectedParts = new Map();
  for (const [id, expected] of Object.entries(baseline)) {
    const owner = impactGroupId(expected);
    if (!knownShots.get(owner)?.impactFramePlan || id === owner || !['img', 'video'].includes(expected.tag)) continue;
    const parts = expectedParts.get(owner) ?? new Set();
    parts.add(id);
    expectedParts.set(owner, parts);
  }
  const fps = plan.fps;
  let mainTrack = doc.tracks.findIndex(track => /^track_main_picture(?:_(?:[ab]|dissolve))?$/u.test(track.id));
  if (mainTrack < 0) mainTrack = doc.tracks.length;
  const pageTracks = doc.tracks.flatMap((track, i) => track.clips.some(clip =>
    (clip.tag === 'iframe' || (clip.tag === 'img' && !has(clip, 'data-impact-group')))
    && !has(clip, 'disabled') && !has(track, 'hidden')) ? [i] : []);
  const pageTrack = pageTracks.length ? Math.max(...pageTracks) : -1;
  if (doc.body?.children.some(node => node.tag !== 'section')) errors.push('工程含 FFmpeg 未支持的轨道外节点');
  for (const [trackIndex, track] of doc.tracks.entries()) {
    const hidden = has(track, 'hidden');
    const muted = hidden || has(track, 'muted');
    const trackSpans = [];
    for (const clip of track.clips) {
      const disabled = hidden || has(clip, 'disabled');
      const id = clip.id ?? clip.attrs.src;
      const expected = baseline[clip.id];
      map.set(clip.id, { clip, hidden: disabled, muted, track });
      const partOf = impactGroupId(clip);
      if (partOf && (clip.tag === 'img' || clip.tag === 'video') && knownShots.has(partOf) && clip.id !== partOf) {
        const parts = expanded.get(partOf) ?? [];
        parts.push({ clip, trackId: track.id, hidden: disabled });
        expanded.set(partOf, parts);
        if (!disabled) recordTrackSpan(trackSpans, id, openFilmClipSpan(clip));
        continue;
      }
      const impactOwner = clip.id?.startsWith('fx_impact_') ? clip.id.slice('fx_impact_'.length) : null;
      if (impactOwner && knownShots.get(impactOwner)?.impactFramePlan?.flashAssetRel) {
        if (disabled) {
          impactFlashOff.add(impactOwner);
        } else if (clip.tag !== 'iframe' || (expected && impactClipChanged(clip, track.id, expected, projDir, hashFile))) {
          errors.push(clip.id + ' 已手改，FFmpeg 无法同步这条原生冲击叠层');
        }
        if (!disabled) recordTrackSpan(trackSpans, id, openFilmClipSpan(clip));
        continue;
      }
      const oldShot = knownShots.get(clip.id);
      if (disabled) {
        if (oldShot) map.get(clip.id).shot = { ...oldShot, nativeHidden: true, muted: true };
        continue;
      }
      if (clip.tag === 'iframe' || clip.tag === 'img') {
        const cached = knownPages.get(clip.id);
        const span = openFilmClipSpan(clip);
        const resolved = pathFromRef(projDir, span.src);
        if (!resolved || !fs.existsSync(resolved.abs)) { errors.push(id + ' 叠层文件不可读'); continue; }
        if (!Number.isFinite(span.at) || !(span.speed > 0) || (clip.tag === 'img' && !(span.duration > 0))) {
          errors.push(id + ' 叠层时间无效');
          continue;
        }
        if (trackIndex > mainTrack) { errors.push(id + ' 位于主画下方，FFmpeg 暂不支持该叠层层级'); continue; }
        ownClipSettings(clip, errors);
        const content = clip.tag === 'iframe' ? fs.readFileSync(resolved.abs, 'utf8') : '';
        const duration = Number(/window\.film\s*=\s*\{\s*duration\s*:\s*(\d+(?:\.\d+)?)[\s,}]/u.exec(content)?.[1]
          ?? (/window\.film\s*=\s*\{\s*duration\s*:\s*TIMELINE_CFG\.duration\b/u.test(content)
            ? /\bconst\s+TIMELINE_CFG\s*=\s*\{\s*"duration"\s*:\s*(\d+(?:\.\d+)?)[\s,}]/u.exec(content)?.[1]
            : undefined));
        const knownSpan = Number.isFinite(span.duration) ? span : openFilmClipSpan(clip, duration);
        recordTrackSpan(trackSpans, id, knownSpan);
        const dependencies = collectOpenFilmDependencies(projDir, clip.raw, { conservative: true });
        const declaredDependencyHash = openFilmDependencyHash([...dependencies.references].filter(rel => rel !== resolved.rel), hashFile);
        const cachedWins = (plan.overlayRenderSpecs ?? []).filter(win => win.pageId === clip.id);
        const matchesContent = cached?.pageHash === hashFile(resolved.rel);
        const motionSensitive = ['overrides', 'style', 'class', 'size', 'reverse'].some(attr => has(clip, attr))
          || clip.attrs.src !== (expected?.attrs?.src ?? cached?.src) || span.speed !== 1;
        const windowed = cachedWins.some(win => win.windowHash);
        // The generated templates declare the local resources they load. Once edited, use the
        // full native span and conservative dependencies instead of their cue-based windows.
        const useCachedWindows = cached && !motionSensitive && cachedWins.length
          && (!windowed || (matchesContent && declaredDependencyHash === cached.dependencyHash));
        collectedPages.push({
          ...cached, id, src: resolved.rel, at: span.at, stageHtml: clip.raw, clipTag: clip.tag, dependencies: [...dependencies.files],
          pageHash: SHA(clip.raw + openFilmDependencyHash(dependencies.files, hashFile)),
        });
        if (useCachedWindows) {
          collectedWindows.push(...cachedWins.map(win => ({ ...win, start: win.start + span.at - cached.at, end: win.end + span.at - cached.at })));
        } else {
          const inferred = Number.isFinite(knownSpan.duration) ? knownSpan.duration : plan.totalDuration - span.at;
          if (inferred > 0) collectedWindows.push({
            start: span.at, end: Math.min(plan.totalDuration, span.at + inferred), pageId: id,
            ...(cachedWins[0]?.backdropBlurPx !== undefined ? { backdropBlurPx: cachedWins[0].backdropBlurPx } : {}),
          });
        }
        continue;
      }
      const cached = clip.tag === 'audio' ? knownAudio.get(clip.id) : (oldShot ?? knownCutaways.get(clip.id));
      const rawSpan = openFilmClipSpan(clip);
      const resolved = pathFromRef(projDir, rawSpan.src);
      if (!resolved || !fs.existsSync(resolved.abs)) { errors.push(id + ' 媒体文件不可读'); continue; }
      if (expected?.resourceSha256 && resolved.rel === pathFromRef(projDir, expected.attrs.src)?.rel
          && hashFile(resolved.rel) !== expected.resourceSha256) {
        errors.push(id + ' 的编译片源内容已变更，请重新编译或更新原片取用');
        continue;
      }
      const needsProbe = !Number.isFinite(rawSpan.out) || (clip.tag === 'video' && !cached);
      const media = needsProbe ? probeMedia(bins.ffprobe, resolved.abs, bins.env) : null;
      const span = needsProbe ? openFilmClipSpan(clip, media?.duration) : rawSpan;
      if (!Number.isFinite(span.at) || span.at < 0 || !Number.isFinite(span.duration) || span.duration <= 0
        || !Number.isFinite(span.volume) || span.volume < 0 || span.speed < 0.25 || span.speed > 4 || span.stream !== 1) {
        errors.push(id + ' 裁点、速度、音量或原声轨超出 FFmpeg 支持范围');
        continue;
      }
      recordTrackSpan(trackSpans, id, span);
      const own = ownClipSettings(clip, errors);
      const gain = own.volume ? openFilmGainPoints(own.volume, span) : undefined;
      const timingMatches = expected ? ['src', 'at', 'speed'].every(attr => clip.attrs[attr] === expected.attrs[attr])
        : cached && (cached.assetRel ?? cached.srcRel) === span.src
          && Math.abs(Number(cached.at) - span.at) < 0.001 && Math.abs(Number(cached.speed ?? 1) - span.speed) < 0.001
          && Math.abs(Number(cached.clipIn ?? cached.in) - span.in) < 0.001 && Math.abs(Number(cached.clipOut ?? cached.out) - span.out) < 0.001;
      if (clip.tag === 'audio') {
        if (muted || span.muted) continue;
        if (span.reverse) { errors.push(id + ' 的音频 reverse 不是 OpenFilm 0.5.5 支持的状态'); continue; }
        const removedFade = expected?.attrs?.overrides && !own.fade && ownClipSettings({ ...clip, attrs: expected.attrs }, []).fade;
        manualAudio.push({
          ...cached, id, section: cached?.section ?? track.id,
          srcRel: resolved.rel, absPath: resolved.abs, at: timingMatches ? cached?.at ?? span.at : span.at,
          in: timingMatches ? cached?.in ?? span.in : span.in, out: timingMatches ? cached?.out ?? span.out : span.out,
          duration: timingMatches ? cached?.duration ?? span.duration : span.duration,
          speed: span.speed, volume: timingMatches && !has(clip, 'volume') ? cached?.volume ?? span.volume : span.volume,
          nativeFade: own.fade ?? (removedFade ? [0, 0] : cached?.nativeFade),
          nativeVolume: gain,
        });
        continue;
      }
      if (hasPictureEdit(clip, expected)) errors.push(id + ' 含 FFmpeg 尚未验证的画面位置或样式');
      if (span.reverse && (oldShot?.impact || oldShot?.transitionIn || oldShot?.audioLeadSec || oldShot?.audioTailSec || oldShot?.replaceWindows?.length)) {
        errors.push(id + ' 的倒放与现有冲击、叠化或对白剪辑配置冲突');
      }
      const props = mediaProperties(span, resolved.abs, fps);
      if (oldShot) {
        const durationFramesMatch = props.durationFrames === oldShot.durationFrames && props.startFrame === oldShot.startFrame;
        if (!timingMatches && !durationFramesMatch) errors.push(id + ' 的 Studio 重排需重算主轨、字幕与锚点');
        if (timingMatches || durationFramesMatch) {
          const isGeneratedFade = has(clip, 'data-generated-fade') && clip.attrs.overrides === expected?.attrs?.overrides;
          const fadeScale = own.fade?.[0] + own.fade?.[1] > span.duration ? span.duration / (own.fade[0] + own.fade[1]) : 1;
          if (own.fade && !isGeneratedFade && (oldShot.transitionIn || (plan.solvedShots ?? [])[([...knownShots.keys()].indexOf(clip.id)) + 1]?.transitionIn)) {
            errors.push(id + ' 的手工视频淡变与叠化同时生效');
          }
          map.get(clip.id).shot = {
            ...oldShot, ...(!timingMatches ? props : null),
            ...(span.src!==oldShot.assetRel?{sourceReplaced:true,rawVideoAbs:null}:{}),
            muted: muted || span.muted, volume: span.volume, nativeReverse: span.reverse,
            ...(own.fade && !isGeneratedFade ? { nativeFade: own.fade.map(value => value * fadeScale) } : {}), ...(gain ? { nativeVolume: gain } : {}),
          };
        }
        continue;
      }
      if (trackIndex > mainTrack) {
        errors.push(id + ' 位于主画下方，FFmpeg 暂不支持该视频层级');
        if (!knownCutaways.has(clip.id)) continue;
      }
      if (pageTrack >= 0 && trackIndex < pageTrack) errors.push(id + ' 位于页面层上方，FFmpeg 暂不支持该视频层级');
      if (props.endFrame > plan.totalFrames) errors.push(id + ' 超出成片的总帧数');
      if (own.fade?.some(n => n > 0)) errors.push(id + ' 的叠层视频透明淡变尚未验证');
      collectedCutaways.push({
        ...cached, ...(cached && timingMatches ? null : props), id,
        ...(cached && span.src!==cached.assetRel ? {sourceReplaced:true,rawVideoAbs:null} : {}),
        muted: muted || span.muted, nativeReverse: span.reverse,
      });
      if (!muted && !span.muted && (media ?? probeMedia(bins.ffprobe, resolved.abs, bins.env)).hasAudio) {
        manualAudio.push({
          ...span, id: 'embedded_' + id, section: 'video_embedded', srcRel: resolved.rel, absPath: resolved.abs, nativeReverse: span.reverse,
          ...(own.fade ? { nativeFade: own.fade } : {}), ...(gain ? { nativeVolume: gain } : {}),
        });
      }
    }
    checkTrackOverlaps(trackSpans, track.id || trackIndex + 1, errors);
  }
  const solvedShots = (plan.solvedShots ?? []).map(shot => {
    const parts = expanded.get(shot.id) ?? [];
    const expected = expectedParts.get(shot.id);
    const currentIds = new Set(parts.map(({ clip }) => clip.id));
    for (const id of expected ?? []) {
      if (!currentIds.has(id)) errors.push(`${shot.id} 缺少共享冲击切片 ${id}`);
    }
    for (const { clip, trackId } of parts) {
      const original = baseline[clip.id];
      if (expected && !expected.has(clip.id)) errors.push(`${shot.id} 新增了共享冲击计划之外的切片 ${clip.id}`);
      if (original && impactClipChanged(clip, trackId, original, projDir, hashFile)) {
        errors.push(clip.id + ' 的 Studio 修改与共享冲击帧计划不一致');
      }
    }
    if (parts.length) {
      if (parts.every(part => part.hidden)) return { ...shot, nativeHidden: true, muted: true };
      if (parts.some(part => part.hidden)) errors.push(shot.id + ' 的部分共享冲击切片已关闭');
      if (shot.impactFramePlan?.flashAssetRel && (impactFlashOff.has(shot.id) || !map.has('fx_impact_' + shot.id))) {
        return { ...shot, impactFramePlan: { ...shot.impactFramePlan, flashAssetRel: undefined } };
      }
      return shot;
    }
    const current = map.get(shot.id);
    if (current?.shot) return current.shot;
    if (!current) return { ...shot, nativeHidden: true, muted: true };
    return shot;
  });
  if (tier === 'master' && errors.length) throw new Error('OpenFilm 工程含无法可靠出片的编辑：' + errors.join('；'));
  return {
    ...plan, solvedShots, audioEvents: manualAudio, nativeAudioEvents: [],
    solvedCutaways: collectedCutaways.reverse(), overlayPages: collectedPages, overlayRenderSpecs: collectedWindows,
    nativeState,
  };
}

export const WORKBENCH_HANDOFF_REL = '.pipeline-cache/workbench_handoff.json';

// 只在编译器固定的同源主画面转码间折叠地址。换源、手改文件、字幕、音量和叠层仍分别比较。
export function workbenchCut(projDir, { plan, mediaDigest, html } = {}) {
  plan ??= JSON.parse(fs.readFileSync(本地路径(projDir, '.pipeline-cache/compiled_plan.json'), 'utf8'));
  html ??= fs.readFileSync(本地路径(projDir, 'film.html'), 'utf8');
  const doc = parseOpenFilmDocument(html);
  const deps = collectOpenFilmDependencies(projDir, html, { conservative: true });
  if (deps.missing.size) throw Error('工作台依赖缺失 ' + [...deps.missing].join('、'));
  const hashes = new Map([...deps.files].map(rel => [rel, stamp(本地路径(projDir, rel))]));
  const normalized = new Set(), keep = new Set();
  const parts = { 画面: [], 声音: [], 叠层: [doc.styles.map(doc.raw)] };
  const sorted = attrs => Object.fromEntries(Object.entries(attrs).sort(([a], [b]) => a.localeCompare(b)));
  const primary = new Map((plan.solvedShots ?? []).map(s => [s.id, s]));
  doc.tracks.forEach((track, i) => {
    for (const clip of track.clips) {
      const attrs = { ...clip.attrs };
      const rel = openFilmClipSpan(clip).src;
      const base = plan.nativeClipBaseline?.[clip.id];
      const shot = primary.get(clip.id);
      if (clip.tag === 'video' && shot?.rawVideoAbs && base?.resourceSha256 &&
          base.resourceSha256 === hashes.get(rel) && base.attrs.src === attrs.src && shot.assetRel === rel) {
        attrs.src = '@主画面/' + clip.id;
        normalized.add(rel);
      } else keep.add(rel);
      const group = clip.tag === 'audio' ? '声音' : clip.tag === 'video' ? '画面' : '叠层';
      parts[group].push([i, sorted(track.attrs), clip.tag, sorted(attrs)]);
    }
  });
  const digest = x => SHA(JSON.stringify(x));
  const subtitles = [plan.assRel, plan.vttRel].map(rel => rel && stamp(本地路径(projDir, rel)));
  if (subtitles.some(x => !x)) throw Error('工作台字幕文件不齐，请重新送审台');
  return {
    素材: mediaDigest ?? plan.mediaDigest, 画面: digest(parts.画面), 声音: digest(parts.声音),
    叠层: digest(parts.叠层), 字幕: digest(subtitles),
    引用: openFilmDependencyHash([...hashes.keys()].filter(rel => keep.has(rel) || !normalized.has(rel)), rel => hashes.get(rel)),
  };
}

export function writeWorkbenchHandoff(projDir, { timelineSha256, filmSha256, compileTier = 'preview', studioOpened = false } = {}) {
  const handoffPath = path.join(projDir, WORKBENCH_HANDOFF_REL);
  fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
  const payload = {
    schemaVersion: 2,
    submittedCut: workbenchCut(projDir),
    approvedCut: null,
    submittedAt: new Date().toISOString(),
    timelineSha256,
    filmSha256: filmSha256 || null,
    compileTier,
    studioOpened: Boolean(studioOpened),
    approvedTimelineSha256: null,
    approvedAt: null,
  };
  fs.writeFileSync(handoffPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return { handoffPath, payload };
}
