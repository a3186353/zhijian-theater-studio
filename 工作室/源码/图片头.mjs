import { crc32 } from 'node:zlib';

const PNG_IHDR = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
export function imageHeader(bytes) {
  if (bytes.length >= 33 && bytes.subarray(0, 16).equals(PNG_IHDR) &&
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0) {
    let hasPixels = false;
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const size = bytes.readUInt32BE(offset);
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      const crcAt = offset + 8 + size;
      if (crcAt + 4 > bytes.length) return null;
      // 只核对影响解码的关键块，损坏的附加元数据不影响送模。
      if (['IHDR', 'PLTE', 'IDAT', 'IEND'].includes(type)
        && crc32(bytes.subarray(offset + 4, crcAt)) !== bytes.readUInt32BE(crcAt)) return null;
      offset = crcAt + 4;
      if (type === 'IDAT' && size) hasPixels = true;
      if (type === 'IEND') return hasPixels && !size
        ? { type: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : null;
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let frame = null;
    for (let pos = 2; bytes[pos] === 0xff;) {
      while (bytes[pos] === 0xff) pos++;
      const marker = bytes[pos++];
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (pos + 2 > bytes.length) break;
      const size = bytes.readUInt16BE(pos);
      if (size < 2 || pos + size > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (size < 11 || size !== 8 + 3 * bytes[pos + 7]) return null;
        frame = { type: 'image/jpeg', height: bytes.readUInt16BE(pos + 3), width: bytes.readUInt16BE(pos + 5) };
      }
      if (marker === 0xda && (size < 8 || size !== 6 + 2 * bytes[pos + 2])) return null;
      pos += size;
      if (marker === 0xda) {
        return frame?.width && frame.height && bytes.indexOf(Buffer.from([0xff, 0xd9]), pos) > pos ? frame : null;
      }
    }
  }
  return null;
}
