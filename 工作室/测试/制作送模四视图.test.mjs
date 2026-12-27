import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  auditBoundImageRefs,
  auditKeyframeImageGenNodes,
  cleanSplitPrefix,
  computeSplitCrops,
  decodeRgb24,
  isUnblurredFrontOrSideBodyName,
  makeVideoSafeFourView,
  makeVideoSafeSingleView,
  resolveMediaTools,
} from '../源码/制作送模四视图.mjs';
import { isClear4ViewPath } from '../源码/同步检查.mjs';

/** Synthesize a clean white-background 4-column character sheet via ffmpeg drawbox. */
function makeSyntheticFourView(outPath, { sideFacing = 'right', width = 1024, height = 576 } = {}) {
  const { ffmpeg } = resolveMediaTools();
  const sx = (v) => Math.round(v * width / 1024);
  const sy = (v) => Math.round(v * height / 576);
  const noseX = sideFacing === 'right' ? sx(716) : sx(648);
  const boxes = [
    `drawbox=x=${sx(50)}:y=${sy(40)}:w=${sx(220)}:h=${sy(500)}:color=0x3a4a5a:t=fill`,
    `drawbox=x=${sx(105)}:y=${sy(110)}:w=${sx(110)}:h=${sy(90)}:color=0xe0b899:t=fill`,
    `drawbox=x=${sx(462)}:y=${sy(34)}:w=${sx(56)}:h=${sy(68)}:color=0x2a2420:t=fill`,
    `drawbox=x=${sx(472)}:y=${sy(56)}:w=${sx(36)}:h=${sy(40)}:color=0xe0b899:t=fill`,
    `drawbox=x=${sx(478)}:y=${sy(68)}:w=${sx(8)}:h=${sy(6)}:color=0x111111:t=fill`,
    `drawbox=x=${sx(494)}:y=${sy(68)}:w=${sx(8)}:h=${sy(6)}:color=0x111111:t=fill`,
    `drawbox=x=${sx(454)}:y=${sy(106)}:w=${sx(72)}:h=${sy(420)}:color=0x445566:t=fill`,
    `drawbox=x=${sx(658)}:y=${sy(34)}:w=${sx(62)}:h=${sy(68)}:color=0x2a2420:t=fill`,
    `drawbox=x=${noseX}:y=${sy(58)}:w=${sx(16)}:h=${sy(34)}:color=0xe0b899:t=fill`,
    `drawbox=x=${sx(666)}:y=${sy(106)}:w=${sx(46)}:h=${sy(420)}:color=0x445566:t=fill`,
    `drawbox=x=${sx(862)}:y=${sy(34)}:w=${sx(56)}:h=${sy(68)}:color=0x2a2420:t=fill`,
    `drawbox=x=${sx(854)}:y=${sy(106)}:w=${sx(72)}:h=${sy(420)}:color=0x445566:t=fill`,
  ].join(',');

  execFileSync(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=white:s=${width}x${height}:r=1`,
    '-vf', boxes,
    '-frames:v', '1',
    outPath,
  ]);
}

test('制作送模四视图：自动检测右向/左向侧面并严守左栏与背面 0 像素改动', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '4v-test-'));
  try {
    const inRight = path.join(tmp, 'char_right_清晰四视图.png');
    const outRight = path.join(tmp, 'char_right_送模四视图.png');
    const previewRight = path.join(tmp, 'preview_right.png');
    makeSyntheticFourView(inRight, { sideFacing: 'right' });

    const resR = makeVideoSafeFourView({ inputPath: inRight, previewPath: previewRight });
    assert.equal(resR.ok, true);
    assert.equal(resR.output, outRight);
    assert.equal(resR.width, 1024);
    assert.equal(resR.height, 576);
    assert.equal(resR.sideDir, 'right');
    assert.equal(resR.diff.leftMaxDiff, 0);
    assert.equal(resR.diff.backMaxDiff, 0);
    assert.ok(resR.diff.frontChanged > 100);
    assert.ok(resR.diff.sideChanged > 100);
    assert.ok(fs.existsSync(previewRight));

    const inLeft = path.join(tmp, 'char_left_清晰四视图.png');
    makeSyntheticFourView(inLeft, { sideFacing: 'left' });
    const resL = makeVideoSafeFourView({ inputPath: inLeft });
    assert.equal(resL.sideDir, 'left');
    assert.equal(resL.diff.leftMaxDiff, 0);
    assert.equal(resL.diff.backMaxDiff, 0);
    assert.ok(resL.sideEllipse.cx < 690);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('制作送模四视图：支持手动坐标覆盖且保持原分辨率', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '4v-override-'));
  try {
    const inImg = path.join(tmp, 'custom_清晰四视图.png');
    const outImg = path.join(tmp, 'custom_out.png');
    makeSyntheticFourView(inImg, { width: 1280, height: 720 });
    const res = makeVideoSafeFourView({
      inputPath: inImg,
      outputPath: outImg,
      sigma: 14,
      front: { cx: 612, cy: 86, rx: 32, ry: 34 },
      side: { cx: 880, cy: 86, rx: 28, ry: 32 },
    });
    assert.equal(res.width, 1280);
    assert.equal(res.height, 720);
    assert.equal(res.sigma, 14);
    assert.equal(res.diff.leftMaxDiff, 0);
    assert.equal(res.diff.backMaxDiff, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('制作送模四视图：--split 默认对正侧全身做面部模糊，传 blurSplitFaces:false 保留全清晰四张单图', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '4v-split-'));
  try {
    const { ffmpeg } = resolveMediaTools();
    const inImg = path.join(tmp, '田啸_征召冬装_对脸返修四视图.png');
    makeSyntheticFourView(inImg, { sideFacing: 'right', width: 1024, height: 576 });

    assert.equal(cleanSplitPrefix(inImg), '田啸_征召冬装_对脸返修');
    assert.equal(cleanSplitPrefix('菲儿_清晰四视图.jpg'), '菲儿');

    // 默认路径 A：正/侧单图默认输出 *_面部模糊.png，脸特与背面从清晰原图无损裁切
    const res = makeVideoSafeFourView({ inputPath: inImg, split: true });
    assert.ok(res.split);
    assert.equal(res.split.prefix, '田啸_征召冬装_对脸返修');

    const { crops, files, sizes } = res.split;
    const sumW = sizes.face.width + sizes.front.width + sizes.side.width + sizes.back.width;
    assert.equal(sumW, 1024);
    assert.equal(path.basename(files.front), '田啸_征召冬装_对脸返修_正面全身_面部模糊.png');
    assert.equal(path.basename(files.side), '田啸_征召冬装_对脸返修_侧面全身_面部模糊.png');
    for (const key of ['face', 'front', 'side', 'back']) {
      assert.ok(fs.existsSync(files[key]), `缺少单图: ${files[key]}`);
      assert.equal(sizes[key].height, 576);
      assert.equal(isClear4ViewPath(files[key], ['田啸_征召冬装_对脸返修四视图', '菲儿_清晰四视图']), false);
    }

    const origRgb = decodeRgb24(inImg, ffmpeg);
    const compareRegion = (filePath, crop) => {
      const subRgb = decodeRgb24(filePath, ffmpeg);
      let maxDiff = 0;
      let changedPx = 0;
      for (let y = 0; y < crop.h; y++) {
        for (let x = 0; x < crop.w; x++) {
          const oi = ((crop.y + y) * 1024 + (crop.x + x)) * 3;
          const si = (y * crop.w + x) * 3;
          const d = Math.max(
            Math.abs(origRgb[oi] - subRgb[si]),
            Math.abs(origRgb[oi + 1] - subRgb[si + 1]),
            Math.abs(origRgb[oi + 2] - subRgb[si + 2]),
          );
          if (d > maxDiff) maxDiff = d;
          if (d > 0) changedPx++;
        }
      }
      return { maxDiff, changedPx };
    };

    assert.equal(compareRegion(files.face, crops.face).maxDiff, 0);
    assert.ok(compareRegion(files.front, crops.front).changedPx > 100);
    assert.ok(compareRegion(files.side, crops.side).changedPx > 100);
    assert.equal(compareRegion(files.back, crops.back).maxDiff, 0);

    // 可选 blurSplitFaces: false（CLI --keep-clear-split）：备查无损全清晰拆图
    const clearSplitDir = path.join(tmp, 'clear_split_out');
    const resClearSplit = makeVideoSafeFourView({
      inputPath: inImg,
      split: true,
      blurSplitFaces: false,
      splitDir: clearSplitDir,
    });
    assert.equal(path.basename(resClearSplit.split.files.front), '田啸_征召冬装_对脸返修_正面全身.png');
    assert.equal(path.basename(resClearSplit.split.files.side), '田啸_征召冬装_对脸返修_侧面全身.png');
    assert.equal(compareRegion(resClearSplit.split.files.front, resClearSplit.split.crops.front).maxDiff, 0);
    assert.equal(compareRegion(resClearSplit.split.files.side, resClearSplit.split.crops.side).maxDiff, 0);

    // 边界：空白 splitPrefix 回退文件名清洗结果，含清晰四视图的自定义前缀自动剥离，且清晰四视图目录下的单图送模目录不误拦
    const clearDir = path.join(tmp, '清晰四视图');
    fs.mkdirSync(clearDir, { recursive: true });
    const inInClearDir = path.join(clearDir, '菲儿_清晰四视图.png');
    fs.copyFileSync(inImg, inInClearDir);

    const resBlank = makeVideoSafeFourView({ inputPath: inInClearDir, split: true, splitPrefix: '   ' });
    assert.equal(resBlank.split.prefix, '菲儿');
    assert.equal(path.dirname(resBlank.split.dir), clearDir);
    assert.equal(isClear4ViewPath(resBlank.split.files.face), false);

    const customOutDir = path.join(tmp, 'custom_split_out');
    const resDirtyPrefix = makeVideoSafeFourView({
      inputPath: inImg,
      split: true,
      splitDir: customOutDir,
      splitPrefix: '菲儿_清晰四视图',
    });
    assert.equal(resDirtyPrefix.split.prefix, '菲儿');
    assert.equal(path.basename(resDirtyPrefix.split.files.face), '菲儿_脸部特写.png');
    assert.equal(isClear4ViewPath(resDirtyPrefix.split.files.face), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CODE-12② 制作送模四视图：像素差分门禁失败时立即清理半成品输出文件', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '4v-clean-fail-'));
  try {
    const inImg = path.join(tmp, 'fail_清晰四视图.png');
    const outImg = path.join(tmp, 'fail_out.png');
    makeSyntheticFourView(inImg, { sideFacing: 'right', width: 1024, height: 576 });

    assert.throws(
      () => makeVideoSafeFourView({
        inputPath: inImg,
        outputPath: outImg,
        front: { cx: 400, cy: 15, rx: 4, ry: 4 },
      }),
      /目标小脸未生效/,
    );
    assert.equal(fs.existsSync(outImg), false, '门禁失败抛错后不得在磁盘保留半成品输出');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('制作送模四视图：已弃用 --neutral-bg 兼容拆分、弃用警告与输入输出同路径防自毁保护', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '4v-neutral-'));
  try {
    const inImg = path.join(tmp, '暗场角色_清晰四视图.png');
    makeSyntheticFourView(inImg, { sideFacing: 'right', width: 1024, height: 576 });

    assert.throws(
      () => makeVideoSafeFourView({ inputPath: inImg, outputPath: inImg }),
      /禁止与输入原图相同/u,
    );

    const splitDir = path.join(tmp, 'neutral_split');
    const res = makeVideoSafeFourView({
      inputPath: inImg,
      split: true,
      splitDir,
      neutralBg: true,
    });
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(res.split.files.face), true);
    assert.equal(fs.existsSync(res.split.neutralFiles.face), true);
    assert.ok(res.warnings.some(w => /--neutral-bg 已弃用/u.test(w)), '应发出 --neutral-bg 弃用警告');
    const { ffmpeg } = resolveMediaTools();
    const rgb = decodeRgb24(res.split.neutralFiles.face, ffmpeg);
    assert.ok(rgb.length > 0);
    // 连通纯白外底区域应被转为 #7F7F7F（8-bit 50% 灰，兼容历史行为）
    const cornerAvg = (rgb[0] + rgb[1] + rgb[2]) / 3;
    assert.ok(cornerAvg < 220, `兼容灰底副本角落像素应明显低于纯白，实际 ${cornerAvg}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('显式中性灰的四张送模副本均为偶数尺寸、四角三通道均为 127，保留画芯与源图', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '4v-corners-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const inputPath = path.join(dir, '暗场角色_清晰四视图.png');
  makeSyntheticFourView(inputPath);
  const source = fs.readFileSync(inputPath);
  const { split } = makeVideoSafeFourView({ inputPath, split:true, neutralBg:true });
  const { ffmpeg } = resolveMediaTools();
  assert.deepEqual(Object.keys(split.neutralFiles).sort(), ['back','face','front','side']);
  for (const [key,file] of Object.entries(split.neutralFiles)) {
    assert.notEqual(file, split.files[key]);
    const {width:w,height:h} = split.neutralSizes[key];
    assert.ok(w > 0 && !(w%2) && h > 0 && !(h%2));
    const rgb = decodeRgb24(file,ffmpeg);
    assert.equal(rgb.length,w*h*3);
    for (const at of [0,w-1,w*(h-1),w*h-1]) {
      assert.deepEqual([...rgb.subarray(3*at,3*at+3)],[127,127,127],key);
    }
    assert.ok(rgb.some(v=>v!==127),key);
  }
  assert.deepEqual(fs.readFileSync(inputPath),source);
});

test('单视角全身打码 makeVideoSafeSingleView (--single)：仅模糊头部五官，躯干下半区严守 0 像素漂移', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1v-single-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ffmpeg } = resolveMediaTools();
  const singleIn = path.join(dir, '胡帆_战略部指挥服_正面全身.png');
  const boxes = [
    'drawbox=x=300:y=40:w=168:h=150:color=0x2a2420:t=fill',
    'drawbox=x=334:y=82:w=100:h=96:color=0xe0b899:t=fill',
    'drawbox=x=352:y=114:w=18:h=12:color=0x111111:t=fill',
    'drawbox=x=398:y=114:w=18:h=12:color=0x111111:t=fill',
    'drawbox=x=250:y=194:w=268:h=790:color=0x334455:t=fill',
  ].join(',');
  execFileSync(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=768x1024:r=1',
    '-vf', boxes, '-frames:v', '1', singleIn,
  ]);
  const res = makeVideoSafeSingleView({ inputPath: singleIn, neutralBg: true });
  assert.equal(res.ok, true);
  assert.equal(path.basename(res.output), '胡帆_战略部指挥服_正面全身_面部模糊.png');
  assert.match(res.warnings.join(),/自动框未核眼口.*--preview.*--face/);
  assert.equal(res.diff.lowerBodyMaxDiff, 0);
  assert.ok(res.diff.faceChanged > 100);
  assert.ok(res.neutralOutput && fs.existsSync(res.neutralOutput));
  assert.ok(res.warnings.some(w => /--neutral-bg 已弃用/u.test(w)), '单视角传 neutralBg 也应发出弃用警告');

  const backIn = path.join(dir, '胡帆_战略部指挥服_背面全身.png');
  fs.copyFileSync(singleIn, backIn);
  assert.throws(() => makeVideoSafeSingleView({ inputPath: backIn }), /背面全身无需面部模糊/u);
});

