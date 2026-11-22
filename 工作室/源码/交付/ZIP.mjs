import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

// ZIP32 STORE。条目名由编译器生成，媒体以分块方式原字节写入。
const 上限 = 0xffffffff;
function* 读取条目(条目) {
  if (Buffer.isBuffer(条目.内容)) {
    yield 条目.内容;
    return;
  }
  const fd = fs.openSync(条目.来源绝对路径, 'r');
  const hash = createHash('sha256');
  try {
    if (fs.fstatSync(fd).size !== 条目.字节) throw new Error('参考文件大小已改变。');
    const 缓冲 = Buffer.allocUnsafe(256 * 1024);
    let 数量;
    while ((数量 = fs.readSync(fd, 缓冲)) > 0) {
      const 块 = Buffer.from(缓冲.subarray(0, 数量));
      hash.update(块);
      yield 块;
    }
    if (hash.digest('hex') !== 条目.SHA256) throw new Error('参考文件与采用版本的 SHA256 不符。');
  } finally {
    fs.closeSync(fd);
  }
}

function* 构建(条目表) {
  if (条目表.length >= 0xffff) throw new Error('包内文件数量超过 ZIP32 范围。');
  const 中央目录 = [];
  let 偏移 = 0;
  for (const 条目 of 条目表) {
    const 文件名 = Buffer.from(条目.路径);
    const 开始 = 偏移;
    const 头 = Buffer.alloc(30);
    头.writeUInt32LE(0x04034b50);
    头.writeUInt16LE(20, 4);
    头.writeUInt16LE(0x808, 6); // UTF-8 文件名，CRC 与长度跟在数据之后。
    头.writeUInt16LE(0x21, 12); // 固定 DOS 日期 1980-01-01。
    头.writeUInt16LE(文件名.length, 26);
    yield 头;
    yield 文件名;
    偏移 += 头.length + 文件名.length;
    let crc = 0;
    let 大小 = 0;
    for (const 块 of 读取条目(条目)) {
      crc = crc32(块, crc);
      大小 += 块.length;
      偏移 += 块.length;
      if (偏移 > 上限) throw new Error('交付包超过 ZIP32 大小范围。');
      yield 块;
    }
    const 描述 = Buffer.alloc(16);
    描述.writeUInt32LE(0x08074b50);
    描述.writeUInt32LE(crc, 4);
    描述.writeUInt32LE(大小, 8);
    描述.writeUInt32LE(大小, 12);
    yield 描述;
    偏移 += 描述.length;
    const 条 = Buffer.alloc(46);
    条.writeUInt32LE(0x02014b50);
    条.writeUInt16LE(20, 4);
    条.writeUInt16LE(20, 6);
    条.writeUInt16LE(0x808, 8);
    条.writeUInt16LE(0x21, 14);
    条.writeUInt32LE(crc, 16);
    条.writeUInt32LE(大小, 20);
    条.writeUInt32LE(大小, 24);
    条.writeUInt16LE(文件名.length, 28);
    条.writeUInt32LE(开始, 42);
    中央目录.push(条, 文件名);
  }
  const 开始 = 偏移;
  for (const 块 of 中央目录) {
    偏移 += 块.length;
    yield 块;
  }
  if (偏移 + 22 > 上限) throw new Error('中央目录超过 ZIP32 大小范围。');
  const 尾 = Buffer.alloc(22);
  尾.writeUInt32LE(0x06054b50);
  尾.writeUInt16LE(条目表.length, 8);
  尾.writeUInt16LE(条目表.length, 10);
  尾.writeUInt32LE(偏移 - 开始, 12);
  尾.writeUInt32LE(开始, 16);
  yield 尾;
}

export function 压缩包(条目表) {
  return { [Symbol.iterator]: () => 构建(条目表) };
}
