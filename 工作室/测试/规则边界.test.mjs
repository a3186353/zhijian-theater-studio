import { reviewContext, testObservation } from './终审样例.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { 登记, 保存, 采用版本 } from '../源码/资产.mjs';
import { loadAdoptedEpisodeManifests, normalizeManifestShot } from '../源码/分集派生与核验.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 同步设定入库, 提取按需知识卡 } from '../源码/编剧备稿.mjs';
import { cleanEpisodeProjectResidue } from '../源码/后期/收尾清理.mjs';
import { auditOpenFilmReleaseEvidence } from '../源码/后期/剪辑交接.mjs';
import { stripScriptForBlindReview, parseMediaAuditReply, 解析看片回执 } from '../源码/盲审打包与回填.mjs';
import { assertNoOutboundSecrets } from '../源码/红队网页桥/控制与调用.mjs';
import { 统计提示词分段预算, DEFAULT_PROMPT_POLICY as policy } from '../源码/镜头正文.mjs';
import { auditScreenplayQuality } from '../源码/剧本体检.mjs';
import { checkBatchBudget } from '../源码/红队网页桥/附件预算.mjs';
import * as sync from '../源码/同步检查.mjs';
import * as image from '../源码/制作送模四视图.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return (rel, data) => {
    const file = path.join(root, rel);
    if (data !== undefined) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    return file;
  };
}

for (const field of ['采用', '允许回退']) {
  test('同步设定先检查整批布尔授权，再写入 · ' + field, t => {
    const f = fixture(t);
    初始化(f('.'), { 项目: 'PJ902', 名称: '试验' });
    f('项目/PJ902/资料.md', '# 设定');
    const row = { 文件: '资料.md', 版本号: '1.0.0', 类型: 'WORLD', 标题: '潮汐', 采用: false };
    运行项目(f('.'), 'PJ902', true, ctx => {
      const count = () => ctx.db.prepare('SELECT COUNT(*) n FROM 资产').get().n;
      const n = count();
      for (const value of ['false', 'true', 1, 0, null]) {
        assert.throws(() => 同步设定入库(ctx, { 条目: [row, { ...row, 标题: '风向', [field]: value }] }), /布尔/);
        assert.equal(count(), n);
      }
      assert.equal(同步设定入库(ctx, { 条目: [row] }).明细[0].采用状态, '未变更采用');
    });
  });
}

test('索引存在却没有现役登记时，不得复活退役卡', t => {
  const f = fixture(t);
  const pick = () => 提取按需知识卡(f('项目/PJ902'), '09');
  f('工作室/资料来源/知识库/01_暂存.md', '### 卡 09｜测试\n测试');
  assert.equal(pick().picked.length, 1);
  for (const heading of ['', '## 已退役\n[旧](01_暂存.md)', '# 目录\n## 已退役\n[旧](01_暂存.md)', '[坏链](无.md)']) {
    f('工作室/资料来源/知识库/00_index.md', heading);
    assert.throws(pick, /未命中/);
  }
  f('工作室/资料来源/知识库/00_index.md', '[现役](01_暂存.md)');
  assert.equal(pick().picked.length, 1);
});

test('转存目录含未核验的字幕和图片时整目录受保护', t => {
  const f = fixture(t);
  const src = '生产过程/回片素材/E1/';
  f(src + 'a.mp4', 'a');
  f('生产过程/制作准备/Toonflow工作区/02_回片/E1/a.mp4', 'a');
  const dry = () => cleanEpisodeProjectResidue({ projDir: f('.') });
  assert.equal(dry().verifiedDuplicateTransferDirs.length, 1);
  f(src + '附/字幕.srt', 'unique');
  f(src + '图.png', 'unique');
  assert.equal(dry().freedBytes, 0);
  assert.equal(dry().verifiedDuplicateTransferDirs.length, 0);
  assert.equal(dry().protectedUnverifiedTransferDirs.length, 1);
  cleanEpisodeProjectResidue({ projDir: f('.'), dryRun: false, planSha256: dry().planSha256 });
  assert.equal(fs.readFileSync(f(src + '附/字幕.srt'), 'utf8'), 'unique');
});

test('演练与执行冲突不能落盘', t => {
  const f = fixture(t);
  const cli = fileURLToPath(new URL('../源码/后期/收尾清理.mjs', import.meta.url));
  const res = spawnSync(process.execPath, [cli, '--项目目录', f('.'), '--演练', '--执行'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /冲突|互斥/);
});

test('独立审片与签发均非空，规范化两侧空格再比较', () => {
  const outputs = { cleanMaster: { sha256: 'a'.repeat(64) }, subMaster: { sha256: 'b'.repeat(64) } };
  const handoff = { status: 'passed', digest: 'c'.repeat(64) };
  const check = (reviewedBy, signedBy) => auditOpenFilmReleaseEvidence({ ...reviewContext,
    projDir: '.', outputs, signedBy, handoff,
    receipt: { ...testObservation(outputs), reviewedBy, reviewedAt: '2026-01-01T00:00:00Z', verdict: 'PASS', masters: outputs, handoffSha256: handoff.digest,
      passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true } },
  }).status;
  assert.equal(check('小夏', '小满'), 'passed');
  for (const pair of [['小夏', '小夏'], [' 小夏　', '小夏'], ['小夏', ' 小夏'], [' ', '小满'], ['小夏', '']]) {
    assert.equal(check(...pair), 'blocked');
  }
});

