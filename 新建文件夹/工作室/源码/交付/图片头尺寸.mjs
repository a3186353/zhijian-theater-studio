/** 按块读取图片结构和显示尺寸，不解码像素。 */

const 错 = m => new Error(m);
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const 显示 = (d, 方向 = 1) => 方向 >= 5 ? { 宽: d.高, 高: d.宽 } : d;

export function 读取PNG尺寸(读, 大小) {
  if (大小 < 33) throw 错('PNG 文件头截断。');
  const header = 读(25, 8);
  if (header.readUInt32BE() !== 13 || header.toString('ascii', 4, 8) !== 'IHDR') throw 错('PNG 缺少完整 IHDR。');
  const 宽 = header.readUInt32BE(8), 高 = header.readUInt32BE(12);
  let p = 33, 有图像数据 = false;
  while (p + 12 <= 大小) {
    const chunk = 读(8, p), length = chunk.readUInt32BE(), type = chunk.toString('ascii', 4, 8);
    p += 12 + length; // 跳过数据和 CRC，避免为整张图分配内存。
    if (p > 大小) throw 错('PNG ' + type + ' 块截断。');
    if (type === 'IDAT' && length > 0) 有图像数据 = true;
    if (type === 'IEND') {
      if (length !== 0 || !有图像数据) throw 错('PNG 缺少图像数据或结束块无效。');
      return { 宽, 高 };
    }
  }
  throw 错('PNG 截断，未读到完整的图像数据和结束块。');
}

function EXIF方向(读, 开始, 长度) {
  const 前缀 = 长度 >= 6 && 读(6, 开始).equals(Buffer.from('Exif\0\0')) ? 6 : 0;
  const 大小 = 长度 - 前缀, 基址 = 开始 + 前缀;
  const 取 = (n, p) => {
    if (!Number.isSafeInteger(p) || p < 0 || p + n > 大小) throw 错('EXIF偏移、计数或目录越界。');
    return 读(n, 基址 + p);
  };
  const h = 取(8, 0), order = h.toString('ascii', 0, 2);
  if (!['II', 'MM'].includes(order)) throw 错('EXIF字节序无效。');
  const u16 = b => order === 'II' ? b.readUInt16LE() : b.readUInt16BE();
  const u32 = b => order === 'II' ? b.readUInt32LE() : b.readUInt32BE();
  if (u16(h.subarray(2, 4)) !== 42) throw 错('EXIF TIFF标记无效。');
  const offset = u32(h.subarray(4));
  if (offset < 8 || offset % 2) throw 错('EXIF主目录偏移无效。');
  const count = u16(取(2, offset));
  if (offset + 2 + count * 12 + 4 > 大小) throw 错('EXIF主目录条目越界。');
  let 方向;
  for (let i = 0; i < count; i++) {
    const e = 取(12, offset + 2 + i * 12);
    if (u16(e) !== 0x112) continue;
    if (方向 !== undefined || u16(e.subarray(2)) !== 3 || u32(e.subarray(4)) !== 1) throw 错('EXIF方向须为唯一SHORT单值。');
    方向 = u16(e.subarray(8));
    if (方向 < 1 || 方向 > 8) throw 错('EXIF方向超出1至8，不能默认横图。');
  }
  // 缩略图/Exif子目录不是主图方向；不跟随无关偏移或读取完整元数据载荷。
  return 方向 ?? 1;
}

export function 读取JPEG尺寸(读, 大小) {
  let p = 2, 尺寸, 方向, 结束 = false;
  while (p < 大小) {
    if (读(1, p++)[0] !== 255) throw 错('JPEG标记不符。');
    let marker; do { marker = 读(1, p++)[0]; } while (marker === 255);
    if (marker === 0xd9) { 结束 = true; break; }
    if (marker === 1 || marker >= 0xd0 && marker <= 0xd7) continue;
    if (marker === 0 || marker === 0xd8) throw 错('JPEG标记次序不符。');
    const n = 读(2, p).readUInt16BE();
    if (n < 2 || p + n > 大小) throw 错('JPEG段越界。');
    if (SOF.has(marker)) {
      if (尺寸 || n < 8) throw 错('JPEG须有唯一完整SOF尺寸段。');
      const v = 读(6, p + 2), precision = v[0];
      if (!v[5] || n !== 8 + 3 * v[5]) throw 错('JPEG SOF组件长度不符。');
      const lossless = [0xc3, 0xc7, 0xcb, 0xcf].includes(marker);
      if (marker === 0xc0 ? precision !== 8 : lossless ? precision < 2 || precision > 16 : ![8, 12].includes(precision)) throw 错('JPEG SOF精度无效。');
      尺寸 = { 宽: v.readUInt16BE(3), 高: v.readUInt16BE(1) };
      if (!尺寸.宽 || !尺寸.高) throw 错('JPEG零尺寸或DNL延后尺寸尚不支持。');
    } else if (marker === 0xe1 && n >= 8 && 读(6, p + 2).equals(Buffer.from('Exif\0\0'))) {
      const value = EXIF方向(读, p + 2, n - 2);
      if (方向 !== undefined && value !== 方向) throw 错('JPEG多个EXIF方向冲突。');
      方向 = value;
    } else if (marker === 0xda) {
      if (!尺寸 || n < 6) throw 错('JPEG扫描头之前缺可靠尺寸。');
      const count = 读(1, p + 2)[0];
      if (!count || n !== 6 + 2 * count || p + n >= 大小) throw 错('JPEG扫描头截断或长度不符。');
      结束 = true; break; // 熵编码与后续扫描不在尺寸头解析的像素解码范围。
    }
    p += n;
  }
  if (!结束 || !尺寸) throw 错('JPEG尺寸头不完整。');
  return 显示(尺寸, 方向);
}

