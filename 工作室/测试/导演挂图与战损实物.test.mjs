import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SHA } from '../源码/存储.mjs';
import { STILL_REVIEW_REL } from '../源码/美术取用.mjs';
import { 挂图编号 } from '../源码/美术联检.mjs';
import { auditKeyframeImageGenNodes as audit } from '../源码/制作送模四视图.mjs';

const current = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAASwAAAEsAQAAAABRBrPYAAAAIklEQVR42u3BMQEAAADCoPVPbQo/oAAAAAAAAAAAAAAAeBkttAABAZVTBAAAAABJRU5ErkJggg==', 'base64');
const other = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function fixture(t) {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'director-image-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(projectDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  };
  return { projectDir, write };
}

const fence = '```';
const sheet = [
  '# 第9集', '- 核验范围：整单', '- 导演分镜表：[导演表](<表/导演.md>)',
  '## KF_E09_S04 篝火过程参考', '成图 [图](a.png)', fence, '篝火', fence,
  '## KF_E09_S08 压柄尾幅', '成图 [图](b.png)', fence, '压柄', fence,
].join('\n');
const board = [
  '# 第9集', '| 镜号 | 参考取舍 |', '|---|---|',
  '| E09-S05 | [KF_E09_S04](<图/KF_E09_S04_旧首帧%20(副本).png>) 过程参考，不作起幅。 |',
  '| E09-S08 | [KF_E09_S08](../b.png) 只作压柄尾幅（停用旧图）。 |',
].join('\n');
function boardFixture(t) {
  const { projectDir, write } = fixture(t);
  write('a.png', current);
  write('b.png', other);
  write('表/图/KF_E09_S04_旧首帧 (副本).png', current);
  write('表/导演.md', board);
  const sourceAbs = write('出图单.md', sheet);
  const pass = { status: 'approved', episode: 9, reviewer: '审图人', evidence: '已看原图' };
  write(STILL_REVIEW_REL, JSON.stringify({ records: [
    { ...pass, sha256: SHA(current), shot: 'S05', position: 'reference' },
    { ...pass, sha256: SHA(other), shot: 'S08', position: 'end' },
  ] }));
  return (directorMarkdown, text) => audit({ projectDir, sourceAbs, directorMarkdown, text });
}

test('导演挂图相对导演表定位，旧号改镜和同摘要副本可用，不允许只换链接目的图', t => {
  const run = boardFixture(t);
  assert.equal(run().status, 'passed');
  assert.equal(run(board).status, 'passed');
  const swapped = run(board.replace('../b.png', '../a.png'));
  assert.match(swapped.errors.join(), /静帧用途.*S08.*导演表 L5.*摘要不符/u);
  assert.equal(swapped.art[1].独立审图.validApproved, false);
  assert.match(run(board.replace('../b.png', '../缺图.png')).errors.join(), /导演挂图.*不存在/u);
  assert.match(run(board.replace('../b.png', 'https://example.invalid/b.png')).errors.join(), /项目内相对路径/u);
});

test('导演声明、出图单用途和验收范围三方一致，旧文件名不能改变新用途', t => {
  const run = boardFixture(t);
  assert.match(run(board.replace('S05', 'S07')).errors.join(), /静帧用途.*S07/u);
  assert.match(run(board.replace('压柄尾幅', '压柄起幅')).errors.join(), /静帧用途.*S08.*start/u);
  assert.match(run(board.replace('过程参考', '起幅')).errors.join(), /静帧用途.*S05.*start/u);
  assert.match(run(board.replace('过程参考', '')).errors.join(), /链接后须明确/u);
  assert.match(run(board.replace('过程参考', '起幅'), sheet.replace('过程参考', '起幅')).errors.join(), /验收仅适用于.*reference/u);
});

test('“停用旧图”只排除明确停用的引用，不能抹掉相邻的当前图号', t => {
  const run = boardFixture(t);
  const missing = sheet.slice(0, sheet.indexOf('## KF_E09_S08'));
  assert.match(run(board, missing).errors.join(), /KF整单.*S08 缺项/u);
  assert.equal(run(board.replace('停用旧图', '停用旧图 [KF_E09_S08](../a.png)')).status, 'passed');
  for (const stop of ['停用', '弃用', '禁挂', '禁用', '废弃', '不再使用', '退回']) {
    const active = '[KF_E09_S08](<同图.png>) 只作压柄尾幅';
    assert.deepEqual(挂图编号(active + '（' + stop + '旧图 KF_E09_S07_END）'), ['KF_E09_S08']);
    assert.deepEqual(挂图编号('KF_E09_S07_END（已' + stop + '），' + active), ['KF_E09_S08']);
  }
});

test('战损标注按同单角色实图摘要核对，待生成也不能挂普通冬装或其他同名战损图', t => {
  const { projectDir, write } = fixture(t);
  const body = 'CHAR-101C_小汐破袖冬装_背面全身';
  write(body + '.png', current);
  write('副本.png', current);
  write('小汐_冬装_背面全身.png', other);
  write('错误版本/' + body + '.png', other);
  const run = (file, include = true) => audit({ projectDir, onlyPending: true, text: [
    '# 第9集', '## KF_E09_S08 压柄尾幅', '- 参考上限：2', '- @图片1：[' + body + '](<' + file + '>)',
    fence, '@图片1 裂背破袖冬装。', fence,
    include ? '## CHAR-101C 小汐破袖冬装背面全身\n成图 [图](' + body + '.png)' : '',
  ].join('\n') });
  assert.deepEqual(run('副本.png').errors, []);
  for (const wrong of ['小汐_冬装_背面全身.png', '错误版本/' + body + '.png']) {
    assert.match(run(wrong).errors.join(), /KF角色图源冲突.*@图片1.*CHAR-101C.*摘要不符/u);
  }
  assert.match(run('小汐_冬装_背面全身.png', false).errors.join(), /KF角色服装冲突.*声明战损/u);
});
