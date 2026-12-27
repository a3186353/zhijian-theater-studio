import fs from 'node:fs';
import { 本地路径, 文件摘要, 读JSON } from '../存储.mjs';
import { collectOpenFilmDependencies, parseOpenFilmDocument, openFilmClipSpan } from './原生工程.mjs';

const font = /\.(?:otf|tt[cf]|woff2?)$/iu;
const graphic = /\.(?:png|jpe?g|webp|gif|svg|avif)$/iu;
const audio = /\.(?:wav|mp3|aac|m4a|flac|ogg|opus)$/iu;
const usable = x => typeof x === 'string' && x.trim() && !/^(?:[-—?？]+|无|待.*|不详|未知|未核.*|TODO|TBD|N\/A)$/iu.test(x.trim());

// 只列实引，不扫描素材库。登记绑定文件内容，跨集、改名和多次引用可共用。
export function materialSources({ ctx, projDir, html, plan, credits = [], checkedFiles }) {
  const seen = new Map(), errors = [];
  const index = new Map();
  const add = list => {
    if (!Array.isArray(list)) throw Error('素材来源须为数组');
    for (const row of list) {
      if (!/^[a-f0-9]{64}$/u.test(row?.sha256)) throw Error('素材来源缺 SHA-256');
      const old = index.get(row.sha256);
      if (old && (old.source !== row.source || old.evidence !== row.evidence)) {
        throw Error('同一素材来源依据冲突 ' + row.sha256);
      }
      index.set(row.sha256, row);
    }
  };
  try {
    if (ctx?.dir) {
      const input = 本地路径(ctx.dir, '配置/素材来源.json');
      if (fs.existsSync(input)) {
        checkedFiles?.set(input, 文件摘要(input).sha256);
        add(读JSON(input));
      }
    }
    add(credits);
  } catch (e) { errors.push(e.message); }
  const record = (rel, kind) => {
    try {
      const file = 本地路径(projDir, rel);
      const { sha256 } = 文件摘要(file);
      checkedFiles?.set(file, sha256);
      if (seen.has(sha256)) return;
      const row = index.get(sha256);
      const confirmed = usable(row?.source) && usable(row?.evidence);
      seen.set(sha256, { kind, file: rel, sha256, source: row?.source || '', evidence: row?.evidence || '',
        status: confirmed ? 'recorded' : 'pending' });
    } catch (e) { errors.push('素材来源无法读取 ' + rel + ' ' + e.message); }
  };
  const files = collectOpenFilmDependencies(projDir, html).files;
  const managedAudio = new Set();
  const activeAudio=new Map((plan?.audioEvents??[]).filter(e=>e.id).map(e=>[e.id,e]));
  for (const track of parseOpenFilmDocument(html).tracks) {
    for (const clip of track.clips.filter(c => c.tag === 'audio')) {
      const span = openFilmClipSpan(clip);
      managedAudio.add(span.src);
      if ('hidden' in track.attrs || 'muted' in track.attrs || 'disabled' in clip.attrs || span.muted) continue;
      // 拖到人声轨不会改变原生工程保留的音频分类，同一文件可分轨复用。
      const effective=activeAudio.get(clip.id);
      if (effective?.volume===0 && !effective.nativeVolume?.length) continue;
      const section=effective?.section || track.id;
      if (/^track_(?:vo|dialogue|voice)(?:_|$)/u.test(section) && !/bgm|music|sfx|ambience/iu.test(track.id)) continue;
      record(effective?.srcRel || span.src, /bgm|music/iu.test(section+' '+track.id) ? '配乐' : '音效或环境声');
    }
  }
  for (const e of plan?.audioEvents ?? []) {
    if (e.srcRel && !managedAudio.has(e.srcRel) && /sfx|ambience|music|bgm/iu.test(e.section) && e.volume !== 0) {
      record(e.srcRel, /music|bgm/iu.test(e.section) ? '配乐' : '音效或环境声');
    }
  }
  for (const rel of files) {
    if (font.test(rel)) record(rel, '字体');
    else if (graphic.test(rel)) record(rel, '图形');
    else if (audio.test(rel) && !managedAudio.has(rel)) record(rel, '声音');
  }
  // ASS 烧录还会读字幕字体，未必出现在 film.html 里。
  if (plan?.subtitleFontRel && !files.has(plan.subtitleFontRel)) record(plan.subtitleFontRel, '字体');
  const items = [...seen.values()];
  const pending = items.filter(x => x.status === 'pending');
  return { items, pending, errors };
}