const receipt = (verdict, checks = {}) => '<<<MEDIA_AUDIT_JSON>>>\n' + JSON.stringify({
  verdict, items: [{ clip_id: 'a.mp4', tier: '1_keep', checks }],
}) + '\n<<<END_MEDIA_AUDIT_JSON>>>';
test('能力字段缺漏或非布尔值不能签发 PASS', () => {
  const full = { sentAudioStream: true, sentContinuousVideo: true, canVerifyLipSyncAndVoiceover: true, canVerifySilenceDropAndAudioBridge: true };
  assert.equal(parseMediaAuditReply(receipt('PASS'), { inspectedCapabilities: full }).verdict, 'PASS');
  for (const inspectedCapabilities of [null, false, 1, 'true', [], {}, { ...full, sentAudioStream: 'false' }, { ...full, missingAudioClips: ['a.mp4'] }]) {
    assert.throws(() => parseMediaAuditReply(receipt('PASS'), { inspectedCapabilities }), /越权/);
    assert.throws(() => parseMediaAuditReply(receipt('PROVISIONAL', { lip_sync_os: 'pass' }), { inspectedCapabilities }), /越权/);
  }
});

test('已挂接清单不得漏校验任何源片指纹或能力', t => {
  const f = fixture(t);
  const read = () => 解析看片回执({ id: 'PJ902', dir: f('.') }, { 回执: f('回执.md'), 清单: f('清单.json'), 输出: f('输出.md') });
  f('回执.md', receipt('PROVISIONAL'));
  for (const clipSha256Map of [undefined, {}, { 'a.mp4': 'a' }]) {
    f('清单.json', JSON.stringify({ inspectedCapabilities: { sentAudioStream: false, sentContinuousVideo: false }, clipSha256Map }));
    assert.throws(read, /指纹缺失|指纹不完整/);
  }
  f('清单.json', '{}');
  f('回执.md', receipt('PASS'));
  assert.throws(read, /越权/);
});

test('直传附件与打包上限一致，10件通过，第11件拒绝', t => {
  const f = fixture(t);
  const filePaths = Array.from({ length: 11 }, (_, i) => f(i + '.txt', 'ok'));
  assert.doesNotThrow(() => assertNoOutboundSecrets({ filePaths: filePaths.slice(0, 10) }));
  assert.throws(() => assertNoOutboundSecrets({ filePaths }), /附件.*10/);
});

test('参考图 10 MiB 临界值在三个入口一致', () => {
  const limit = 10 * 1024 * 1024;
  for (const n of [limit - 1, limit, limit + 1]) assert.equal(image.imageTooLarge(n), n >= limit);
});

test('碎秒只提醒连续动作，排除中断、声音、刚好 0.8 秒', () => {
  assert.deepEqual(sync.findFragmentRun('0–0.4s，0.4–0.8s，0.8–1.2s'), ['0–0.4s', '0.4–0.8s', '0.8–1.2s']);
  for (const s of ['0–0.4s，0.4–1.2s，1.2–1.5s，1.5–1.9s', '0–0.4s，2–2.3s，2.3–2.5s', '0–0.4s，0.4–0.8s\n【声音】0.8–1.1s']) {
    assert.deepEqual(sync.findFragmentRun(s), []);
  }
});

test('UTF-16 序列化预算、对白净窗及压力边界由可执行样例校验', () => {
  for (const limit of [policy.目标长度上限, policy.本地长度上限]) {
    for (const delta of [-1, 0, 1]) {
      const text = '🍎"\n' + '甲'.repeat(limit + delta - 8);
      const r = 统计提示词分段预算(text);
      assert.equal(r.长度.JSON字段UTF16, limit + delta);
      assert.equal(r.达标, limit + delta <= policy.目标长度上限);
      assert.equal(r.状态 === 'blocked', limit + delta > policy.本地长度上限);
    }
  }
  const line = n => '## 场 1\n**小满〔开口〕**　' + '甲'.repeat(n);
  for (const n of [9, 10, 15, 16]) {
    const r = auditScreenplayQuality(line(n), { targetSec: n <= 10 ? 1.35 : 2.35 });
    assert.equal(r.错误.some(x => x.includes('时长容量爆窗')), n === 10 || n === 16);
  }
});

test('单文件上限与累计视频预算覆盖相等及超限', () => {
  const limit = 2 * 1024 ** 3;
  const check = (size, videoSeconds) => checkBatchBudget([{ size, videoSeconds }, { size: 1, videoSeconds: 1 }]);
  assert.doesNotThrow(() => check(limit, 3599));
  assert.throws(() => check(limit + 1, 3599), /2 GiB/);
  assert.throws(() => check(limit, 3599.1), /60 分钟/);
  assert.throws(() => check(limit, 0), /时长无法确定/);
});

