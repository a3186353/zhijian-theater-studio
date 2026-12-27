import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { auditBoundImageRefs, commitSplitImages, imageReadiness, makeVideoSafeFourView, resolveMediaTools } from '../源码/制作送模四视图.mjs';
import { checkHandoffSheets, checkOiioiiManifestAndRemote, checkToonflowCanvases, imageHeader, isClear4ViewPath, runNewApiVideoPreflight, verifyAllSync } from '../源码/同步检查.mjs';

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==', 'base64');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-art-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function board(file, width = 1024, height = 576, color = 'white', offset = 0) {
  const { ffmpeg } = resolveMediaTools();
  const blocks = ['drawbox=x=34:y=43:w=236:h=475:color=0x344055:t=fill'];
  for (const x of [450, 665, 860]) {
    blocks.push(`drawbox=x=${x}:y=35:w=65:h=${490 - (x === 860 ? offset : 0)}:color=0x243040:t=fill`);
    if (x !== 860) blocks.push(`drawbox=x=${x + 12}:y=50:w=42:h=36:color=0xe0b899:t=fill`);
  }
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=1024x576`,
    '-vf', [...blocks, `scale=${width}:${height}`].join(','), '-frames:v', '1', file], { windowsHide: true });
}

test('送模图片：曾入库的拆图同内容重跑复用，后序旧图冲突时不留下半批', t => {
  const dir = sandbox(t);
  const old = { targetPath: path.join(dir,'甲_正面全身.png'), content: PNG_1X1 };
  const fresh = { targetPath: path.join(dir,'甲_脸部特写.png'), content: PNG_1X1 };
  fs.writeFileSync(old.targetPath,old.content);
  assert.throws(() => commitSplitImages([fresh, { ...old, content: Buffer.from('改版') }]), /禁止覆盖旧图/u);
  assert.deepEqual(fs.readFileSync(old.targetPath),old.content);
  assert.equal(fs.existsSync(fresh.targetPath),false);
  const sheet = { targetPath: path.join(dir,'主图.png'), content: PNG_1X1, expectedSha256: null };
  fs.writeFileSync(sheet.targetPath, '并行改版');
  assert.throws(() => commitSplitImages([fresh], sheet));
  assert.equal(fs.existsSync(fresh.targetPath), false);
  assert.equal(fs.readFileSync(sheet.targetPath, 'utf8'), '并行改版');
  commitSplitImages([fresh,old]);
  assert.deepEqual(fs.readFileSync(fresh.targetPath),fresh.content);
});

test('四视图：灰底送模副本使用补边后各自的尺寸、字节和短边提示', t => {
  const root = sandbox(t);
  const inputPath = path.join(root, '甲.png');
  board(inputPath);
  const { split, warnings } = makeVideoSafeFourView({ inputPath, split: true, neutralBg: true });
  assert.equal(split.sizes.front.sendable, false);
  assert.equal(split.neutralSizes.front.sendable, true);
  for (const [key, file] of Object.entries(split.neutralFiles)) {
    const data = fs.readFileSync(file);
    const { width, height } = imageHeader(data);
    const status = split.neutralSizes[key];
    assert.deepEqual(status, {
      width, height, ...imageReadiness(width, height, data.length),
      bytes: data.length, sizeMiB: Number((data.length / (1024 * 1024)).toFixed(2)),
    });
    assert.ok(warnings.some(w => w.includes(path.basename(file)) && w.includes('768px')));
  }
  const large = path.join(root, '乙.png');
  board(large, 2304, 1296);
  const result = makeVideoSafeFourView({ inputPath: large, split: true, neutralBg: true });
  assert.equal(result.split.sizes.front.belowPreferred768, true);
  assert.equal(result.split.neutralSizes.front.belowPreferred768, false);
  assert.ok(!result.warnings.some(w => w.includes(path.basename(result.split.neutralFiles.front))));
});

test('四视图：预览、拆图和中性灰输出不得覆盖母版或相互覆盖，检查先于落盘', t => {
  const root = sandbox(t);
  const inputPath = path.join(root, '甲_清晰四视图.png');
  const outputPath = path.join(root, '成品.png');
  board(inputPath);
  const original = fs.readFileSync(inputPath);
  const alias = path.join(root, '甲_背面全身_中性灰送模.png');
  fs.linkSync(inputPath, alias);
  const split = { splitDir: root, splitPrefix: '甲' };
  for (const options of [
    { previewPath: inputPath },
    { previewPath: outputPath },
    { previewPath: alias },
    { ...split, neutralBg: true },
    { ...split, previewPath: path.join(root, '甲_正面全身_面部模糊.png') },
    { ...split, outputPath: path.join(root, '甲_脸部特写.png') },
  ]) {
    assert.throws(() => makeVideoSafeFourView({ inputPath, outputPath, ...options }), /冲突|重合|禁止/);
    assert.deepEqual(fs.readFileSync(inputPath), original);
    assert.deepEqual(fs.readdirSync(root).sort(), [path.basename(inputPath), path.basename(alias)].sort());
  }
});

test('四视图：预览硬链接指向另一张母版时，写入前拒绝并保留两张原图', t => {
  const root = sandbox(t);
  const inputPath = path.join(root, '甲_清晰四视图.png');
  const other = path.join(root, '乙_清晰四视图.png');
  const outputPath = path.join(root, '送模.png');
  const previewPath = path.join(root, '预览.png');
  board(inputPath);
  board(other, 1280, 720);
  fs.linkSync(other, previewPath);
  const original = fs.readFileSync(other);
  assert.throws(() => makeVideoSafeFourView({ inputPath, outputPath, previewPath }), /链接/);
  assert.deepEqual(fs.readFileSync(other), original);
  assert.equal(fs.existsSync(outputPath), false);
});

test('四视图：新建多层目录前识别目录别名导致的输出重合', t => {
  const root = sandbox(t);
  const inputPath = path.join(root, '甲.png');
  board(inputPath);
  fs.mkdirSync(path.join(root, '实际'));
  fs.symlinkSync(path.join(root, '实际'), path.join(root, '别名'), process.platform === 'win32' ? 'junction' : 'dir');
  const target = dir => path.join(root, dir, '新建', '子目录', '送模.png');
  assert.throws(() => makeVideoSafeFourView({
    inputPath, outputPath:target('实际'), previewPath:target('别名'),
  }), /重合/);
  assert.deepEqual(fs.readdirSync(path.join(root, '实际')), []);
});

test('四视图：CLI 默认不拆，显式 --split 默认拆出打码正侧单图，--keep-clear-split 拆出清晰图且不改母版', t => {
  const root = sandbox(t);
  const input = path.join(root, '甲_清晰四视图.png');
  board(input);
  const before = fs.readFileSync(input);
  const cli = path.resolve(import.meta.dirname, '../源码/制作送模四视图.mjs');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, '--input', input, '--json', ...args],
    { encoding:'utf8', windowsHide:true }));
  const basic = run();
  assert.equal(basic.split, null);
  assert.deepEqual(fs.readdirSync(root).sort(), [path.basename(input), path.basename(basic.output)].sort());
  const { split } = run('--split');
  assert.deepEqual(Object.keys(split.files), ['face', 'front', 'side', 'back']);
  assert.deepEqual(fs.readdirSync(split.dir).sort(), ['甲_脸部特写.png', '甲_正面全身_面部模糊.png', '甲_侧面全身_面部模糊.png', '甲_背面全身.png'].sort());
  const clearDir = path.join(root, 'clear_split');
  const clearRes = run('--split', '--keep-clear-split', '--split-dir', clearDir);
  assert.deepEqual(fs.readdirSync(clearRes.split.dir).sort(), ['甲_脸部特写.png', '甲_正面全身.png', '甲_侧面全身.png', '甲_背面全身.png'].sort());
  assert.deepEqual(fs.readFileSync(input), before);
});

test('四视图：16:9、白底、三栏脚线与单图短边分别报告，非标准原板仍可拆出', t => {
  const root = sandbox(t);
  const inputPath = path.join(root, '灰底.png');
  board(inputPath, 1024, 640, '0xcccccc', 80);
  const result = makeVideoSafeFourView({ inputPath, split: true });
  assert.equal(result.ok, true);
  assert.match(result.warnings.join(' '), /16:9/);
  assert.match(result.warnings.join(' '), /白底/);
  assert.match(result.warnings.join(' '), /基线/);
  assert.match(result.warnings.join(' '), /300px/);
  assert.match(result.warnings.join(' '), /768px/);
  assert.equal(result.split.sizes.front.sendable, false);
  assert.equal(result.split.sizes.face.sendable, true);
  assert.ok(result.split.sizes.face.belowPreferred768);
  const normal = path.join(root, '白底.png');
  board(normal, 1280, 720);
  const clean = makeVideoSafeFourView({ inputPath: normal });
  assert.doesNotMatch(clean.warnings.join(' '), /16:9|白底|基线/);
});

function handoff(root, ref) {
  const dir = path.join(root, '制作资料', '剧本');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '手点交接单.md'), `[送模参考](<../../${ref}>)`);
  const errors = [], warnings = [], passes = [];
  checkHandoffSheets({ dir: root }, errors, warnings, passes);
  return { errors, warnings, passes };
}

test('交接单：1×1 PNG 不能作为正式送模参考通过', t => {
  const dir = sandbox(t);
  fs.writeFileSync(path.join(dir, '场景.png'), PNG_1X1);
  const result = handoff(dir, '场景.png');
  assert.match(result.errors.join(' '), /1×1.*300px/);
  assert.equal(result.passes.length, 0);
});

test('交接单：读取文件头，拒绝伪后缀、非支持格式、截断头与达到体积上限的图片', t => {
  const dir = sandbox(t);
  const goodPng = path.join(dir, '实图.png');
  const goodJpg = path.join(dir, '实图.JPEG');
  board(goodPng);
  board(goodJpg);
  assert.deepEqual(handoff(dir, '实图.png').errors, []);
  assert.deepEqual(handoff(dir, '实图.JPEG').errors, []);
  for (const [name, bytes] of [
    ['换皮.png', Buffer.from('RIFFxxxxWEBPVP8X')],
    ['后缀错误.jpg', fs.readFileSync(goodPng)],
    ['截断.png', fs.readFileSync(goodPng).subarray(0, 12)],
    ['假.jpg', Buffer.from([255, 216, 255])],
    ['动图.gif', Buffer.from('GIF89a')],
    ['假.png', fs.readFileSync(goodJpg)],
  ]) {
    fs.writeFileSync(path.join(dir, name), bytes);
    const r = handoff(dir, name);
    assert.match(r.errors.join(' '), /PNG|JPEG|JPG|格式/);
    assert.equal(r.passes.length, 0);
  }
  fs.truncateSync(goodPng, 10 * 1024 * 1024);
  assert.match(handoff(dir, '实图.png').errors.join(' '), /10 MiB/);
});

function toonflow(dir, mimeType = 'image/png') {
  const canvas = '42 制作｜第2集.json';
  const data = {
    label: 'EP2-SEG04｜站台', duration: 20, ratio: '16:9', resolution: '720p', generateAudio: false,
    model: '["newApiVideo","seedance2.5-301010-face"]', mode: '["imageReference:30"]',
    prompt: '20 秒，16:9，720p。参考 {{ref 1}} 的站台。', referenceOrder: { in: [encodeURIComponent(JSON.stringify(['p', 'image']))] },
    handles: [{ id: 'in', type: 'target', dataType: 'IMAGE, VIDEO, AUDIO, STRING' }], outputs: {},
  };
  const cv = {
    toonflowCanvas: true,
    nodes: [
      { id: 'p', type: 'remote-imageNode', data: { outputs: { image: { dataType: 'IMAGE', value: { url: '景.png', mimeType } } } } },
      { id: 'v', type: 'remote-videoGenerationNode', data },
    ],
    edges: [{ id: 'e1', source: 'p', target: 'v', sourceHandle: 'image', targetHandle: 'in' }],
  };
  fs.writeFileSync(path.join(dir, canvas), JSON.stringify(cv));
  return { cv, canvas };
}

test('Toonflow 活动节点与离线预检均拦截伪 PNG，但历史已生成节点不追溯新规则', async t => {
  const dir = sandbox(t);
  const { cv, canvas } = toonflow(dir);
  const file = path.join(dir, '景.png');
  const check = () => checkToonflowCanvases({ toonsDir: dir });
  const probe = () => runNewApiVideoPreflight({ workspaceDir: dir, canvases: [canvas], runNegativeCheck: false });
  board(file);
  assert.deepEqual(check().errors, []);
  await probe();
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, PNG_1X1);
  assert.match(check().errors.join(' '), /1×1.*300px/);
  await assert.rejects(probe, /1×1.*300px/);
  fs.writeFileSync(file, original);
  toonflow(dir, 'image/jpeg');
  await assert.rejects(probe, /MIME/);
  toonflow(dir);
  fs.writeFileSync(file, 'RIFFxxxxWEBPVP8X');
  assert.match(check().errors.join(' '), /PNG|格式/);
  await assert.rejects(probe, /PNG|格式/);
  cv.nodes[1].data.outputs.video = { value: { url: '已生成.mp4' } };
  fs.writeFileSync(path.join(dir, '已生成.mp4'), 'fixture');
  fs.writeFileSync(path.join(dir, canvas), JSON.stringify(cv));
  assert.deepEqual(check().errors, []);
});

test('Toonflow 待送图在画布与离线预检均限定工作区，保留本地绝对路径和历史节点兼容', async t => {
  const root = sandbox(t);
  const dir = path.join(root, '甲');
  const other = path.join(root, '乙');
  fs.mkdirSync(dir);
  fs.mkdirSync(other);
  for (const folder of [dir, other]) fs.copyFileSync(sampleImage, path.join(folder, '景.png'));
  fs.symlinkSync(other, path.join(dir, '外链'), process.platform === 'win32' ? 'junction' : 'dir');
  const { cv, canvas } = toonflow(dir);
  const write = rel => {
    cv.nodes[0].data.outputs.image.value.url = rel;
    fs.writeFileSync(path.join(dir, canvas), JSON.stringify(cv));
  };
  const check = () => checkToonflowCanvases({ toonsDir:dir });
  const probe = () => runNewApiVideoPreflight({ workspaceDir:dir, canvases:[canvas], runNegativeCheck:false });
  for (const rel of ['景.png', path.join(dir, '景.png')]) {
    write(rel);
    assert.deepEqual(check().errors, []);
    await probe();
  }
  for (const rel of ['../乙/景.png', path.join(other, '景.png'), '外链/景.png']) {
    write(rel);
    assert.match(check().errors.join(' '), /路径|链接/);
    await assert.rejects(probe, /路径|链接/);
  }
  cv.nodes[1].data.outputs.video = { value:{ url:'已生成.mp4' } };
  fs.writeFileSync(path.join(dir, '已生成.mp4'), 'fixture');
  write('../乙/景.png');
  assert.deepEqual(check().errors, []);
  await probe();
});

test('Toonflow 待送图 New API Seedance 按节点累计图片原字节，50 MiB 放行、多 1 字节阻断', async t => {
  const dir = sandbox(t);
  const { cv, canvas } = toonflow(dir);
  const [src, vg] = cv.nodes;
  const [edge] = cv.edges;
  const png = fs.readFileSync(sampleImage);
  const MiB = 1024 * 1024;
  const writePng = (name, bytes) => {
    const chunk = Buffer.alloc(bytes - png.length);
    chunk.writeUInt32BE(chunk.length - 12);
    chunk.write('paDd', 4);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    fs.writeFileSync(path.join(dir, name), Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]));
  };
  writePng('景.png', 9 * MiB);
  writePng('尾图.png', 5 * MiB);
  for (let i = 2; i <= 6; i++) {
    const ref = structuredClone(src);
    ref.id = 'p' + i;
    if (i === 6) ref.data.outputs.image.value.url = '尾图.png';
    cv.nodes.push(ref);
    cv.edges.push({ ...edge, id:'e' + i, source:ref.id });
    vg.data.referenceOrder.in.push(encodeURIComponent(JSON.stringify([ref.id, 'image'])));
    vg.data.prompt += ' 参考 {{ref ' + i + '}}。';
  }
  fs.writeFileSync(path.join(dir, canvas), JSON.stringify(cv));
  const check = () => checkToonflowCanvases({ toonsDir:dir });
  const probe = () => runNewApiVideoPreflight({ workspaceDir:dir, canvases:[canvas], runNegativeCheck:false });
  assert.deepEqual(check().errors, []);
  await probe();
  writePng('尾图.png', 5 * MiB + 1);
  assert.match(check().errors.join(' '), /50 MiB.*52428801/);
  await assert.rejects(probe, /50 MiB.*52428801/);
  vg.data.model = ['other', 'seedance2.5-301010-face'];
  fs.writeFileSync(path.join(dir, canvas), JSON.stringify(cv));
  assert.deepEqual(check().errors, []);
  await probe();
});

test('送模图片：PNG 尺寸或任一像素块损坏不能放行，正常多块和 1×1 图片仍可读出尺寸', () => {
  const sample = fs.readFileSync(new URL('../示例/留一点海/参考/PJ901-PROP-001/1.0.0/蓝鲸船票.png', import.meta.url));
  assert.deepEqual(imageHeader(sample), { type: 'image/png', width: 1000, height: 460 });
  assert.equal(imageHeader(PNG_1X1).width, 1);
  const forged = Buffer.from(PNG_1X1);
  forged.writeUInt32BE(300, 16);
  forged.writeUInt32BE(300, 20);
  assert.equal(imageHeader(forged), null);
  const damaged = Buffer.from(sample);
  damaged[damaged.lastIndexOf('IDAT') + 4] ^= 1;
  assert.equal(imageHeader(damaged), null);
});

test('送模图片：JPEG 缺失帧或扫描分量表时不能仅凭 300×300 尺寸放行', () => {
  for (const hex of [
    'ffd8ffc0000808012c012c00ffda0008010100003f0000ffd9',
    'ffd8ffc0000b08012c012c01011100ffda000200ffd9',
  ]) assert.equal(imageHeader(Buffer.from(hex, 'hex')), null);
});

function checkImageRef(entry, toonsDir, uploadCache, { references, ...options } = {}) {
  return checkOiioiiManifestAndRemote({
    toonsDir, draftsResult: { mapping: [entry] }, uploadCache, offline: true, ...options,
    composition: { nodes: [{ client_id: 'n1', prompt: '12 秒，参考 @图片1 的站台。', generation_config: {
      mcp_method_name: 'generate_video_seedance25', model_version: 'seedance2.5', ratio: '16:9', duration: 12, resolution: '720p',
    }, references: references ?? [{ kind: 'media', media_type: 'image', uri:entry.refUris[0] }] }] },
  });
}

const sampleImage = new URL('../示例/留一点海/参考/PJ901-PROP-001/1.0.0/蓝鲸船票.png', import.meta.url);

test('美术实绑：明确画风锚图的资产编号与采用镜头归属应同剧', () => {
  const ref = { mediaType: 'image', role: '画风锚点纯图', assetId: 'PJ902-MEDIA-001' };
  const check = (r, ownerTag = 'PJ901-SHOT-002@1.0.0') =>
    auditBoundImageRefs([{ seg: '02', ownerTag, refs: [r] }]).warnings;
  assert.match(check(ref).join(' '), /02.*画风.*PJ902.*PJ901/);
  assert.match(check({ ...ref, role: '画风锚点' }).join(' '), /画风/);
  assert.match(check(ref, 'IP004-EP-004@2.0.0').join(' '), /PJ902.*IP004/);
  assert.match(check({ ...ref, assetId: 'PJ902-X_2-MEDIA-001' }, 'PJ902-X_1-SHOT-001@1.0.0').join(' '), /PJ902-X_2.*PJ902-X_1/);
  assert.deepEqual(check({ ...ref, assetId: 'IP004-X_1-MEDIA-001' }, 'IP004-X_1-EP-001@1.0.0'), []);
  assert.deepEqual(check({ ...ref, assetId: 'PJ902-OTHER-001' }), []);
  assert.deepEqual(check({ ...ref, assetId: 'PJ902-MEDIA-001.png' }), []);
  assert.deepEqual(check({ ...ref, assetId: 'PJ901-MEDIA-003' }), []);
  assert.deepEqual(check({ ...ref, role: '构图参考' }), []);
  assert.deepEqual(check({ ...ref, mediaType: 'text' }), []);
  assert.deepEqual(check({ ...ref, mediaType: 'audio' }), []);
  assert.deepEqual(auditBoundImageRefs([{ seg: '02', ownerTag: 'PJ901-SHOT-002@1.0.0', refs: [ref] }]).errors, []);
  assert.deepEqual(check({ ...ref, assetId: null, rel: 'PJ902-示例.png' }), []);
  assert.deepEqual(check(ref, ''), []);
  assert.deepEqual(auditBoundImageRefs([{ seg: '01' }]).errors, []);
});

test('美术实绑：船票同版同图跨镜声明的 SHA 必须一致，版本或文件不同时独立', () => {
  const sha256 = createHash('sha256').update(fs.readFileSync(sampleImage)).digest('hex');
  const ref = { mediaType: 'image', asset_id: 'PJ901-PROP-001', version: '1.0.0', rel: '参考/蓝鲸船票.png', sha256 };
  const second = { mediaType: 'image', assetId: ref.asset_id, version: ref.version, file: '.\\参考\\蓝鲸船票.png', sha256: 'a'.repeat(64) };
  const check = changes => auditBoundImageRefs([
    { seg: '02', refs: [ref] }, { seg: '03', refs: [{ ...second, ...changes }] },
  ]).errors;
  assert.match(check({}).join(' '), /02.*03.*PJ901-PROP-001.*SHA/);
  for (const changes of [{ sha256: sha256.toUpperCase() }, { sha256: null }, { version: '1.0.1' },
    { version: null }, { file: '背面/蓝鲸船票.png' }, { file: null }, { assetId: 'PJ901-PROP-002' }]) {
    assert.deepEqual(check(changes), []);
  }
});
const sceneRef = { seg:'EP2-SEG05', client_id:'n1', duration:12, status:'empty',
  refUris:['hogi://image/scene.png'], refLocalPaths:['景.png'] };

test('OiiOii 待送图地址为空、损坏或类型冲突时拒绝，脏数据不抛异常', () => {
  for (const uri of [null, '', '  ', 'hogi://image/', 'hogi://image/  ', 'hogi://image/?x',
    'hogi://image/#', '景.png', 'hogi://video/x', 'hogi://audio/x', 10, {}, [sceneRef.refUris[0]]]) {
    const entry = { ...sceneRef, refUris:[uri] };
    const report = checkImageRef(entry);
    assert.equal(report.ok, false, JSON.stringify(uri));
    assert.match(report.errors.join(' '), /URI|media_type/);
    assert.deepEqual(checkImageRef({ ...entry, status:'generated' }).errors, []);
  }
});

test('OiiOii 待送图旧清单无类型、工作区资产及离线占位仍可核对', () => {
  const verify = (uri, references) => checkImageRef({ ...sceneRef, refUris:[uri], refLocalPaths:undefined }, null, {}, { references });
  for (const uri of ['hogi://image/face', 'hogi://image/folder/脸.png', 'hogi://image/pending_123.png', 'hogi://image/dryrun_face.png']) {
    assert.deepEqual(verify(uri, [{ uri }]).errors, []);
    assert.deepEqual(verify(uri, [{ kind:'media', media_type:'image', uri }]).errors, []);
  }
  assert.deepEqual(verify(null, [{ kind:'workspace_asset', asset_type:'image', asset_id:'a1' }]).errors, []);
  for (const refs of [[null], [{}], {}, [{kind:'workspace_asset'}]]) assert.equal(verify(null,refs).ok, false);
  for (const name of ['pending_123', 'dryrun_123']) {
    const entry = { ...sceneRef, refUris:['hogi://image/' + name] };
    assert.match(checkImageRef(entry, null, {}, { offline:false }).errors.join(' '), /占位/);
  }
});

test('OiiOii 待送图正式同步时，按 ID 绑定的工作区资产不要求上传缓存和本地文件', t => {
  const dir = sandbox(t);
  const entry = path.join(dir, 'OiiOii短段手点入口');
  fs.mkdirSync(entry);
  const write = (file, value) => fs.writeFileSync(path.join(entry, file), JSON.stringify(value));
  write('oiioii_drafts_result.json', { mapping:[{ ...sceneRef, refUris:[null], refLocalPaths:undefined }] });
  const verify = asset_id => {
    write('oiioii_composition.json', { nodes:[{ client_id:'n1', prompt:'12 秒，参考 @图片1 的站台。', generation_config:{
      mcp_method_name:'generate_video_seedance25', model_version:'seedance2.5', ratio:'16:9', duration:12, resolution:'720p',
    }, references:[{kind:'workspace_asset', asset_type:'image', asset_id}] }] });
    return verifyAllSync({ toonsDir:dir, offline:true });
  };
  assert.deepEqual(verify('a1').错误, []);
  assert.match(verify('').错误.join(' '), /URI/);
});

test('OiiOii 待送图混合工作区资产时，反查或明列的本地图仍逐槽核对', t => {
  const dir = sandbox(t);
  const uri = sceneRef.refUris[0];
  const references = [{kind:'workspace_asset', asset_type:'image', asset_id:'a1'}, {kind:'media', media_type:'image', uri}];
  const check = (cache, paths, hashes) => checkImageRef({ ...sceneRef, refUris:[null, uri],
    refLocalPaths:paths, refSha256s:hashes }, dir, cache, { references });
  const cache = { '景.png':uri };
  const file = path.join(dir, '景.png');
  fs.copyFileSync(sampleImage, file);
  assert.deepEqual(check(cache).errors, []);
  assert.deepEqual(check({}, [null, '景.png']).errors, []);
  assert.equal(check({}).ok, false);
  assert.match(check(cache, undefined, [null, '0'.repeat(64)]).errors.join(' '), /SHA-256/);
  fs.writeFileSync(file, PNG_1X1);
  assert.match(check(cache).errors.join(' '), /1×1.*300px/);
  assert.match(check({}, [null, '景.png']).errors.join(' '), /1×1.*300px/);
});

test('OiiOii 待送图逐槽比对已登记的 SHA-256，旧清单不追溯，已生成镜头保留', t => {
  const dir = sandbox(t);
  fs.copyFileSync(sampleImage, path.join(dir, '景.png'));
  const actual = createHash('sha256').update(fs.readFileSync(sampleImage)).digest('hex');
  const check = refSha256s => checkImageRef({ ...sceneRef, refSha256s }, dir);
  assert.deepEqual(check([actual.toUpperCase()]).errors, []);
  for (const value of [['0'.repeat(64)], [[actual]], [], actual]) {
    assert.match(check(value).errors.join(' '), /SHA-256/);
  }
  assert.deepEqual(check(undefined).errors, []);
  assert.deepEqual(check([null]).errors, []);
  assert.match(check([null]).warnings.join(' '), /SHA-256/);
  assert.deepEqual(checkImageRef({ ...sceneRef, status:'generated', refSha256s:['0'.repeat(64)] }, dir).errors, []);
});

test('OiiOii 待送图缺缓存也要核对 HUD 禁用文件名，不影响合法同目录图', () => {
  const options = { bannedHudBasenames:['废图.png'] };
  assert.match(checkImageRef({ ...sceneRef, refLocalPaths:['旧/废图.png'] }, null, {}, options).errors.join(' '), /banned HUD/);
  assert.deepEqual(checkImageRef(sceneRef, null, {}, options).errors, []);
});

test('OiiOii 待送图的相对路径不得穿出工作区或借链接引入外部参考', t => {
  const root = sandbox(t);
  const dir = path.join(root, '工程');
  const external = path.join(root, '外部');
  fs.mkdirSync(dir);
  fs.mkdirSync(external);
  fs.copyFileSync(sampleImage, path.join(external, '景.png'));
  fs.symlinkSync(external, path.join(dir, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const rel of ['../外部/景.png', 'alias/景.png', null]) {
    const report = checkImageRef({ ...sceneRef, refLocalPaths:[rel] }, dir);
    assert.match(report.errors.join(' '), /路径|链接/);
  }
});

test('OiiOii 待送图反查上传旁表的哈希，已登记且被替换的本地图不允许继续送', t => {
  const dir = sandbox(t);
  const entry = path.join(dir, 'OiiOii短段手点入口');
  fs.mkdirSync(entry);
  const image = path.join(dir, '景.png');
  fs.copyFileSync(sampleImage, image);
  const actual = createHash('sha256').update(fs.readFileSync(image)).digest('hex');
  const write = (name, value) => fs.writeFileSync(path.join(entry, name), JSON.stringify(value));
  const uri = sceneRef.refUris[0];
  write('oiioii_drafts_result.json', { mapping:[{ ...sceneRef, refLocalPaths:undefined }] });
  write('oiioii_composition.json', { nodes:[{ client_id:'n1', prompt:'12 秒，参考 @图片1 的站台。', generation_config:{
    mcp_method_name:'generate_video_seedance25', model_version:'seedance2.5', ratio:'16:9', duration:12, resolution:'720p',
  }, references:[{ kind:'media', media_type:'image', uri }] }] });
  write('oiioii_upload_cache.json', { '景.png':uri });
  const file = '.oiioii_upload_sha256.json';
  const check = () => verifyAllSync({ toonsDir:dir, offline:true });
  const legacy = check();
  assert.deepEqual(legacy.错误, []);
  assert.match(legacy.警告.join(' '), /SHA-256/);
  write(file, { '景.png':actual });
  assert.deepEqual(check().错误, []);
  assert.doesNotMatch(check().警告.join(' '), /SHA-256/);
  write(file, { '景.png':'a'.repeat(64) });
  assert.match(check().错误.join(' '), /SHA-256/);
  write(file, { '景.png':[actual] });
  assert.match(check().错误.join(' '), /SHA-256/);
  fs.writeFileSync(path.join(entry, file), '{');
  assert.match(check().错误.join(' '), /upload_sha256/);
  write('oiioii_drafts_result.json', { mapping:[{ ...sceneRef, status:'generated' }] });
  assert.deepEqual(check().错误, []);
});

test('OiiOii 缺上传缓存时仍核对待送清晰母版，已生成镜头和合规副本不误拦', () => {
  const entry = { seg: 'EP2-SEG05', client_id: 'n1', duration: 12, status: 'empty',
    refUris: ['hogi://image/scene.png'], refLocalPaths: ['甲_清晰四视图.png'] };
  assert.match(checkImageRef(entry).errors.join(' '), /clear 4-view|清晰四视图/);
  assert.deepEqual(checkImageRef({ ...entry, status: 'generated' }).errors, []);
  assert.deepEqual(checkImageRef({ ...entry, refLocalPaths: ['甲_送模四视图.png'] }).errors, []);
});

test('四视图：扩边与历史中性灰送模单图均与原拆图同等识别，未拆母版仍拦', () => {
  const patterns = ['甲_冬装'];
  for (const view of ['脸部特写', '正面全身', '侧面全身_面部模糊', '背面全身']) {
    assert.equal(isClear4ViewPath('甲_冬装_' + view + '_扩边送模.png', patterns), false);
    assert.equal(isClear4ViewPath('甲_冬装_' + view + '_中性灰送模.png', patterns), false);
  }
  assert.equal(isClear4ViewPath('甲_冬装_扩边送模.png', patterns), true);
  assert.equal(isClear4ViewPath('甲_冬装_中性灰送模.png', patterns), true);
  assert.equal(isClear4ViewPath('甲_清晰四视图_正面全身_扩边送模.png', patterns), true);
  assert.equal(isClear4ViewPath('甲_清晰四视图_正面全身_中性灰送模.png', patterns), true);
});

test('OiiOii 待送本地图片与反查缓存同样验真，历史完片不追溯', t => {
  const toonsDir = sandbox(t);
  const uri = 'hogi://image/scene.png';
  const file = path.join(toonsDir, '景.png');
  const entry = { seg: 'EP2-SEG05', client_id: 'n1', duration: 12, status: 'empty', refUris: [uri], refLocalPaths: ['景.png'] };
  const check = () => checkImageRef(entry, toonsDir, { '景.png': uri });
  board(file);
  assert.deepEqual(check().errors, []);
  fs.writeFileSync(file, PNG_1X1);
  assert.match(check().errors.join(' '), /1×1.*300px/);
  delete entry.refLocalPaths;
  assert.match(check().errors.join(' '), /1×1.*300px/);
  entry.refLocalPaths = ['景.png'];
  fs.writeFileSync(file, 'RIFFxxxxWEBPVP8X');
  assert.match(check().errors.join(' '), /PNG|格式/);
  delete entry.refLocalPaths;
  assert.match(check().errors.join(' '), /PNG|格式/);
  entry.status = 'generated';
  assert.deepEqual(check().errors, []);
});

test('单图 300px 能送，768px 达优先规格，体积超标独立裁定', () => {
  for (const px of [299, 300, 767, 768]) {
    const x = imageReadiness(980, px, 1234);
    assert.equal(x.sendable, px >= 300);
    assert.equal(x.belowPreferred768, px < 768);
  }
  assert.equal(imageReadiness(768, 768, 10 * 1024 * 1024).sendable, false);
});

test('交接单：真实图像短边在 299/300px 边界校验，不依赖命名', t => {
  const dir = sandbox(t);
  for (const [name, width, height] of [['图.png', 299, 600], ['图.jpg', 640, 299], ['正例.png', 300, 600], ['正例.jpg', 640, 300]]) {
    board(path.join(dir, name), width, height);
    const { errors } = handoff(dir, name);
    if (Math.min(width, height) < 300) assert.match(errors.join(' '), /300px/);
    else assert.deepEqual(errors, []);
  }
});

const a = { assetId:'PJ901-CHAR-001', closeUpFace:true, colorTag:'青灰衣' };
const b = { assetId:'PJ901-CHAR-002', colorTag:'月白短外套' };
const c = { assetId:'PJ901-CHAR-003' };
const pic = (actor, role = '脸部特写', more = {}) => ({ mediaType:'image', asset_id:actor.assetId, role, ...more });
const bind = (onScreenCast, refs) => auditBoundImageRefs([{ seg:'S2', onScreenCast, refs }]);

test('美术实绑：明确近景露脸时脸图必须在同镜且属于对应角色', () => {
  const cast = [a,b];
  assert.deepEqual(bind(cast,[pic(a)]), { errors:[], warnings:[] });
  assert.deepEqual(bind(cast,[{ mediaType:'image', assetId:a.assetId, rel:'小汐_脸部特写_中性灰送模.png' }]).errors, []);
  assert.deepEqual(bind(cast,[pic(a,'脸部特写',{ asset_id:'PJ901-MEDIA-002', characterId:a.assetId })]).errors, []);
  for (const bad of [pic(b), pic(a,'正面全身'), pic(a,undefined,{ isKeyFrame:true }), pic(a,undefined,{ mediaType:'audio' }),
      pic(a,undefined,{ rel:'小汐_侧面全身_面部模糊.png' }), pic(a,undefined,{ characterId:b.assetId })]) {
    const items=[{seg:'S1',refs:[pic(a)]},{seg:'S2',onScreenCast:cast,refs:[bad]}];
    assert.match(auditBoundImageRefs(items).errors.join(' '), /S2.*PJ901-CHAR-001.*脸部特写/u);
  }
  assert.deepEqual(bind([{ ...a, closeUpFace:false }],[]).errors, []);
  assert.deepEqual(bind(undefined,[pic(b)]), { errors:[], warnings:[] });
  for(const refs of [undefined,[{mediaType:'image'}],[{mediaType:'image',role:'脸部特写'}],[{mediaType:'image',assetId:a.assetId}]]) {
    const res=bind(cast,refs);
    assert.deepEqual(res.errors,[]);
    assert.match(res.warnings.join(' '),/待核/u);
  }
});

test('美术实绑：同框两人按各自色标核区分度，群戏不套用双人要求', () => {
  assert.deepEqual(bind([a,b],[pic(a)]).errors,[]);
  for(const colorTag of ['白色','青灰外套靛蓝',' 青 灰 ']) assert.deepEqual(bind([a,{...b,colorTag}],[pic(a)]).errors,[]);
  assert.match(bind([a,{...b,colorTag:a.colorTag}],[pic(a)]).warnings.join(),/主色相同/u);
  for(const colorTag of ['',[]]) {
    assert.match(bind([a,{...b,colorTag}],[pic(a)]).errors.join(' '),/S2.*PJ901-CHAR-002.*主色/u);
  }
  assert.deepEqual(bind([b,c],[]).errors,[]);
  assert.match(bind([b,c],[]).warnings.join(' '),/主色/u);
  assert.deepEqual(bind([c],[]),{errors:[], warnings:[]});
});

test('美术实绑：同框三人逐人查送模四视图，不能拿同角色重复图或清晰原板抵数', () => {
  const cast=[{assetId:a.assetId},b,c];
  const boards=cast.map(person=>pic(person,'送模四视图'));
  assert.deepEqual(bind(cast,boards),{errors:[],warnings:[]});
  for (const third of [boards[1],pic(c),pic(c,'清晰四视图'),pic(c,'送模四视图',{rel:'丙_清晰四视图.png'})]) {
    const res=bind(cast,[boards[0],boards[1],third]);
    assert.match(res.errors.join(' '),/S2.*PJ901-CHAR-003.*送模四视图/u);
  }
  assert.deepEqual(bind(cast,[boards[0],boards[1],{mediaType:'image',assetId:c.assetId,file:'丙_送模四视图.png'}]).errors,[]);
  assert.doesNotMatch(bind(cast.slice(0,2),[]).errors.join(' '),/送模四视图/u);
});

test('美术实绑：视频专项预检拒绝无头服装人台，保留普通服装参考与同名音轨', async () => {
  const {inspectDraft}=await import('../入口/专项预检.mjs');
  const run=ref=>inspectDraft({专项:'导演',items:[{seg:'S2',duration:5,prompt:'参考 @图片1 的服装。',refs:[{mediaType:'image', tag:'@图片1',...ref}]}]});
  for(const ref of [{rel:'衣装/新款_空气人台.png'},{file:'coat_ghost-mannequin.png'},{role:'无头服装人台'}]){
    const bad=run(ref);
    assert.equal(bad.状态,'blocked');
    assert.match(bad.错误.join(' '),/S2.*人台/u);
  }
  assert.equal(run({file:'旧服装定妆.png'}).状态,'prechecked');
  assert.deepEqual(bind(undefined,[{mediaType:'audio',file:'人台音效.wav'}]).errors,[]);
});

test('美术实绑：近景错绑进入导演预检，明确主键一一对应才过检', async () => {
  const { inspectDraft } = await import('../入口/专项预检.mjs');
  const inspect = (onScreenCast, ref) => inspectDraft({ 专项:'导演', items:[{
    seg:'S2', duration:5, prompt:'单人中近景。参考 @图片1 。', onScreenCast, refs:[{tag:'@图片1',...ref}],
  }] });
  for(let i=1;i<=128;i++) {
    const actor={ ...a, assetId:'PJ901-CHAR-'+i };
    const wrong={ assetId:'PJ901-CHAR-'+(i+1) };
    assert.equal(inspect([actor],pic(actor)).状态,'prechecked');
    assert.equal(inspect([actor],pic(wrong)).状态,'blocked');
  }
  for(const onScreenCast of [null,[],[a,a],['甲'],[{...a,closeUpFace:'否'}]]) {
    const report=inspect(onScreenCast,pic(b));
    assert.equal(report.状态,'prechecked');
    if(onScreenCast?.length) assert.match(report.警告.join(' '),/待核/u);
  }
  assert.equal(inspect([a],pic(a,'画风锚点纯图',{file:'小汐_脸部特写.png'})).状态,'blocked');
});

test('美术实绑：同槽编号冲突不能靠字段顺序或额外正确图片绕过', () => {
  for (const [left,right] of [[a,b],[b,a]]) {
    const bad = pic(left, '脸部特写', { assetId:right.assetId, characterId:a.assetId });
    assert.match(bind([a],[bad,pic(a)]).errors.join(' '), /S2.*编号冲突/u);
    assert.match(bind([{ ...left, asset_id:right.assetId }],[pic(a)]).errors.join(' '), /S2.*编号冲突/u);
  }
  assert.deepEqual(bind([a],[pic(a, '脸部特写',{assetId:a.assetId})]).errors,[]);
});

test('美术实绑：同槽声明的标准拆图视角必须一致，目录和文件名各自保留', () => {
  const face='小汐_脸部特写.png', body='小汐_正面全身.png';
  for (const paths of [{rel:face,file:body},{file:face,rel:body},{path:face,rel:body},{file:face,path:body}]) {
    assert.match(bind([a],[pic(a,'脸部特写',paths),pic(a)]).errors.join(' '), /S2.*视角冲突/u);
  }
  assert.deepEqual(bind([a],[pic(a,'脸部特写',{rel:'参考/'+face,file:face})]).errors,[]);
});

test('美术实绑：人物参考等通用用途沿用标准脸图后缀，画风锚图不能代替角色', () => {
  for(const role of ['人物参考','人物参考图','角色参考','角色图','角色定妆']) {
    assert.deepEqual(bind([a],[pic(a,role,{file:'甲_脸部特写.png'})]), { errors:[], warnings:[] });
    assert.match(bind([a],[pic(a,role,{file:'甲_正面全身.png'})]).errors.join(' '),/脸部特写/u);
  }
  assert.match(bind([a],[pic(a,'画风锚点纯图',{file:'甲_脸部特写.png'})]).errors.join(' '),/脸部特写/u);
});

test('美术实绑：人台只核图文件名和明确用途，不因上级目录有字样而错拦', () => {
  for(const key of ['rel','file','path']) {
    for(const dir of ['服装人台/','参考\\无头人台\\']) {
      assert.deepEqual(bind([a],[pic(a,'脸部特写',{[key]:dir+'小汐_脸部特写.png'})]).errors,[]);
      assert.match(bind(undefined,[pic(a,'角色参考',{[key]:dir+'空气人台.png'})]).errors.join(' '),/人台/u);
    }
  }
});