test('--pad-bg 无损原底色扩边（四视图拆分与单视角）：偶数尺寸、原画芯 0 像素改动', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '4v-padbg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ffmpeg } = resolveMediaTools();

  const fourIn = path.join(dir, '测试角色_清晰四视图.png');
  makeSyntheticFourView(fourIn, { sideFacing: 'right', width: 1024, height: 576 });
  assert.throws(() => makeVideoSafeFourView({ inputPath: fourIn, padBg: true }), /--pad-bg.*--split.*--single/u);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(fourIn)]);
  const fourRes = makeVideoSafeFourView({ inputPath: fourIn, split: true, padBg: true });
  assert.deepEqual(Object.keys(fourRes.split.paddedFiles).sort(), ['back', 'face', 'front', 'side']);
  assert.ok(!fourRes.warnings.some(w => /已弃用/u.test(w)));
  for (const [key, paddedFile] of Object.entries(fourRes.split.paddedFiles)) {
    const srcFile = fourRes.split.files[key];
    const srcSize = fourRes.split.sizes[key];
    const padSize = fourRes.split.paddedSizes[key];
    assert.ok(padSize.width % 2 === 0 && padSize.height % 2 === 0);
    assert.ok(padSize.width >= Math.ceil(srcSize.height * 0.65 / 2) * 2);
    const srcRgb = decodeRgb24(srcFile, ffmpeg);
    const padRgb = decodeRgb24(paddedFile, ffmpeg);
    const ox = Math.floor((padSize.width - srcSize.width) / 2);
    const oy = Math.floor((padSize.height - srcSize.height) / 2);
    // 原画芯逐像素零改动
    let maxDiff = 0;
    for (let y = 0; y < srcSize.height; y++) {
      for (let x = 0; x < srcSize.width; x++) {
        const sp = (y * srcSize.width + x) * 3;
        const dp = ((y + oy) * padSize.width + (x + ox)) * 3;
        const d = Math.max(
          Math.abs(srcRgb[sp] - padRgb[dp]),
          Math.abs(srcRgb[sp + 1] - padRgb[dp + 1]),
          Math.abs(srcRgb[sp + 2] - padRgb[dp + 2]),
        );
        if (d > maxDiff) maxDiff = d;
      }
    }
    assert.equal(maxDiff, 0, `${key} 扩边后原画芯应 0 像素漂移`);
    // 扩边角落应保留原底色（纯白 255）
    assert.deepEqual([...padRgb.subarray(0, 3)], [255, 255, 255], `${key} 扩边角落应保持原底色`);
  }

  // 单视角非纯白浅灰底 + 内部纯白块：无损扩边保留浅灰底且内部纯白零改动
  const singleIn = path.join(dir, '灰底角色_正面全身.png');
  const boxes = [
    'drawbox=x=180:y=40:w=140:h=130:color=0x2a2420:t=fill',
    'drawbox=x=208:y=78:w=84:h=82:color=0xe0b899:t=fill',
    'drawbox=x=150:y=174:w=200:h=780:color=0x334455:t=fill',
    'drawbox=x=210:y=420:w=80:h=80:color=0xffffff:t=fill',
  ].join(',');
  execFileSync(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x888888:s=500x1000:r=1',
    '-vf', boxes, '-frames:v', '1', singleIn,
  ]);
  const singleRes = makeVideoSafeSingleView({ inputPath: singleIn, padBg: true });
  assert.ok(singleRes.paddedOutput && path.basename(singleRes.paddedOutput).endsWith('_扩边送模.png'));
  assert.ok(singleRes.paddedSize.width >= 650 && singleRes.paddedSize.width % 2 === 0);
  const sPadRgb = decodeRgb24(singleRes.paddedOutput, ffmpeg);
  assert.deepEqual([...sPadRgb.subarray(0, 3)], [0x88, 0x88, 0x88], '单视角扩边应沿用实测原底色');
  const ox = Math.floor((singleRes.paddedSize.width - 500) / 2);
  const innerWhiteIdx = (460 * singleRes.paddedSize.width + ox + 250) * 3;
  assert.deepEqual([...sPadRgb.subarray(innerWhiteIdx, innerWhiteIdx + 3)], [255, 255, 255], '内部纯白像素应完好无损');
  const retry = () => makeVideoSafeSingleView({ inputPath: singleIn, padBg: true });
  assert.doesNotThrow(retry);
  const main = singleRes.paddedOutput.replace(/_扩边送模\.png$/u, '.png');
  fs.unlinkSync(main);
  fs.writeFileSync(singleRes.paddedOutput, '手修扩边');
  assert.throws(retry, /禁止覆盖/u);
  assert.equal(fs.readFileSync(singleRes.paddedOutput, 'utf8'), '手修扩边');
  assert.equal(fs.existsSync(main), false, '扩边冲突时不得写入半套新图');
  fs.writeFileSync(main, '手修消权');
  assert.throws(retry, /禁止覆盖/u);
  assert.throws(() => makeVideoSafeSingleView({ inputPath: singleIn }), /禁止覆盖/u);
  assert.equal(fs.readFileSync(main, 'utf8'), '手修消权');
});