test('时间头后的默演归入动作，非标准台词标签仍提示', () => {
  const script = '## 场 1\n**06–09 秒**　[动作默演3秒] 她收回船票。\n';
  const check = text => auditScreenplayQuality(text, { syncPolicy: { requireSourceMap: true } }).警告.join('\n');
  assert.doesNotMatch(check(script), /台词标签格式建议/);
  assert.match(check(script + '**小汐[开口]**　给我弟留着。'), /台词标签格式建议/);
  assert.match(check(script), /缺戏眼/);
  assert.match(check(script), /缺集末状态/);
  assert.match(check(script), /缺原著对照/);
  assert.doesNotMatch(check(script + '> **戏眼**：保票\n## 集末状态\n票归小汐\n## 三、原著对照\nL1'), /交接待补/);
});

test('七项检查使用正式字段，静帧不可抄例子签口型通过', () => {
  const complete = { face_outfit_prop: 'warn', causal_setup: 'warn', axis_hand: 'unverified',
    lip_sync_os: 'warn', artifacts_extra: 'unverified', usable_window: 'unverified', text_ui_clean: 'warn' };
  const read = checks => parseMediaAuditReply(receipt('PROVISIONAL', checks), {
    requireChecks: true, inspectedCapabilities: { sentAudioStream: false, sentContinuousVideo: false },
  });
  assert.equal(read(complete).items.length, 1);
  for (const value of ['pass', 'pass。', 'pass.', '通过', true, { result: 'pass' }]) {
    assert.throws(() => read({ ...complete, lip_sync_os: value }), /越权/);
  }
  for (const value of [false, 'fail', { status: 'failed' }]) {
    assert.throws(() => parseMediaAuditReply(receipt('PASS', { ...complete, face_outfit_prop: value }), {
      requireChecks: true, inspectedCapabilities: { sentAudioStream: true, sentContinuousVideo: true,
        canVerifyLipSyncAndVoiceover: true, canVerifySilenceDropAndAudioBridge: true },
    }), /失败项冲突/);
  }
  for (const key of Object.keys(complete)) {
    for (const replacement of [undefined, {}, ' ']) assert.throws(() => read({ ...complete, [key]: replacement }), /检查项缺失/);
  }
});

test('目录映射不能将中转文件自身当成归档副本', t => {
  const f = fixture(t);
  f('生产过程/回片素材/一/a.mp4', 'original');
  const alias = f('生产过程/制作准备/Toonflow工作区/02_回片');
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.symlinkSync(f('生产过程/回片素材'), alias, 'junction');
  assert.throws(() => cleanEpisodeProjectResidue({ projDir: f('.') }), /目录映射/);
});

test('无视频扩展名的附件不触发媒体探针', t => {
  const f = fixture(t);
  assert.doesNotThrow(() => assertNoOutboundSecrets({ filePaths: [f('navi', 'text')] }));
});

