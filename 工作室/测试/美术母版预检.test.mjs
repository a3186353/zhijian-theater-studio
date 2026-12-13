import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { inspectDraft } from '../入口/专项预检.mjs';

function png(width = 640, height = 360, xLine = width / 2, yLine = height / 2) {
  function chunk(tag, bytes) {
    const out = Buffer.alloc(bytes.length + 12);
    out.writeUInt32BE(bytes.length);
    out.write(tag, 4);
    bytes.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3 + 1, pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const i = y * stride + 1;
    if (y === yLine) pixels.fill(255, i, i + width * 3);
    else if (xLine >= 0) pixels.fill(255, i + xLine * 3, i + xLine * 3 + 3);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const image = { name:'示例.png', base64:png().toString('base64') };
const anchor = { ...image, name:'水墨.png', role:'画风锚点纯图', asset_id:'PJ901-MEDIA-002' };
const person = { ...image, role:'清晰四视图', asset_id:'PJ901-CHAR-001' };
const prompt = '仅继承本剧锚点图的渲染材质与画风笔触，不拷贝锚点角色身份。水墨人物。';
const check = fields => inspectDraft({ 专项:'美术', images:[image], ...fields });
const art = fields => check({ prompt, ownerTag:'PJ901-CHAR-001@1.0.0', images:[anchor], ...fields });

test('美术预检核角色、换装及空景模板原槽，保留已填内容和普通括号', () => {
  const text = fs.readFileSync(new URL('../资料来源/角色与场景生图实战模板.md', import.meta.url), 'utf8');
  const slots = new Set(text.match(/〔[^〔〕\r\n]+〕/gu));
  assert.ok(slots.size > 10);
  for (const slot of slots) assert.ok(check({ prompt:'画面 ' + slot }).错误.some(e => e.includes(slot)));
  assert.deepEqual(check({ prompt:'〔水墨〕【背面结构显式锁定】[冷光]（右手）' }).错误, []);
});

test('人物定妆、群像与材质返修核实附图的同剧编号，立项首图豁免须另核', () => {
  for (const role of ['角色定妆', '材质返修']) {
    assert.deepEqual(art({ role }).错误, []);
    assert.match(art({ role, images:[person] }).错误.join(), /缺本剧画风锚点/u);
    assert.match(art({ role, images:[{ ...anchor, asset_id:'PJ902-MEDIA-002' }] }).错误.join(), /PJ902.*PJ901/u);
    assert.match(art({ role, images:[{ ...anchor, assetId:'PJ902-MEDIA-002' }] }).错误.join(), /冲突/u);
    assert.match(art({ role, images:[{ ...anchor, base64:'YWJj' }] }).错误.join(), /PNG/u);
  }
  assert.match(art({ ownerTag:'PJ901-GRP-001', images:[image] }).错误.join(), /缺本剧/u);
  assert.deepEqual(art({ ownerTag:'PJ901-LOC-001', images:[image] }).错误, []);
  assert.deepEqual(art({ images:[{ ...anchor, assetId:'PJ901-MEDIA-002@1.0.0' }] }).错误, []);
  const first = art({ role:'立项首图', images:[] });
  assert.equal(first.状态, 'prechecked');
  assert.match(first.警告.join(), /豁免/u);
  assert.throws(() => check({ images:[] }), /缺少/u);
});

test('锚点职责只在提示词首句核对，缺少声明或移至第二句提示人工', () => {
  assert.doesNotMatch(art({}).警告.join(), /首句/u);
  for (const text of ['画一个新人物。' + prompt, '仅继承画风。', '不要参考人物。']) {
    const r = art({ prompt:text });
    assert.match(r.警告.join(), /首句/u);
    assert.equal(r.状态, 'prechecked');
  }
});

test('双参考换装核本人四视图与服装正背图的顺序，单图换装不要求服装图', () => {
  const outfit = { ...image, role:'服装正背图', name:'衣服.png' };
  const pair = (...images) => art({ role:'双参考换装', images:[...images, anchor] }).错误;
  assert.deepEqual(pair(person, outfit), []);
  assert.deepEqual(pair({ ...person, asset_id:'PJ901-CHAR-001@2.0.0' }, outfit), []);
  assert.match(pair({ ...person, assetId:'PJ901-CHAR-002' }, outfit).join(), /冲突/u);
  assert.match(pair(outfit, person).join(), /图 1.*图 2/u);
  assert.match(pair(person).join(), /图 2/u);
  assert.match(pair({ ...person, asset_id:'PJ901-CHAR-002' }, outfit).join(), /角色编号/u);
  assert.deepEqual(art({ role:'单图换装', images:[person, anchor] }).错误, []);
});

test('常驻空景实测横向比例与居中十字白线，错位、缺线提示复核，普通图豁免', () => {
  const warn = (bytes, role = '常驻空景') => check({ images:[{ ...image, role, base64:bytes.toString('base64') }] }).警告.join();
  assert.doesNotMatch(warn(png()), /2×2|16:9/u);
  assert.match(warn(png(640, 360, 250)), /2×2/u);
  assert.match(warn(png(640, 360, -1)), /2×2/u);
  assert.match(warn(png(640, 360, 320, -1)), /2×2/u);
  assert.match(warn(png(360, 640)), /16:9/u);
  assert.doesNotMatch(warn(png(360, 640, -1), '剧情首帧'), /2×2|16:9/u);
});

test('水墨清晰四视图核横向尺寸和同剧锚点，普通立绘不套用画板比例', () => {
  const board = { ...person, base64:png(360, 640).toString('base64') };
  const audit = (pic, ref = anchor) => art({ images:[pic, ref] });
  assert.doesNotMatch(audit(person).警告.join(), /16:9/u);
  assert.match(audit(board).警告.join(), /16:9/u);
  assert.match(audit(person, { ...anchor, asset_id:'PJ902-MEDIA-002' }).错误.join(), /PJ902/u);
  assert.doesNotMatch(audit({ ...board, role:'立绘' }).警告.join(), /16:9/u);
});

test('画风基准目录 CLI 实数 0、1、3、4 张并核格式与短边，忽略说明文档', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'art-dir-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const dir = path.join(root, '画风基准');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '说明.md'), '示例');
  const run = (folder = dir) => {
    const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../入口/专项预检.mjs'), '--图片目录', folder],
      { input:JSON.stringify({ 专项:'美术', id:'style' }), encoding:'utf8', windowsHide:true });
    return JSON.parse(result.stdout);
  };
  const write = (index, bytes = png()) => fs.writeFileSync(path.join(dir, index + '.png'), bytes);
  assert.match(run().错误.join(), /实有 0 张/u);
  write(1);
  assert.equal(run().指标.length, 1);
  fs.writeFileSync(path.join(dir, '旧图.webp'), '非送模图');
  assert.match(run().警告.join(), /未核格式/u);
  write(2, Buffer.from('bad'));
  assert.match(run().错误.join(), /PNG/u);
  write(2, png(640, 298));
  assert.match(run().错误.join(), /300px/u);
  write(2);
  write(3);
  assert.equal(run().状态, 'prechecked');
  write(4);
  assert.match(run().错误.join(), /实有 4 张/u);
  const alias = path.join(root, '别名', '画风基准');
  fs.mkdirSync(path.dirname(alias));
  fs.symlinkSync(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inspectDraft({ 专项:'美术' }, alias), /链接/u);
  assert.match(run(alias).错误.join(), /链接/u);
});