test('已弃用 --neutral-bg 安全回归：禁止全局掏洞击穿内部纯白且拒绝非亮白底强抠', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1v-neutral-safe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ffmpeg } = resolveMediaTools();

  // 1) 白底图 + 躯干内部纯白块（模拟脸特眼白/牙齿或全身白衬衫，y >= 0.35 * h）
  const whiteBgIn = path.join(dir, '白衣角色_正面全身.png');
  const whiteBoxes = [
    'drawbox=x=300:y=40:w=168:h=150:color=0x2a2420:t=fill',
    'drawbox=x=334:y=82:w=100:h=96:color=0xe0b899:t=fill',
    'drawbox=x=250:y=194:w=268:h=790:color=0x334455:t=fill',
    'drawbox=x=330:y=420:w=108:h=120:color=0xffffff:t=fill',
  ].join(',');
  execFileSync(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=768x1024:r=1',
    '-vf', whiteBoxes, '-frames:v', '1', whiteBgIn,
  ]);
  const whiteRes = makeVideoSafeSingleView({ inputPath: whiteBgIn, neutralBg: true });
  assert.ok(whiteRes.warnings.some(w => /--neutral-bg 已弃用/u.test(w)));
  const nRgb = decodeRgb24(whiteRes.neutralOutput, ffmpeg);
  assert.deepEqual([...nRgb.subarray(0, 3)], [127, 127, 127], '外围连通白底仍兼容替换');
  const innerIdx = (480 * whiteRes.neutralSize.width + 384) * 3;
  assert.deepEqual([...nRgb.subarray(innerIdx, innerIdx + 3)], [255, 255, 255], '内部非连通纯白严禁被掏灰');

  // 2) 非亮底图（RGB 80,80,80 < 195）必须抛错拦截，防止产出双色套框
  const darkBgIn = path.join(dir, '暗底角色_正面全身.png');
  const darkBoxes = [
    'drawbox=x=300:y=40:w=168:h=150:color=0x2a2420:t=fill',
    'drawbox=x=334:y=82:w=100:h=96:color=0xe0b899:t=fill',
    'drawbox=x=250:y=194:w=268:h=790:color=0x334455:t=fill',
  ].join(',');
  execFileSync(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x505050:s=768x1024:r=1',
    '-vf', darkBoxes, '-frames:v', '1', darkBgIn,
  ]);
  assert.throws(
    () => makeVideoSafeSingleView({ inputPath: darkBgIn, neutralBg: true }),
    /非亮白底|双色套框/u,
  );
});

