import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  auditKeyframeImageGenNodes,
  cleanSplitPrefix,
  computeSplitCrops,
  decodeRgb24,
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
  assert.equal(res.diff.lowerBodyMaxDiff, 0);
  assert.ok(res.diff.faceChanged > 100);
  assert.ok(res.neutralOutput && fs.existsSync(res.neutralOutput));

  const backIn = path.join(dir, '胡帆_战略部指挥服_背面全身.png');
  fs.copyFileSync(singleIn, backIn);
  assert.throws(() => makeVideoSafeSingleView({ inputPath: backIn }), /背面全身无需面部模糊/u);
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