test('结构配置的范围、顺序、必填项和实际消费对象保持一致', () => {
  const url = new URL('../../配置/提示词策略.json', import.meta.url);
  const config = JSON.parse(fs.readFileSync(url, 'utf8'));
  assert.deepEqual(policy, config);
  const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
  const increasing = xs => xs.every((x, i) => positive(x) && (i === 0 || x > xs[i - 1]));
  const speech = config.语速档位字每秒;
  for (const pair of [config.短镜推荐甜区, config.长镜推荐甜区, speech.慢抒情, speech.常态]) {
    assert.equal(pair.length, 2);
    assert.ok(increasing(pair));
  }
  assert.ok(speech.慢抒情[1] <= speech.常态[0]);
  assert.ok(increasing([speech.常态[1], speech.偏快提醒, speech.爆窗阻断]));
  const tailGuard = config.单镜发声护尾;
  assert.ok(tailGuard && typeof tailGuard === 'object');
  for (const k of ['前摇秒', '闭口余量秒', '停顿标点折算秒', '画内有效语速提醒']) {
    assert.ok(positive(tailGuard[k]), `单镜发声护尾.${k} 须为正数`);
  }
  assert.ok(increasing([config.创作提醒线, config.目标长度上限, config.本地长度上限]));
  assert.ok(config.长镜推荐甜区[1] <= config.创作提醒线);
  assert.ok(config.短镜推荐甜区[1] <= config.创作提醒线);
  for (const key of ['画内开口', '画外与OS', '闭口心声连写']) {
    assert.ok(positive(config.对白气口上限[key]));
  }
  assert.equal(Object.hasOwn(config.对白气口上限, '自然停顿宽容增量'), false, '已移除零引用死键 自然停顿宽容增量');
  const frag = config.分集镜数与碎度;
  assert.ok(frag && Array.isArray(frag.建议镜数区间) && frag.建议镜数区间.length === 2 && increasing(frag.建议镜数区间));
  for (const k of ['偏碎最少镜数', '偏碎均长下限秒', '长段基准秒', '长段最低占比']) {
    assert.ok(positive(frag[k]), `分集镜数与碎度.${k} 须为正数`);
  }
  const fastCut = config.快切与回位策略;
  assert.ok(fastCut && typeof fastCut === 'object');
  for (const k of ['成片ASL区间秒', '单镜默认生成区间秒', '精选长段打包区间秒']) {
    assert.ok(Array.isArray(fastCut[k]) && fastCut[k].length === 2 && increasing(fastCut[k]), `快切与回位策略.${k} 须为递增区间`);
  }
  // 镜头功能按情境选择，通用模板不设反应和空间回位硬配额。
  assert.equal(fastCut.连续非建立上限镜数, undefined);
  assert.equal(fastCut.同集反应镜默认上限, undefined);
  assert.ok(positive(config.碎秒最小跨度秒));
  assert.ok(positive(config.参考音频总长上限秒));
  assert.deepEqual(new RegExp(config.碎秒表正则, 'u').exec('0–0.5s').slice(1), ['0', '0.5']);
  const terms = config.通用泄露元词表;
  assert.ok(terms.length && terms.every(s => typeof s === 'string' && s.trim()));
  assert.equal(terms.length, new Set(terms).size);

  // P2-55：提示词策略.json 全部非文档说明键（顶层与嵌套对象叶子键）均须在 工作室/源码 中有实际消费引用
  const srcRoot = fileURLToPath(new URL('../源码', import.meta.url));
  const collectMjsText = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(ent => {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) return collectMjsText(abs);
    return ent.name.endsWith('.mjs') ? [fs.readFileSync(abs, 'utf8')] : [];
  }).join('\n');
  const allSrcCode = collectMjsText(srcRoot);
  const docMetaKeys = new Set(['计数口径', '依据', '说明', '建议镜数区间']);
  const collectPolicyKeys = obj => Object.entries(obj).flatMap(([k, v]) => {
    if (docMetaKeys.has(k)) return [k];
    if (v && typeof v === 'object' && !Array.isArray(v)) return [k, ...collectPolicyKeys(v)];
    return [k];
  });
  for (const key of collectPolicyKeys(config)) {
    if (['计数口径', '依据', '说明'].includes(key)) continue;
    assert.ok(allSrcCode.includes(key), `提示词策略.json 配置键「${key}」未被任何 工作室/源码/*.mjs 消费（疑似死键）`);
  }
});

test('原著对应不另起场，正文中仅口述的无声秒数提示核对且不擅扣时', () => {
  for (const title of ['原著对应', '原文对照', '三、原著逐段对照', '3. 原文对应']) {
    const r = auditScreenplayQuality('## 场 1\n移掌到落孔连续无声 3 秒。\n## ' + title + '\nL1', { syncPolicy: { requireSourceMap: true } });
    assert.doesNotMatch(stripScriptForBlindReview('## 场 1\n她收回票。\n## ' + title + '\n对照保密内容'), /对照保密内容/);
    assert.equal(r.指标.场次数, 1);
    assert.equal(r.指标.默演累计秒, 0);
    assert.match(r.警告.join('\n'), /默演未计时/);
    assert.doesNotMatch(r.警告.join('\n'), /缺原著对照/);
  }
  const counted = auditScreenplayQuality('## 场 1\n移掌到落孔连续无声 3 秒。[动作默演 3 秒]');
  assert.equal(counted.指标.默演累计秒, 3);
  assert.doesNotMatch(counted.警告.join('\n'), /默演未计时/);
});

test('历史误写档位不会静默转为采用，合法枚举可正常回读', () => {
  const raw = receipt('PROVISIONAL');
  for (const tier of ['1_direct_use', '4_flow']) {
    assert.throws(() => parseMediaAuditReply(raw.replace('1_keep', tier)), /未知分流档位/);
  }
  assert.equal(parseMediaAuditReply(raw).items[0].tier, '1_keep');
});

test('带时间前缀的台词仍计入口型、私域和语速，动作行不增算', () => {
  const r = auditScreenplayQuality('## 场 1\n（0—2 秒）她拿起票。\n（2—4 秒）**小汐〔闭口 OS〕**　蓝潮还剩一次。\n（4—6 秒）**小汐〔开口〕**　蓝潮还剩一次。', {
    syncPolicy: { blindReviewRedactions: { privateSystemLeakTerms: ['蓝潮'] } }, targetSec: 2,
  });
  assert.equal(r.指标.台词总句数, 2);
  assert.equal(r.错误.filter(x => x.includes('私域底牌泄密')).length, 1);
  assert.ok(r.错误.some(x => x.includes('时长容量爆窗')));
});

test('加粗时间段带标点仍是默演，人物真台词不被吞掉', () => {
  for (const mark of ['。', '：', '.', '']) {
    const source = '## 场 1\n**5–8 秒' + mark + '**[动作默演约 3 秒] 小汐移掌。\n**小汐〔开口〕**　给我弟留着。';
    const r = auditScreenplayQuality(source);
    assert.equal(r.指标.台词总句数, 1);
    assert.equal(r.指标.默演累计秒, 3);
    assert.doesNotMatch(r.警告.join('\n'), /台词标签格式建议/);
  }
});