test('关键帧生图防漏门禁 auditKeyframeImageGenNodes：拦截漏脸特、漏全身、漏道具、四视图直喂与槽位悬空', () => {
  const catalog = {
    characters: ['田啸'],
    props: [
      { key: 'PROP-008A', label: 'PROP-008A（铬锰合金直刀）', patterns: ['PROP-008A', '铬锰合金直刀', '合金直刀'] },
      { key: 'PROP-029', label: 'PROP-029（一体纯石短标枪）', patterns: ['PROP-029', '一体纯石短标枪', '纯石短标枪'] },
      { key: 'PROP-025B', label: 'PROP-025B（宽头废木铲）', patterns: ['PROP-025B', '废木铲'] },
    ],
  };

  // 1) 缺脸特 + 漏挂石标枪 + 全身未打码警告
  const badMd = [
    '## 加餐①｜`KF_E10_16`（木屋安睡首帧）',
    '- `@图片1`：[LOC_A07.png](file:///tmp/LOC_A07.png)',
    '- `@图片2`：[田啸_无针织拉严冬装_正面全身.png](file:///tmp/田啸_无针织拉严冬装_正面全身.png)',
    '```text',
    '16:9，2K。@图片1 木屋内，身穿 @图片2 冬装的田啸面容舒展安睡，墙角斜靠两根一体纯石短标枪；严禁出现废木铲。',
    '```',
  ].join('\n');
  const r1 = auditKeyframeImageGenNodes({ text: badMd, catalog });
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join('\n'), /KF_E10_16.*田啸.*漏绑独立脸部特写/u);
  assert.match(r1.errors.join('\n'), /KF_E10_16.*PROP-029/u);
  assert.doesNotMatch(r1.errors.join('\n'), /PROP-025B/u, '显式否定排除词不得误报漏绑道具');
  assert.match(r1.warnings.join('\n'), /KF全身参考未打码提醒/u);

  // 2) 补齐脸特 + 打码全身 + 石标枪母版后 0 错误 0 警告绿灯
  const goodCanvas = {
    nodes: [
      { id: 'img1', type: 'remote-imageNode', data: { label: 'LOC_A07', outputs: { image: { value: { url: 'LOC_A07.png' } } } } },
      { id: 'img2', type: 'remote-imageNode', data: { label: '田啸正面全身打码', outputs: { image: { value: { url: '田啸_正面全身_面部模糊.png' } } } } },
      { id: 'img3', type: 'remote-imageNode', data: { label: '田啸脸特', outputs: { image: { value: { url: '田啸_脸部特写.png' } } } } },
      { id: 'img4', type: 'remote-imageNode', data: { label: '石标枪', outputs: { image: { value: { url: 'PROP-029_自制一体纯石短标枪.png' } } } } },
      {
        id: 'kf1',
        type: 'remote-imageGenerationNode',
        data: {
          label: '01｜KF_E10_16 木屋安睡首帧',
          prompt: '{{ref 1}} 木屋内，身穿 {{ref 2}} 冬装的 {{ref 3}} 田啸面容舒展安睡，墙角斜靠 {{ref 4}} 一体纯石短标枪。',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'img1', target: 'kf1', targetHandle: 'in' },
      { id: 'e2', source: 'img2', target: 'kf1', targetHandle: 'in' },
      { id: 'e3', source: 'img3', target: 'kf1', targetHandle: 'in' },
      { id: 'e4', source: 'img4', target: 'kf1', targetHandle: 'in' },
    ],
  };
  const r2 = auditKeyframeImageGenNodes({ canvasObj: goodCanvas, catalog, onlyPending: true });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.errors, []);
  assert.deepEqual(r2.warnings, []);

  // 3) 译名间隔号（麦克·薇儿 <-> 麦克薇儿）、角色别名（田父 <-> 田国华）与 *_无脸素面.png 互通零误拦
  const aliasCatalog = {
    characters: [
      { name: '麦克·薇儿' },
      { name: '田国华', aliases: ['田父'] },
    ],
    props: [],
  };
  const r3 = auditKeyframeImageGenNodes({
    catalog: aliasCatalog,
    items: [
      {
        id: 'KF_E15_04',
        prompt: '石林中，@图片1 麦克·薇儿身穿 @图片2 战术夹克眼神冷傲；客厅里 @图片3 田父身穿 @图片4 家居服微笑欢呼。',
        refs: [
          { file: '麦克薇儿_脸部特写.png', tag: '@图片1' },
          { file: '麦克薇儿_正面全身_无脸素面.png', tag: '@图片2' },
          { file: '田国华_家居_脸部特写.png', tag: '@图片3' },
          { file: '田国华_家居_正面全身_面部模糊.png', tag: '@图片4' },
        ],
        tagStyle: 'oiioii',
      },
    ],
  });
  assert.equal(r3.ok, true, JSON.stringify(r3.errors));
  assert.deepEqual(r3.warnings, [], JSON.stringify(r3.warnings));
});

