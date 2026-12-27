import {aspectOf} from '../画幅.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const NORMALIZED_CLIP_CRF = 14;
export const MASTER_CRF = 15;

// 交付双母版共享的输出参数。旧技术回执没有这项时，不能追填为本次参数。
export const MASTER_ENCODE_ARGS = Object.freeze([
  '-c:v', 'libx264', '-profile:v', 'high', '-crf', String(MASTER_CRF), '-preset', 'medium',
  '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
  '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '192k',
]);

class BoxError extends Error {}

// 只读顶层的长度和四字码。最多读 1 MiB 头部，扩展长度和偏移全程保持整数精度。
function faststart(file) {
  if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.mp4') throw new BoxError('正式成片须为 MP4 文件');
  const initial = fs.lstatSync(file, { bigint: true });
  if (!initial.isFile()) throw new BoxError('MP4 须为普通文件');
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(8);
    const { size } = initial;
    const read = at => {
      if (at + 8n > size || fs.readSync(fd, header, 0, 8, at) !== 8) throw new BoxError('MP4 顶层盒头截断');
    };
    let count = 0, moov, mdat;
    for (let at = 0n; at < size;) {
      if (++count > 65536) throw new BoxError('MP4 顶层盒过多，无法确认 faststart');
      read(at);
      const type = header.toString('latin1', 4);
      let length = BigInt(header.readUInt32BE());
      let min = type === 'uuid' ? 24n : 8n;
      if (length === 1n) {
        read(at + 8n);
        length = header.readBigUInt64BE();
        min += 8n;
      } else if (length === 0n) length = size - at;
      if (length < min) throw new BoxError('MP4 顶层盒长度小于头部');
      if (length > size - at) throw new BoxError('MP4 顶层盒越界或截断');
      if (type === 'moov') {
        if (moov !== undefined) throw new BoxError('MP4 顶层 moov 重复');
        moov = at;
      }
      if (type === 'mdat') mdat ??= at;
      at += length;
    }
    for (const current of [fs.fstatSync(fd, { bigint:true }), fs.lstatSync(file, { bigint:true })]) {
      if (['dev','ino','size','mtimeNs','ctimeNs'].some(k => initial[k] !== current[k])) throw new BoxError('MP4 核验期间发生变更');
    }
    if (moov === undefined || mdat === undefined) throw new BoxError('MP4 缺少顶层 moov 或 mdat');
    return moov < mdat;
  } finally {
    fs.closeSync(fd);
  }
}

export function auditReleaseEncoding({ file, probe, formal = false, aspect } = {}) {
  const errors = [], warnings = [], metrics = { faststart:null };
  const result = { errors, warnings, metrics };
  if (typeof formal !== 'boolean') errors.push('formal 须为布尔值');
  if (formal !== true) return result;

  const { hasVideo, width, height, videoCodec, videoProfile, pixFmt } = probe ?? {};
  if (hasVideo !== true) errors.push('未核实正式成片的视频流');
  if (videoCodec !== 'h264' || !['High','high'].includes(videoProfile)) errors.push('视频编码须为 H.264 High');
  if (pixFmt !== 'yuv420p') errors.push('视频像素格式须为 yuv420p');
  const actual = aspectOf(width,height);
  if (!actual || (aspect !== undefined && aspect !== actual)) errors.push('须符合目标画幅，横屏 1920×1080，竖屏 1080×1920');
  try {
    metrics.faststart = faststart(file);
    if (!metrics.faststart) errors.push('MP4 未满足 faststart，顶层 moov 须位于首个 mdat 前');
  } catch (error) {
    errors.push(error instanceof BoxError ? error.message : '无法读取 MP4 顶层结构');
  }
  warnings.push(`CRF ${MASTER_CRF} 待核，成片探测无法证明编码参数，请核对同批导出记录`);
  return result;
}

export function classifyReleaseMaster(stem) {
  const isCleanMaster = /纯净母版|(?:^|[\s._-])(?:clean|no[-_.\s]?sub(?:titles?)?|without[-_.\s]?sub(?:titles?)?)(?:$|[\s._-])|(?:无|去|不含|免|非).{0,3}字幕/iu.test(stem);
  const hasNegatedSub = /(?:无|去|不含|免|非).{0,3}字幕|(?:^|[\s._-])(?:no|without|non)[-_.\s]?sub(?:titles?|bed|s)?(?:$|[\s._-])|(?:^|[\s._-])sub[-_.\s]?zero(?:$|[\s._-])/iu.test(stem);
  const isSubMaster = !hasNegatedSub && (/字幕|(?:^|[\s._-])sub(?:titles?|bed|s)?(?:$|[\s._-])/iu.test(stem));
  return { isCleanMaster, isSubMaster };
}
