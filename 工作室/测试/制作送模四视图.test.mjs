import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanSplitPrefix, computeSplitCrops, decodeRgb24, makeVideoSafeFourView, resolveMediaTools } from '../源码/制作送模四视图.mjs';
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

test('制作送模四视图：--split 默认无损拆出全清晰四张单图，传 blurSplitFaces 才模糊正侧', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '4v-split-'));
  try {
    const { ffmpeg } = resolveMediaTools();
    const inImg = path.join(tmp, '田啸_征召冬装_对脸返修四视图.png');
    makeSyntheticFourView(inImg, { sideFacing: 'right', width: 1024, height: 576 });

    assert.equal(cleanSplitPrefix(inImg), '田啸_征召冬装_对脸返修');
    assert.equal(cleanSplitPrefix('菲儿_清晰四视图.jpg'), '菲儿');

    // 默认路径 A：全部 4 张单图均从清晰原图无损裁切（0 像素差分）
    const res = makeVideoSafeFourView({ inputPath: inImg, split: true });
    assert.ok(res.split);
    assert.equal(res.split.prefix, '田啸_征召冬装_对脸返修');

    const { crops, files, sizes } = res.split;
    const sumW = sizes.face.width + sizes.front.width + sizes.side.width + sizes.back.width;
    assert.equal(sumW, 1024);
    assert.equal(path.basename(files.front), '田啸_征召冬装_对脸返修_正面全身.png');
    assert.equal(path.basename(files.side), '田啸_征召冬装_对脸返修_侧面全身.png');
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
    assert.equal(compareRegion(files.front, crops.front).maxDiff, 0);
    assert.equal(compareRegion(files.side, crops.side).maxDiff, 0);
    assert.equal(compareRegion(files.back, crops.back).maxDiff, 0);

    // 可选 --blur-split-faces：正/侧单图才输出 *_面部模糊.png
    const blurSplitDir = path.join(tmp, 'blur_split_out');
    const resBlurSplit = makeVideoSafeFourView({
      inputPath: inImg,
      split: true,
      blurSplitFaces: true,
      splitDir: blurSplitDir,
    });
    assert.equal(path.basename(resBlurSplit.split.files.front), '田啸_征召冬装_对脸返修_正面全身_面部模糊.png');
    assert.equal(path.basename(resBlurSplit.split.files.side), '田啸_征召冬装_对脸返修_侧面全身_面部模糊.png');
    assert.ok(compareRegion(resBlurSplit.split.files.front, resBlurSplit.split.crops.front).changedPx > 100);
    assert.ok(compareRegion(resBlurSplit.split.files.side, resBlurSplit.split.crops.side).changedPx > 100);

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

test('制作送模四视图：--neutral-bg 暗场18%中性灰衬底拆分与输入输出同路径防自毁保护', () => {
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
    const { ffmpeg } = resolveMediaTools();
    const rgb = decodeRgb24(res.split.neutralFiles.face, ffmpeg);
    assert.ok(rgb.length > 0);
    // 左上角白底区域应被转为 18% 中性灰（不再是 255 刺眼纯白）
    const cornerAvg = (rgb[0] + rgb[1] + rgb[2]) / 3;
    assert.ok(cornerAvg < 220, `暗场中性灰衬底角落像素应明显低于纯白，实际 ${cornerAvg}`);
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