test('关键帧从出图单依据读取项目内导演表，独立拦截提示词和参考图同时漏人', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-director-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '美术'));
  const sourceAbs = path.join(dir, '美术', '出图单.md');
  const board = [
    '| 段号 | 观众看谁 | 机位·声源·参考取舍（核心图件） |',
    '| --- | --- | --- |',
    '| `E09-S02` | 河面 | **必见：小汐；**画外：阿朔；高角度 |',
    '| E09-S03 | 小汐 | 静物 |',
  ].join('\n');
  fs.writeFileSync(path.join(dir, '导演 分镜.md'), board);
  function run(link) {
    fs.writeFileSync(sourceAbs, [
      '# 第 9 集', '- ' + link,
      '## KF_E09_S02 河面', '```text', '只有河面，严禁出现小汐。', '```',
      '## KF_E09_S03 空镜', '```text', '水波。', '```',
    ].join('\n'));
    return auditKeyframeImageGenNodes({ projectDir: dir, sourceAbs, catalog: { characters: ['小汐', '阿朔'] } });
  }
  for (const link of ['依据：[剧本](剧本.md) · [导演分镜表](<../导演 分镜.md>)',
    '依据：[导演表](旧表.md)\n- 导演分镜：[见表](../导演%20分镜.md#镜头)']) {
    const r = run(link);
    assert.equal(r.errors.length, 1, r.errors.join());
    assert.match(r.errors[0], /KF必见角色遗漏.*KF_E09_S02.*L3.*小汐/u);
    assert.deepEqual(r.audited[0].必见, ['小汐']);
    assert.deepEqual(r.audited[0].画外, ['阿朔']);
    assert.equal(r.audited[1].必见, undefined);
  }
  assert.deepEqual(run('依据：[剧本](剧本.md)').errors, []);
  for (const bad of ['../../越界.md', 'https://example.com/表.md', '缺档.md']) {
    assert.match(run('导演分镜：[见表](' + bad + ')').errors.join(), /KF导演依据/u);
  }
});