function WebP帧尺寸(读, type, p, n) {
  if (type === 'VP8L') {
    if (n < 5) throw 错('VP8L尺寸头截断。');
    const b = 读(5, p), v = b.readUInt32LE(1);
    if (b[0] !== 0x2f || v >>> 29 !== 0) throw 错('VP8L签名或版本无效。');
    return { 宽: (v & 0x3fff) + 1, 高: ((v >>> 14) & 0x3fff) + 1 };
  }
  if (n < 10) throw 错('VP8尺寸头截断。');
  const b = 读(10, p), tag = b.readUIntLE(0, 3);
  if (tag & 1 || (tag >>> 1 & 7) > 3 || !(tag & 16) || (tag >>> 5) > n - 10
      || !b.subarray(3, 6).equals(Buffer.from([157, 1, 42]))) throw 错('VP8关键帧、版本或分区头无效。');
  const d = { 宽: b.readUInt16LE(6) & 0x3fff, 高: b.readUInt16LE(8) & 0x3fff };
  if (!d.宽 || !d.高) throw 错('VP8尺寸为零。');
  return d;
}

export function 读取WebP尺寸(读, 大小) {
  const h = 读(12, 0), end = 8 + h.readUInt32LE(4);
  if (end !== 大小 || end < 20 || end % 2) throw 错('WebP RIFF长度与实际文件不符。');
  let p = 12, canvas, image, flags = 0, orientation, exif = false, alpha = false, icc = false, xmp = false;
  while (p < end) {
    if (p + 8 > end) throw 错('WebP块头截断。');
    const head = 读(8, p), type = head.toString('ascii', 0, 4), n = head.readUInt32LE(4), data = p + 8, next = data + n + (n % 2);
    if (next > end) throw 错('WebP块越界。');
    if (n % 2 && 读(1, data + n)[0] !== 0) throw 错('WebP奇数块填充必须为零。');
    if (type === 'VP8X') {
      if (canvas || image || alpha || icc || n < 10) throw 错('VP8X头缺失、重复或重建顺序不符。');
      const b = 读(10, data); flags = b[0];
      if (flags & 2) throw 错('动画WebP不能当作静态参考；须明确独立静态帧。');
      canvas = { 宽: 1 + b.readUIntLE(4, 3), 高: 1 + b.readUIntLE(7, 3) };
      if (BigInt(canvas.宽) * BigInt(canvas.高) > 0xffffffffn) throw 错('WebP画布像素数越界。');
      // 规范要求读者忽略保留位及未来扩展字段，不将其升为当前硬门。
    } else if (type === 'ANIM') { /* 规范要求动画标记未置时忽略控制块；置位已在VP8X处拒绝。 */ }
    else if (type === 'ANMF') throw 错('动画WebP帧不作为静态参考，未自动取帧。');
    else if (type === 'VP8 ' || type === 'VP8L') {
      if (image) throw 错('WebP须为唯一静态图像，不能猜选多个图像块。');
      image = WebP帧尺寸(读, type, data, n);
    } else if (type === 'EXIF') {
      if (exif) throw 错('WebP EXIF块重复，不能猜主图方向。');
      exif = true; orientation = EXIF方向(读, data, n);
    } else if (type === 'ALPH') {
      if (!canvas || image || alpha || n < 1) throw 错('WebP Alpha块缺失或顺序不符。');
      alpha = true;
    } else if (type === 'ICCP') {
      if (!canvas || image || alpha) throw 错('WebP ICC块顺序不符。');
      icc = true;
    } else if (type === 'XMP ') { xmp = true; }
    p = next; // 未知块及大载荷只跳过，不分配声明块长的内存。
  }
  if (!image) throw 错('WebP缺少实际静态图像块，VP8X画布不能代替图像。');
  if (canvas && (canvas.宽 !== image.宽 || canvas.高 !== image.高)) throw 错('WebP画布与静态图像尺寸不一致。');
  if (!canvas && (exif || alpha || icc || xmp)) throw 错('WebP扩展块缺少VP8X声明。');
  if (canvas && flags & 8 && !exif) throw 错('WebP声明EXIF但缺少该块，显示方向未核实。');
  // 实际EXIF存在即读取方向；不把ICC/XMP标记不一致或重复建议变成尺寸硬门。
  return 显示(image, orientation);
}
