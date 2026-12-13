import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { 回填剧本Patch, 回填分镜Patch } from '../源码/盲审打包与回填.mjs';

const original = '## 场 1 河岸\n甲起身。\n乙让路。\n船开了。\n雾散了。';
const shotText = '6 秒，9:16，1080p。\n0–6s：甲起身，乙让路。';
const patch = (a, b, hash = '') => [
  '<<<SCRIPT_PATCH mode="replace" scene="场 1" base_sha256="' + hash + '">>>',
  '<<<SEARCH>>>', a, '<<<REPLACE>>>', b, '<<<END_SCRIPT_PATCH>>>',
].join('\n');
const shot = (i, hash = '') => [
  '<<<SHOT_PATCH mode="update" seg="EP1-S0' + i + '" base_sha256="' + hash + '">>>',
  shotText.replace('起身', '站起'), '<<<END_SHOT_PATCH>>>',
].join('\n');
function fixture(t, originalText = original) {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, '回执样例-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '镜'));
  fs.writeFileSync(path.join(dir, '剧本.md'), originalText);
  for (let i = 1; i <= 4; i++) fs.writeFileSync(path.join(dir, '镜', 'EP1-S0' + i + '_6s_HappyWan.txt'), shotText);
  return (text, isShot = false, dry = true) => {
    fs.writeFileSync(path.join(dir, '回执.md'), text);
    const options = { 回执: '回执.md', 演练: dry };
    const result = isShot
      ? 回填分镜Patch({ dir }, { 目标: '镜', ...options })
      : 回填剧本Patch({ dir }, { 剧本: '剧本.md', ...options });
    assert.equal(fs.readFileSync(path.join(dir, '剧本.md'), 'utf8'), originalText);
    assert.equal(fs.readFileSync(path.join(dir, '镜', 'EP1-S01_6s_HappyWan.txt'), 'utf8'), shotText);
    return result;
  };
}
const scriptPass = '<<<SCRIPT_VERDICT verdict="PASS" />>>';
const shotPass = '<<<SHOT_VERDICT verdict="PASS" />>>';
function notes(result) {
  assert.equal(result.状态, 'checked', JSON.stringify(result.错误));
  return result.警告.join('\n');
}

test('剧本与分镜回执仅核显式评级、单行诊断及变更量，兼容无标记版本', t => {
  const run = fixture(t);
  for (const isShot of [false, true]) {
    const verdict = isShot ? shotPass : scriptPass;
    const count = isShot ? '待改镜数' : '净字数变化';
    const rate = line => notes(run('**【结论评级】**：' + line + '\n' + verdict, isShot));
    assert.equal(notes(run(verdict, isShot)), '');
    for (const grade of ['微调可过', '直接可拍', '硬伤打回']) {
      assert.equal(rate(grade + '，对白清楚，' + count + ' 0'), '');
    }
    assert.match(rate('看不清，' + count + ' 0'), /结论评级须为/);
    assert.match(rate('微调可过，' + count + ' 0'), /一行诊断/);
    assert.ok(rate('直接可拍，镜头流畅').includes(count));
  }
  const script = patch('甲起身。', '甲站起。');
  assert.match(notes(run('【结论评级】微调可过，动作明确，净字数变化 +3\n' + script)), /净差不一致/);
  const head = '【结论评级】微调可过，动作明确，待改镜数 1\n';
  assert.doesNotMatch(notes(run(head + shot(1) + '\n' + shot(1), true)), /待改镜数/);
  assert.match(notes(run(head + shot(1) + '\n' + shot(2), true)), /待改镜数/);
});

test('剧本与分镜回执核 P0 锚点和改法，仅分镜限六条，两端 P1 限五条或无', t => {
  const run = fixture(t);
  for (const isShot of [false, true]) {
    for (const key of ['必改硬伤 P0', '可选微调 P1']) {
      const list = rows => notes(run('**【' + key + '】**：\n' + rows + '\n【本地回填】\n' + (isShot ? shotPass : scriptPass), isShot));
      const row = '- [S1] 站位不清 → 补足走位。';
      const n = key.includes('P1') ? 5 : 6;
      assert.equal(list('无'), '');
      assert.equal(list(row), '');
      assert.equal(list(Array(n).fill(row).join('\n')), '');
      assert.match(list(''), /条数越界/);
      assert.match(list('- 定位 → 修改'), /锚点/);
      assert.match(list('- [S1] 定位 → '), /改法/);
      const over = list(Array(n + 1).fill(row).join('\n'));
      if (isShot || n === 5) assert.match(over, /条数越界/);
      else assert.equal(over, '');
    }
  }
});