test('关键帧按图号优先、完整集镜号兜底，区分首尾、别名、背影、画外、分层和仅待生成', () => {
  const catalog = { characters: [{ name: '陆小汐', aliases: ['小汐'] }, '阿朔', '宁夏'] };
  const directorMarkdown = [
    '# 第 9 集',
    '| 镜号 | 参考取舍 |',
    '| --- | --- |',
    '| S12 | **KF_E09_S07_START_首帧.png**<br>必见：小汐、阿朔；画外：宁夏 |',
    '| S03 | 必见：陆小汐 |',
    '| S04 | 画外：宁夏；主观镜 |',
    '| S05 | 必见：小汐；画外：陆小汐 |',
    '| S06 | 必见：未建卡 |',
  ].join('\n');
  const run = (id, fields, onlyPending = false) => auditKeyframeImageGenNodes({
    directorMarkdown, catalog, onlyPending, items: [{ id, prompt: '河面', ...fields }],
  });
  const key = 'KF_E09_S07_START';
  const missing = run(key);
  assert.equal(missing.errors.length, 2);
  assert.match(missing.errors.join(), /小汐.*阿朔/u);
  for (const id of ['KF_E09_S12', 'KF_E09_S07_END', 'IF_E09_S07_START', 'KF_E10_S03', 'KF_E09_S030']) {
    assert.deepEqual(run(id).errors, []);
  }
  assert.match(run('IF_E09_03').errors.join(), /KF必见角色遗漏/u);
  assert.match(run('KF_E09_S05').errors.join(), /KF角色冲突/u);
  assert.match(run('KF_E09_S06').warnings.join(), /KF必见角色待核/u);
  assert.deepEqual(run('KF_E09_S04', { prompt: '宁夏的主观视角，只有河面' }).errors, []);
  assert.deepEqual(run(key, { mode: '分层' }).errors, []);
  assert.deepEqual(run(key, { pending: false }, true).errors, []);
  const refs = [{ file: '小汐_背面全身.png' }, { file: '阿朔_背面全身.png' }];
  assert.deepEqual(run(key, { prompt: '陆小汐和阿朔同时背向镜头。宁夏在画外。', refs }).errors, []);
  assert.match(run(key, { prompt: '阿朔背向镜头。', refs }).errors.join(), /KF必见角色遗漏.*小汐/u);
  assert.match(run(key, { prompt: '小汐和阿朔背向镜头。' }).errors.join(), /KF角色参考不全.*背面全身/u);
  const bare = directorMarkdown.slice(directorMarkdown.indexOf('| 镜号'));
  const items = [{ id: 'KF_E09_S03', prompt: '河面' }];
  assert.match(auditKeyframeImageGenNodes({ items, catalog, directorMarkdown: bare }).errors.join(), /KF必见角色遗漏/u);
  const reused = bare + '\n| S07 | KF_E09_S03；必见：小汐 |\n| S08 | KF_E09_S03；画外：陆小汐 |';
  assert.match(auditKeyframeImageGenNodes({ items, catalog, directorMarkdown: reused }).errors.join(), /KF角色冲突/u);
});