test('默演单一时长允许附注，括号内另有秒数时保留警告', () => {
  const check = s => auditScreenplayQuality('## 场 1\n移掌。[动作默演约 3 秒；' + s + ']');
  for (const note of ['从移掌到打孔连续无声', '镜头 2 收尾']) {
    const exact = check(note);
    assert.equal(exact.指标.默演累计秒, 3);
    assert.doesNotMatch(exact.警告.join('\n'), /默演未计时/);
  }
  for (const time of ['4 秒', '４ 秒', '四秒', '半秒', '4.5s', '１.５ｓ']) {
    const both = check('后改为 ' + time);
    assert.equal(both.指标.默演累计秒, 0, time);
    assert.match(both.警告.join('\n'), /默演未计时/);
  }
});

test('挑卡按索引路由，只读目标册且只输出命中卡，区间兼容显式多选', t => {
  const f = fixture(t);
  const kb = (name, text) => f('工作室/资料来源/知识库/' + name, text);
  const index = kb('00_index.md', '| 卡 01–02 | [编剧](编剧.md) |\n| 卡 53 | [导演](导演.md) |');
  const writer = kb('编剧.md', '### 卡 01｜节奏\n剪短\n### 卡 02｜悬念\n悬念正文\n## 说明\n其他章节');
  kb('导演.md', '### 卡 53｜调度\n导演正文');
  const read = t.mock.method(fs, 'readFileSync');
  const pick = spec => 提取按需知识卡(f('项目/PJ902'), spec);
  assert.deepEqual(pick(undefined).sections, []);
  assert.equal(read.mock.callCount(), 0);
  const result = pick('卡 02');
  assert.deepEqual(result.picked, ['卡 02']);
  assert.match(result.sections[0], /悬念正文/);
  assert.doesNotMatch(result.sections[0], /剪短|其他章节|导演正文/);
  assert.deepEqual(read.mock.calls.map(c => c.arguments[0]), [index, writer]);
  assert.deepEqual(pick('53,01-02').picked, ['卡 53', '卡 01', '卡 02']);
});

test('挑卡不得从同册残留、未登记号或错册恢复正文，索引重号拒绝', t => {
  const f = fixture(t);
  const kb = (name, text) => f('工作室/资料来源/知识库/' + name, text);
  const table = '| 卡 01 | [编剧](编剧.md) |\n| 卡 53 | [导演](导演.md) |';
  const pick = spec => 提取按需知识卡(f('项目/PJ902'), spec);
  kb('00_index.md', table + '\n## 已退役\n| 卡 17–20 | 退役 |');
  kb('编剧.md', '### 卡 01｜开篇\n正常\n### 卡 17｜旧\n撤回\n### 卡 53｜错册\n不能借用');
  kb('导演.md', '### 卡 54｜未登记\n未登记');
  assert.throws(() => pick('17'), /未命中.*卡 17.*退役/);
  assert.throws(() => pick('01,53'), /未命中.*卡 53.*导演\.md/);
  assert.throws(() => pick('54'), /未命中.*卡 54/);
  kb('00_index.md', table + '\n| 卡 01 | [重复登记](编剧.md) |');
  assert.throws(() => pick('01'), /重号.*卡 01/);
});

test('挑卡以真实标题为界，缩进、BOM 和代码示例不误带邻卡或截掉本卡', t => {
  const f = fixture(t);
  const kb = (name, text) => f('工作室/资料来源/知识库/' + name, text);
  kb('00_index.md', '| 卡 01–04 | [编剧](编剧.md) |');
  const pick = spec => 提取按需知识卡(f('项目/PJ902'), spec);
  for (const fence of ['````', '~~~']) {
    kb('编剧.md', [
      '\uFEFF### 卡 01｜开篇', '正文甲', '#### 局部示范', '  ' + fence + 'md', '### 卡 04｜示例',
      fence.slice(1), '# 仍在例子内', '  ' + fence, '尾句甲', '  ### 卡 02｜悬念', '正文乙',
      '   ## 附录', '不带附录', ' ### 卡 03｜结尾', '正文丙', '# 后记', '不带后记',
    ].join('\r\n'));
    const result = pick('卡 03、卡 01–卡 02');
    assert.deepEqual(result.picked, ['卡 03', '卡 01', '卡 02']);
    const [last, first, second] = result.sections;
    assert.match(first, /正文甲[\s\S]*局部示范[\s\S]*仍在例子内[\s\S]*尾句甲$/u);
    assert.doesNotMatch(first, /正文乙|正文丙/);
    assert.match(second, /正文乙$/);
    assert.match(last, /正文丙$/);
    assert.throws(() => pick('04'), /未命中.*卡 04/);
  }
});