test('回执按码点核 4500 字边界，分镜仅统计去重 update 镜数', t => {
  const run = fixture(t);
  for (const isShot of [false, true]) {
    const block = isShot ? shot(1) : patch('甲起身。', '甲站起。');
    const max = '🌊' + '字'.repeat(4498 - block.length) + '\n' + block;
    assert.doesNotMatch(notes(run(max, isShot)), /待续批/);
    assert.match(notes(run(max + '字', isShot)), /待续批/);
  }
  const check = ids => notes(run(ids.map(i => shot(i)).join('\n'), true));
  assert.doesNotMatch(check([1, 2, 3, 3]), /待续批/);
  assert.match(check([1, 2, 3, 4]), /待续批/);
});

test('显式待续批须闭合并携同一完整底稿哈希，未齐禁写，合并后可演练', t => {
  const run = fixture(t);
  for (const isShot of [false, true]) {
    const mark = isShot ? '【待续批：回复“继续下一批分镜Patch”输出剩余段号：EP1-S02】'
      : '【待续批：回复“继续下一批剧本Patch”输出剩余场次：场 1】';
    const sha = run(isShot ? shotPass : scriptPass, isShot).底稿哈希;
    const a = isShot ? shot(1, sha) : patch('甲起身。', '甲站起。', sha);
    const b = isShot ? shot(2, sha) : patch('船开了。', '船离岸。', sha);
    const joined = [a, mark, b].join('\n');
    notes(run(joined, isShot));
    const blocked = (text, why) => {
      const r = run(text, isShot, false);
      assert.equal(r.状态, 'blocked');
      assert.equal(r.已写入, false);
      assert.match(r.错误.join('\n'), why);
    };
    blocked(a + '\n' + mark, /尚未收齐/);
    blocked(joined.replace(sha, ''), /同一底稿/);
    blocked(joined.replace(sha, 'f'.repeat(64)), /同一底稿/);
    blocked(joined.replace('继续下一批', '继续'), /口令/);
    blocked(joined.slice(0, -2), /截断/);
    blocked(a + '\n' + mark + '\n\u0000', /尚未收齐/);
    blocked([a, mark, mark, b].join('\n'), /完整 Patch/);
    if (isShot) {
      blocked([a, mark, a].join('\n'), /重复段号/);
      const more = mark.replace('EP1-S02', 'EP1-S02、EP1-S03');
      blocked([a, more, b].join('\n'), /缺少 EP1-S03/);
      notes(run([a, more, b, mark.replace('S02', 'S03'), shot(3, sha)].join('\n'), true));
    } else {
      notes(run(joined.replace('剩余场次：场 1', '剩余场次：S1')));
      notes(run(patch('甲起身。', '甲站起。\n' + mark)));
    }
  }
});

test('剧本合并同场多块后核过半改写，半数、插行、整场改写与空白变更分开处理', t => {
  const run = fixture(t);
  const half = patch('甲起身。\n乙让路。', '甲停步。\n乙回头。');
  assert.doesNotMatch(notes(run(half)), /过半/);
  assert.match(notes(run(half + '\n' + patch('船开了。', '船离岸。'))), /过半/);
  assert.doesNotMatch(notes(run(patch('甲起身。', '甲起身。\n甲停步。'))), /过半/);
  assert.match(notes(run(patch('甲起身。', '甲起身。  '))), /正文无变化/);
  const whole = body => '<<<SCRIPT_PATCH mode="scene" scene="场 1">>>\n' + body + '\n<<<END_SCRIPT_PATCH>>>';
  assert.match(notes(run(whole(original))), /正文无变化/);
  assert.doesNotMatch(notes(run(whole('甲停步。\n乙回头。'))), /过半|正文无变化/);
});

test('剧本续批兼容集末状态前后双序、带序号标题及多目标，漏项与不存在的台账仍拒绝', t => {
  const run = fixture(t, original + '\n## 四、集末状态\n船票在甲手中。');
  const sha = run(scriptPass).底稿哈希;
  const a = patch('甲起身。', '甲站起。', sha);
  const b = patch('船票在甲手中。', '船票在甲衣袋。', sha).replace('场 1','## 四、集末状态');
  const c = patch('乙让路。', '乙侧身。', sha);
  const mark = list => '【待续批：回复“继续下一批剧本Patch”输出剩余场次：' + list + '】';
  for (const tag of ['集末状态','## 四、集末状态','四、集末状态']) {
    notes(run([a,mark(tag),b].join('\n')));
    notes(run([b,mark('场 1'),a].join('\n')));
    notes(run([a,mark(tag+'、场 1'),b,c].join('\n')));
    assert.match(run([a,mark(tag+'、场 1'),b].join('\n')).错误.join(), /缺少 S1/);
  }
  const punct = fixture(t, original.replace('河岸', '河岸，日') + '\n## 四、集末状态、数值与道具结余\n船票在甲手中。');
  const both = [a,mark('集末状态、数值与道具结余、场 1 河岸，日'),b,c].join('\n');
  notes(punct(both.replaceAll(sha, punct(scriptPass).底稿哈希)));
  const missing = fixture(t);
  const digest = missing(scriptPass).底稿哈希;
  assert.match(missing([a,mark('集末状态'),b].join('\n').replaceAll(sha,digest)).错误.join(), /找不到目标区块/);
});