test('导演画外声明不能绕过正向人物参考核对，必见角色也不能用排除句或主观视角充数', () => {
  const refs = [{ file: '宁夏_脸部特写.png' }, { file: '宁夏_侧面全身_面部模糊.png' }];
  const run = (role, prompt, images = []) => auditKeyframeImageGenNodes({
    catalog: { characters: [{ name: '宁夏', aliases: ['小夏'] }] },
    directorMarkdown: '| 段号 | 参考取舍 |\n|---|---|\n| E09-S06 | ' + role + '：宁夏 |',
    items: [{ id: 'KF_E09_S06', prompt, refs: images }],
  });
  const conflict = run('画外', '宁夏正脸在画面中央。').errors.join();
  assert.match(conflict, /KF角色冲突.*宁夏/u);
  assert.match(conflict, /漏绑独立脸部特写/u);
  assert.match(conflict, /漏绑匹配朝向全身/u);
  assert.match(run('画外', '宁夏只在画外。镜头中央小夏正脸清晰。', refs).errors.join(), /KF角色冲突/u);
  for (const prompt of ['宁夏只在画外，无人空景。', '全景，只有动物，没有宁夏。', '宁夏〔画外〕喊话。', '小夏不入画。', '宁夏的主观视角，只见弓梢。']) {
    assert.match(run('必见', prompt, refs).errors.join(), /KF必见角色遗漏/u, prompt);
    assert.deepEqual(run('画外', prompt).errors, [], prompt);
  }
  assert.deepEqual(run('必见', '宁夏的正脸清晰。', refs).errors, []);
  assert.match(run('画外', '桌上放着宁夏的信。').warnings.join(), /待核/u);
});