test('挑卡忽略索引围栏里的路由和退役标题，缩进退役区不可见', t => {
  const f = fixture(t);
  const kb = (name, text) => f('工作室/资料来源/知识库/' + name, text);
  const pick = spec => 提取按需知识卡(f('项目/PJ902'), spec);
  kb('编剧.md', '### 卡 01\n开篇\n### 卡 02\n错误示例\n### 卡 03\n退役');
  kb('00_index.md', ['  ~~~md', '| 卡 02 | [示例](编剧.md) |', '## 已退役', '~~~',
    '| 卡 01 | [开篇](编剧.md) |', '  ## 已退役', '| 卡 03 | [退役](编剧.md) |'].join('\n'));
  assert.deepEqual(pick('01').picked, ['卡 01']);
  for (const spec of ['02', '03']) assert.throws(() => pick(spec), /未命中/);
});

test('挑卡遇未闭合的围栏时中止，避免把后续整册当成首卡示例', t => {
  const f = fixture(t);
  const kb = (name, text) => f('工作室/资料来源/知识库/' + name, text);
  kb('00_index.md', '| 卡 01–02 | [编剧](编剧.md) |');
  kb('编剧.md', '### 卡 01\n开篇\n~~~\n示例\n### 卡 02\n邻卡');
  assert.throws(() => 提取按需知识卡(f('项目/PJ902'), '01'), /围栏/);
});

test('挑卡忽略退役区未修复的围栏，不影响现役登记', t => {
  const f = fixture(t);
  f('工作室/资料来源/知识库/00_index.md', '| 卡 01 | [编剧](编剧.md) |\n  ## 已退役\n~~~\n旧示例');
  f('工作室/资料来源/知识库/编剧.md', '### 卡 01\n正常');
  assert.deepEqual(提取按需知识卡(f('项目/PJ902'), '01').picked, ['卡 01']);
});

test('挑卡不得借目录链接读取库外分册，合法本地分册仍独立可用', t => {
  const f = fixture(t);
  const kb = (name, text) => f('工作室/资料来源/知识库/' + name, text);
  kb('00_index.md', '| 卡 01 | [开篇](编剧.md) |\n| 卡 02 | [悬念](别名/乙.md) |');
  kb('编剧.md', '### 卡 01\n正常');
  f('库外/乙.md', '### 卡 02\n库外内容');
  fs.symlinkSync(f('库外'), kb('别名'), process.platform === 'win32' ? 'junction' : 'dir');
  const pick = spec => 提取按需知识卡(f('项目/PJ902'), spec);
  const read = t.mock.method(fs, 'readFileSync');
  assert.deepEqual(pick('01').picked, ['卡 01']);
  assert.throws(() => pick('02'), /链接|路径/);
  assert.equal(read.mock.calls.some(c => c.arguments[0].endsWith('乙.md')), false);
});

