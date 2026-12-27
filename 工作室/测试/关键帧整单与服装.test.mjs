import test from 'node:test';
import assert from 'node:assert/strict';
import { auditKeyframeImageGenNodes } from '../源码/制作送模四视图.mjs';

const directorMarkdown = [
  '# 第 9 集',
  '| 段号 | 机位·声源·参考取舍 |',
  '|---|---|',
  '| E09-S01 | [KF_E09_S01](<KF_E09_S01_B.jpg>) 起幅；沿用上集 KF_E08_S12 |',
  '| E09-S02 | KF_E09_S02_END 只作尾幅，停用 KF_E09_S03_START |',
  '| E09-S03 | 取上镜实末帧接起 |',
  '| E09-S05 | IF_E09_S04_远景首帧.png＋群众母版（禁挂旧版） |',
].join('\n');
const start = 'KF_E09_S01', end = 'KF_E09_S02_END', later = 'IF_E09_S04';
const section = id => '## ' + id + ' 山谷\n```text\n只见山谷。\n```';
const sheet = (ids, scope = '整单') => [
  '# 第 9 集', scope ? '- 核验范围：' + scope : '', ...ids.map(section),
].join('\n');
const audit = (text, options) => auditKeyframeImageGenNodes({ text, directorMarkdown, ...options });

test('短表的必见变化与按需展开共用实挂，交下一镜提到的旧图不算任务', () => {
  const board = [
    '# 第 9 集',
    '| 镜号 | 观众看谁 | 必须看见什么变化 | 交给下一镜 |','|---|---|---|---|',
    '| S01 | 山口 | 塔尖没入雾中。KF_E09_S01 起幅 | 下一镜注意 KF_E09_S03 |',
    '| S02 | 桥面 | 木板断开 | 落水声 |','',
    '| 镜号 | 展开依据 | 空间或声画起落 |','|---|---|---|',
    '| S02 | 反向遮挡 | KF_E09_S02_END 尾幅 |',
  ].join('\n');
  assert.deepEqual(audit(sheet([start,end]),{directorMarkdown:board}).errors,[]);
  assert.match(audit(sheet([start]),{directorMarkdown:board}).errors.join(),/S02_END 缺项/u);
  assert.match(audit(sheet([end]),{directorMarkdown:board}).errors.join(),/S01 缺项/u);
});

test('整单按本集明确指定的图号核对，区分图号与镜号、首尾、停用图和上镜实末帧', () => {
  const text = sheet([start, end, later]);
  assert.deepEqual(audit(text).errors, []);
  for (const replacement of ['', 'KF_E09_S02_START', 'IF_E09_S02_END', 'KF_E09_S020_END']) {
    const r = audit(text.replace(section(end), replacement ? section(replacement) : ''));
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /KF整单.*L5.*KF_E09_S02_END 缺项/u);
  }
  assert.match(audit(sheet([start, end, later, later])).errors.join(), /IF_E09_S04 重复列出/u);
  assert.match(audit(sheet([start, end])).errors.join(), /IF_E09_S04 缺项/u);
  assert.match(audit(text.replace(section(end), '## ' + end + '\n过程参照 · [试图](temp.png)')).errors.join(), /S02_END 缺项/u);
  assert.deepEqual(audit(text.replace(section(end), '## ' + end + '\n- 制作方式：原图复用\n- @图片1：[山谷](谷.png)')).errors, []);
});

test('单项、旧单及仅待生成不强求整批，明示整单时缺依据、跨集和范围冲突均拦截', () => {
  for (const scope of ['单项', '']) assert.deepEqual(audit(sheet([end], scope)).errors, []);
  assert.deepEqual(audit(sheet([start]), { onlyPending: true }).errors, []);
  assert.match(audit(sheet([end]), { directorMarkdown: '' }).errors.join(), /缺少导演分镜表/u);
  assert.match(audit(sheet([end]), { directorMarkdown: '# 第9集' }).errors.join(), /未识别到/u);
  assert.match(audit(sheet([end]), { directorMarkdown: directorMarkdown.replace('第 9 集', '第 8 集') }).errors.join(), /集号不一致/u);
  for (const scope of ['全息', '单项\n- 核验范围：整单']) assert.match(audit(sheet([end], scope)).errors.join(), /KF核验范围/u);
});

const face = '小汐_脸部特写.png', intact = '小汐_完好冬装_侧面全身_面部模糊.png';
const damaged = 'CHAR-101C_小汐裂背破袖冬装_背面全身.png';
function check(prompt, body, extra = []) {
  const refs = [{ file: face }, typeof body === 'string' ? { file: body } : body, ...extra];
  return auditKeyframeImageGenNodes({
    catalog: { characters: ['小汐', '阿朔'] },
    items: [{ id: start, prompt, refs }],
  }).errors;
}

test('实绑战损与完好冬装不能互换，视角错挂不能靠链接文字掩盖', () => {
  const prompt = '@图片1 小汐侧脸，@图片2 完好灰黑冬装。';
  assert.deepEqual(check(prompt, intact), []);
  for (const line of [prompt, '@图片1 小汐侧脸穿 @图片2 完好冬装。', '小汐侧脸，无破损灰蓝冬装按 {{ref 2}}。', '小汐穿完好冬装。']) {
    assert.match(check(line, damaged).join(), /KF角色服装冲突.*#2.*战损.*完好/u);
  }
  assert.match(check('小汐侧脸，@图片2 破袖冬装。', intact).join(), /KF角色服装冲突.*完好.*战损/u);
  const wrong = check('小汐侧脸，@图片2 冬装。', { file: damaged, label: intact });
  assert.match(wrong.join(), /KF角色视角冲突.*侧面全身/u);
  assert.match(wrong.join(), /KF角色服装冲突/u);
});

test('同镜多人、战损叠加、完好裤膝和树枝及否定句不会串到战损衣服', () => {
  assert.deepEqual(check('小汐侧脸，@图片2 完好冬装取衣型，@图片3 破袖冬装取裂口。', intact, [{ file: damaged }]), []);
  assert.deepEqual(check('小汐侧脸，@图片2 破袖冬装，黑裤完好。脚下树枝完好，严禁换成完好冬装。', damaged), []);
  assert.deepEqual(check('小汐侧脸，@图片2 破袖冬装。阿朔侧脸，@图片4 完好冬装。', damaged,
    [{ file: '阿朔_脸部特写.png' }, { file: intact.replace('小汐', '阿朔') }]), []);
});