test('一致性新规对齐：>=3人拆挂面特+消权全身放行、中全景单挂小脸全身预警、KF防命名绕过未打码检测', () => {
  const c1 = { assetId: 'PJ901-CHAR-001' };
  const c2 = { assetId: 'PJ901-CHAR-002' };
  const c3 = { assetId: 'PJ901-CHAR-003' };

  // 1a) >=3 人同框：HappyWan 宽槽下拆挂「独立脸部特写 + 消权全身」（或混合送模四视图 / 背影角色）合规绿灯放行
  const wideGroupOk = auditBoundImageRefs([{
    seg: 'EP11-S03',
    onScreenCast: [c1, c2, { ...c3, closeUpFace: false }],
    refs: [
      { mediaType: 'image', asset_id: c1.assetId, file: '甲_脸部特写.png' },
      { mediaType: 'image', asset_id: c1.assetId, file: '甲_正面全身_面部模糊.png' },
      { mediaType: 'image', asset_id: c2.assetId, file: '乙_送模四视图.png' },
      { mediaType: 'image', asset_id: c3.assetId, file: '丙_背面全身.png' },
    ],
  }]);
  assert.deepEqual(wideGroupOk, { errors: [], warnings: [] });

  // 1b) >=3 人同框：既无送模四视图、也未凑齐「脸部特写+全身」（仅挂单张无全身大头照且未标 closeUpFace:true）仍报错拦下
  const groupMissingBody = auditBoundImageRefs([{
    seg: 'EP11-S04',
    onScreenCast: [c1, c2, c3],
    refs: [
      { mediaType: 'image', asset_id: c1.assetId, role: '送模四视图' },
      { mediaType: 'image', asset_id: c2.assetId, role: '送模四视图' },
      { mediaType: 'image', asset_id: c3.assetId, role: '脸部特写' },
    ],
  }]);
  assert.match(groupMissingBody.errors.join('\n'), /EP11-S04.*PJ901-CHAR-003.*送模四视图/u);

  // 2) <3 人同框中全景：单挂正/侧全身图而漏挂脸部特写触发 [小脸混淆风险] 警告；同绑脸特或纯背面全身不误报
  const midSingleBodyWarn = auditBoundImageRefs([{
    seg: 'EP10-S04',
    onScreenCast: [{ assetId: c1.assetId }],
    refs: [{ mediaType: 'image', asset_id: c1.assetId, file: '田啸_正面全身.png' }],
  }]);
  assert.deepEqual(midSingleBodyWarn.errors, []);
  assert.match(midSingleBodyWarn.warnings.join('\n'), /\[小脸混淆风险\].*EP10-S04|EP10-S04.*\[小脸混淆风险\]/u);

  const midDualClean = auditBoundImageRefs([{
    seg: 'EP10-S04B',
    onScreenCast: [{ assetId: c1.assetId }],
    refs: [
      { mediaType: 'image', asset_id: c1.assetId, file: '田啸_脸部特写.png' },
      { mediaType: 'image', asset_id: c1.assetId, file: '田啸_正面全身_面部模糊.png' },
    ],
  }]);
  assert.deepEqual(midDualClean, { errors: [], warnings: [] });

  const backOnlyClean = auditBoundImageRefs([{
    seg: 'EP10-S04C',
    onScreenCast: [{ assetId: c1.assetId }],
    refs: [{ mediaType: 'image', asset_id: c1.assetId, file: '田啸_背面全身.png' }],
  }]);
  assert.deepEqual(backOnlyClean, { errors: [], warnings: [] });

  // 3) 堵住未消权正/侧全身命名绕过（全身立绘 / 单人全身 / 全身净底 / 后期妆造 / 战损派生）
  for (const hit of ['李冰儿_全身立绘.png', '韩专家_单人全身.png', '刘部长_全身净底.png', '田啸_后期妆造_鞋带局部修正_候选v3.png', '田啸_战损派生_v2.png']) {
    assert.equal(isUnblurredFrontOrSideBodyName(hit), true, `应识别未消权全身命名: ${hit}`);
  }
  for (const safe of ['李冰儿_全身立绘_面部模糊.png', '田啸_战损派生_无五官素面.png', '田啸_背面全身.png', '田啸_后期妆造_背影.png', '田啸_脸部特写.png', '田啸_送模四视图.png', '新款_空气人台.png', 'LOC_雪林空景.png']) {
    assert.equal(isUnblurredFrontOrSideBodyName(safe), false, `不得误伤合规图: ${safe}`);
  }
  const kfBypassAudit = auditKeyframeImageGenNodes({
    catalog: { characters: ['田啸'], props: [] },
    items: [{
      id: 'KF_E11_01',
      prompt: '雪林中，@图片1 田啸身穿 @图片2 战损冬装握拳凝视前方。',
      refs: [
        { file: '田啸_脸部特写.png', tag: '@图片1' },
        { file: '田啸_后期妆造_鞋带局部修正_候选v3.png', tag: '@图片2' },
      ],
      tagStyle: 'oiioii',
    }],
  });
  assert.equal(kfBypassAudit.ok, true);
  assert.match(kfBypassAudit.warnings.join('\n'), /\[KF全身参考未打码提醒\].*候选v3/u);
});
