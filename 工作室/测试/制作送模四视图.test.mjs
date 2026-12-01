import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeVideoSafeFourView, resolveMediaTools } from '../源码/制作送模四视图.mjs';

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