for (const [cmd, params, body] of [
  ['编剧 备稿包', ['--章', '1'], '备稿正文'],
  ['导演 备镜包', ['--剧本', '剧本.md'], '备镜包正文'],
]) {
  test(cmd + ' 单卡出包、自动荐卡与显式多卡互不干扰', t => {
    const f = fixture(t);
    初始化(f('.'), { 项目: 'PJ902', 名称: '试验' });
    f('项目/PJ902/制作资料/原著分章/正文/Ch001.md', '<!-- ORIGINAL_BODY_START -->\n倒计时结束，脚步逼近。');
    f('项目/PJ902/剧本.md', '# 第1集\n## 场 1｜客厅·夜\n倒计时开始，门外脚步逼近。');
    f('工作室/资料来源/知识库/00_index.md', '| 卡 46 | [倒计时](01.md) |\n| 卡 51–52 | [场戏](01.md) |');
    f('工作室/资料来源/知识库/01.md', '### 卡 46｜倒计时\n计时正文\n### 卡 51｜钩子\n首张正文\n### 卡 52｜对白\n第二张正文\n  ### 卡 53｜其他\n邻卡正文');
    const cli = fileURLToPath(new URL('../入口/工作室.mjs', import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [cli, ...cmd.split(' '), '--项目', 'PJ902', ...params, ...args],
      { encoding: 'utf8', env: { ...process.env, STUDIO_ROOT: f('.'), NODE_NO_WARNINGS: '1' } });
    const ok = (...args) => {
      const res = run(...args);
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout).结果;
    };
    const recommended = ok();
    assert.doesNotMatch(recommended[body], /计时正文|首张正文|第二张正文|邻卡正文/);
    assert.deepEqual(recommended[body].match(/--挑卡 \d+/gu), [body === '备稿正文' ? '--挑卡 51' : '--挑卡 46']);
    if (body === '备镜包正文') {
      assert.ok(recommended.推荐知识卡.length > 1);
      assert.match(recommended[body], /--挑卡 46`/);
      assert.doesNotMatch(recommended[body], /--挑卡 \d+,/);
    }
    const single = ok('--挑卡', '52');
    assert.deepEqual(single.命中知识卡, ['卡 52']);
    assert.match(single[body], /第二张正文/);
    assert.doesNotMatch(single[body], /计时正文|首张正文|邻卡正文/);
    assert.deepEqual(ok('--挑卡', '51–52').命中知识卡, ['卡 51', '卡 52']);
    for (const [args, message] of [
      [['--挑卡', ' '], /挑卡/],
      [['--挑卡', '，'], /挑卡/],
      [['--挑卡', '51', '--挑卡', '52'], /挑卡/],
      [['--挑卡', '51,51'], /重复.*卡 51/],
      [['--挑卡', '51,88'], /未命中.*卡 88/],
    ]) {
      const res = run(...args, '--输出', '不应写入.md');
      assert.equal(res.status, 1, JSON.stringify(args));
      assert.match(JSON.parse(res.stderr).错误, message);
      assert.equal(fs.existsSync(f('项目/PJ902/不应写入.md')), false);
    }
  });
}

test('冻结 SHOT 回读：单附件默认入槽，文字溯源不入槽，显式空清单优先，多图需精确选择', t => {
  const f=fixture(t),root=f('.'),id='PJ901AUDIT';
  初始化(root,{项目:id,名称:'附件交接'});
  运行项目(root,id,true,ctx=>{
    const freeze=(type,title,data,refs=[],names=[])=>{
      const {资产编号}=登记(ctx,{类型:type,标题:title,幂等键:id+type+title});
      const version='1.0.0';
      const 文件=names.map(name=>{
        f('项目/'+id+'/合成/'+name,'fixture-'+name);
        return {相对路径:name,来源相对路径:'合成/'+name};
      });
      保存(ctx,{资产编号,版本号:version,资产正文对象:{project_id:id,asset_id:资产编号,version,type,data,refs},文件});
      采用版本(ctx,{资产编号,版本号:version,依据:'初稿'});
      return {asset_id:资产编号,version};
    };
    const single=freeze('MEDIA','票面',{media_type:'image'},[],['票面.png']);
    const multi=freeze('MEDIA','两面',{media_type:'image'},[],['正.png','背.png']);
    const source=freeze('WORLD','渡口',{说明:'仅依据'});
    const voice=freeze('MEDIA','音色',{media_type:'audio'},[],['人声.wav']);
    const video=freeze('MEDIA','片段',{media_type:'video'},[],['接点.mp4']);
    const shot=(seg,refs,v={})=>freeze('SHOT',seg,{seg,duration:6,prompt:'6秒，16:9，1080p。她伸出手。',...v},refs);
    shot('EP01-A',[source,single]);
    shot('EP01-B',[single],{refs:[]});
    shot('EP01-C',[multi]);
    shot('EP01-D',[source,single,voice,{...multi,file:'背.png'},video],{prompt:'@图片1 @音频1 @图片2 @视频1'});
    shot('EP01-E',[{...single,输入标签:'@图片1'}]);
    shot('EP01-F',[multi,single],{refs:[{...multi,mediaType:'image'},single]});
    const {standaloneShots,bindingErrors}=loadAdoptedEpisodeManifests(ctx);
    const get=k=>standaloneShots.find(s=>s.seg==='EP01-'+k);
    const paths=k=>get(k).refs.map(r=>r.rel);
    assert.deepEqual(paths('A'),['票面.png']);
    assert.deepEqual(paths('B'),[]);
    // 多图禁止猜选，保留一个明确阻断的空位。否则后面的实图会被静默当成图一。
    assert.deepEqual(paths('C'),['']);
    assert.equal(get('C').refs[0].sha256,null);
    assert.deepEqual(paths('F'),['','票面.png']);
    assert.deepEqual(get('F').refs.map(r=>r.slot),[1,2]);
    for(const code of ['C','F']) assert.ok(bindingErrors.some(e=>e.includes('EP01-'+code+' 参考槽 1 无法唯一定位冻结附件')));
    assert.equal(bindingErrors.length,2);
    assert.deepEqual(paths('D'),['票面.png','人声.wav','背.png','接点.mp4']);
    assert.deepEqual(paths('E'),['票面.png']);
    const mixed=get('D');
    assert.equal(mixed.toonflowPrompt,'{{ref 1}} {{ref 2}} {{ref 3}} {{ref 4}}');
    assert.equal(mixed.oiioiiPrompt,'@图片1 @音频1 @图片2 @视频1');
    assert.deepEqual(mixed.refs.map(r=>r.mediaType),['image','audio','image','video']);
    for(const r of mixed.refs) assert.match(r.sha256,/^[a-f0-9]{64}$/u);
  });
});

test('参考输入标签按实际媒体顺序冻结，SHOT 顶层、正文及内嵌 EP 错位时不写版本或快照', t => {
  const root = fixture(t)('.'), id = 'PJREFS', version = '1.0.0';
  初始化(root, { 项目: id, 名称: '参考槽演练' });
  运行项目(root, id, true, ctx => {
    const make = (type, title) => 登记(ctx, { 类型: type, 标题: title }).资产编号;
    const save = (asset_id, type, data, refs = [], 文件 = []) => 保存(ctx, {
      资产编号: asset_id, 版本号: version, 文件,
      资产正文对象: { project_id: id, asset_id, version, type, data, refs },
    });
    const media = name => {
      const asset_id = make('MEDIA', name);
      fs.writeFileSync(path.join(ctx.dir, name), 'fixture-' + name);
      save(asset_id, 'MEDIA', {}, [], [{ 相对路径: name, 来源相对路径: name }]);
      return { asset_id, version };
    };
    const source = { asset_id: make('WORLD', '地理依据'), version };
    save(source.asset_id, 'WORLD', { 地点: '旧桥' });
    const first = media('近岸.png'), second = media('远岸.png');
    const voice = media('风声.wav'), video = media('旧桥.mp4');
    const multi = { asset_id: make('MEDIA', '两岸待选'), version };
    save(multi.asset_id, 'MEDIA', {}, [], ['近岸.png', '远岸.png'].map(name => ({ 相对路径: name, 来源相对路径: name })));
    const dependencies = [source, first, voice, second, video];
    const shot = make('SHOT', '渡河'), ep = make('EP', '第1集');
    const row = { seg: 'EP01-S01', duration: 6, prompt: '@图片1 @音频1 @图片2 @视频1' };
    const swapped = [{ ...first, 输入标签: '@图片2' }, { ...second, 输入标签: '@图片1' }];
    assert.throws(() => save(shot, 'SHOT', row, swapped), /EP01-S01.*输入标签.*@图片2.*@图片1/);
    for (const [ref, 输入标签, expected] of [
      [first, '@视频1', /@视频1.*@图片1/], [voice, '@图片1', /@图片1.*@音频1/],
      [video, '@视频0', /@视频0.*@视频1/], [voice, '@音频2', /@音频2.*@音频1/],
    ]) {
      assert.throws(() => save(shot, 'SHOT', { ...row, refs: [{ ...ref, 输入标签 }] }, dependencies), expected);
    }
    const duplicate = [source, first, voice, { ...second, 输入标签: '@图片1' }, video];
    assert.throws(() => save(shot, 'SHOT', { ...row, refs: duplicate }, dependencies), /参考槽 3.*@图片1.*@图片2/);
    const saveEp = refs => save(ep, 'EP', { episode: 'EP01', shots: [{ ...row, refs }] }, dependencies);
    assert.throws(() => saveEp(swapped), /EP01-S01.*输入标签.*@图片2.*@图片1/);
    assert.throws(() => saveEp([{ rel: '近岸.png' }, { path: '风声.wav', 输入标签: '@图片2' }]), /@图片2.*@音频1/);
    assert.throws(() => saveEp([{ ...source, mediaType: 'text', 输入标签: '@图片1' }, first]), /文字依据.*@图片1/);
    assert.throws(() => save(shot, 'SHOT', row, [multi, { ...first, 输入标签: '@图片1' }]), /参考槽 2.*@图片1.*@图片2/);
    for (const asset of [shot, ep]) {
      assert.equal(ctx.db.prepare('SELECT 1 FROM 版本 WHERE 资产编号=?').get(asset), undefined);
      assert.equal(fs.existsSync(path.join(ctx.dir, '冻结快照', asset, version)), false);
    }

    // 同一版号可在修正后保存。文本不占槽，未填标签和旧说明仍占各自类型的槽位。
    const valid = [source, { mediaType: 'text', rel: '文字依据.txt' }, { ...first, 输入标签: '图一' }, voice,
      { ...second, 输入标签: '@图片2' }, { ...video, 输入标签: '@视频1' }];
    save(shot, 'SHOT', { ...row, refs: valid }, dependencies);
    saveEp(valid);
    save(make('SHOT', '只存依赖'), 'SHOT', { ...row, refs: [] }, swapped);
    for (const asset of [...dependencies.map(x => x.asset_id), shot, ep]) {
      采用版本(ctx, { 资产编号: asset, 版本号: version, 依据: '测试' });
    }
    const manifest = loadAdoptedEpisodeManifests(ctx);
    for (const s of [manifest.standaloneShots[0], manifest.episodes[0].shots[0]]) {
      assert.deepEqual(s.refs.map(r => r.rel), ['近岸.png', '风声.wav', '远岸.png', '旧桥.mp4']);
      assert.equal(s.toonflowPrompt, '{{ref 1}} {{ref 2}} {{ref 3}} {{ref 4}}');
      assert.equal(s.oiioiiPrompt, row.prompt);
    }
  });
});

test('参考输入标签在旧镜头取用时再次核对，不依赖新版本保存', () => {
  const read = refs => normalizeManifestShot({ seg: 'EP03-S02', duration: 6, prompt: '@图片1 @图片2', refs });
  const first = { file: '船头.png' }, second = { file: '船尾.png' };
  assert.throws(() => read([{ ...first, 输入标签: '@图片2' }, second]), /EP03-S02.*@图片2.*@图片1/);
  assert.throws(() => read([first, { ...second, 输入标签: '背景 @图片1' }]), /参考槽 2.*@图片1.*@图片2/);
  assert.throws(() => read([{ ...first, mediaType: 'text' }, { ...second, 输入标签: '@图片1' }]), /参考媒体类型无效/);
  assert.equal(read([first, { ...second, 输入标签: '@图片2' }]).toonflowPrompt, '{{ref 1}} {{ref 2}}');
});
