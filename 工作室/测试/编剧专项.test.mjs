import test from 'node:test';
import assert from 'node:assert/strict';
import { auditScreenplayQuality } from '../源码/剧本体检.mjs';
import { validateStateLedgerSchema } from '../源码/连戏与批处理门禁.mjs';

const stateTable = (headers, values) => [headers, headers.map(() => '---'), values]
  .map(row => '| ' + row.join(' | ') + ' |').join('\n');
const headers = ['集', '剧本版本', '入场状态', '离场状态', '知情与三方认知差', '核心数值/能力余额', '集末外观与道具结余'];
const values = ['第 1 集', '1.0.0', '进站', '出站', '仅姐姐知情', '余额 3', '信在左手'];
const strictLedger = text => validateStateLedgerSchema(text, { requireStandardColumns: true });

test('状态台账严格核七种独立语义列，不让一个表头冒充两列，保留旧版显式兼容', () => {
  assert.ok(strictLedger(stateTable(headers, values)).ok);
  assert.ok(strictLedger(stateTable([...headers, '备注'], [...values, '待审'])).ok);
  const short = stateTable(['集', '入', '出', '积分余额', '结余'], ['EP01', '入站', '出站', '3', '信']);
  assert.equal(strictLedger(short).ok, false);
  assert.equal(validateStateLedgerSchema(short).schemaMode, 'legacy_compact');
  assert.ok(validateStateLedgerSchema(short).ok);
  assert.ok(strictLedger('<!-- STATE_SCHEMA: legacy-compact -->\n' + short).ok);
  const doubled = stateTable(['集', '版本', '入', '出', '知情', '集末积分余额', '备注'], values);
  assert.equal(strictLedger(doubled).ok, false);
  const lost = stateTable(['集', '版本', '入', '出', '备注', '积分余额', '结余'], values);
  assert.equal(strictLedger(lost).ok, false);
});

test('状态台账版本跟随列序，已拍行不可留空，首集与旧稿及预填不会被误拦', () => {
  const keys = ['集号', '入', '出', '知情边界', '数值', '外观', '现行版本'];
  const table = version => stateTable(keys, ['EP01', '进站', '离站', '无', '5', '帽子', version]);
  assert.ok(strictLedger(table('v1.0')).ok);
  assert.ok(strictLedger(table('尚未开拍')).ok);
  for (const version of ['', '—', '<版本与相对路径>']) {
    const result = strictLedger(table(version));
    assert.ok(!result.ok && result.errors.some(x => x.includes('版本')));
    assert.ok(validateStateLedgerSchema(table(version)).ok);
    assert.ok(validateStateLedgerSchema(table(version)).warnings.some(x => x.includes('版本')));
  }
});

test('伏笔表复核编号、回收与埋设先后及状态，按章与集分别比较', () => {
  const base = stateTable(headers, values) + '\n\n';
  const head = ['伏笔编号', '埋设章/集', '计划回收章/集', '状态（已埋/待兑/已兑/废弃）'];
  const board = (start, end, status) => base + stateTable(head, ['FS-01', start, end, status]);
  const good = board('Ch05 / EP02', 'Ch05 / EP03', '已兑');
  assert.ok(strictLedger(good).ok);
  assert.ok(strictLedger(board('Ch05', 'EP01', '已埋')).ok);
  assert.ok(strictLedger(board('Ch05', '待定', '待兑')).ok);
  for (const [data, match] of [
    [good + '\n| **FS-01** | Ch07 | Ch09 | 已兑 |', /重复/],
    [board('Ch05 / EP02', 'Ch04 / EP03', '已兑'), /章/],
    [board('第3集', '第2集', '已兑'), /集/],
    [board('第十二章 / EP２', '第九章 / EP３', '已兑'), /章/],
    [board('第十集', '第九集', '已兑'), /集/],
    [board('Ch01', 'Ch04', '已兑完成'), /状态/],
  ]) {
    const r = strictLedger(data);
    assert.ok(!r.ok && r.errors.some(x => match.test(x)), JSON.stringify(r.errors));
    assert.ok(validateStateLedgerSchema(data).ok);
    assert.ok(validateStateLedgerSchema(data).warnings.some(x => match.test(x)));
  }
});

const script = '# 晚渡\n## 场 1｜渡口\n> **戏眼**：票在谁手里。\n**小汐〔开口〕**　等等。\n';
const check = (text, targetSec = 10) => auditScreenplayQuality(text, { targetSec, syncPolicy: { requireSourceMap: true } });
const notes = r => r.警告.join('\n');

test('剧本题头只核对明确声明的行号、时长和版次，留白及逆序给出交接提示', () => {
  const inspect = head => auditScreenplayQuality(head + '\n## 场 1｜渡口 · 夜\n她移掌。\n## 集末状态\n票在左手。');
  const bad = inspect('# 〈集名〉\n> **原著行号**：L３０–L２０｜**目标时长区间**：90–60 秒｜**版次**：v1..2');
  assert.deepEqual(bad.错误, []);
  for (const reason of [/集名/, /原著.*逆序/, /时长.*逆序/, /版次/]) assert.match(notes(bad), reason);
  for (const [field, reason] of [['原著行号：L0–L4', /原著.*行号/], ['原著行号：', /原著.*行号/],
    ['目标时长：0s', /时长/], ['目标时长：〈待填〉', /时长/], ['版次：', /版次/]]) {
    assert.match(notes(inspect('# 晚渡\n> ' + field)), reason);
  }
  assert.match(notes(inspect('# 晚渡\n> 原著：L5–L10，L1–L3；目标时长：90 秒')), /范围待核/);
  for (const head of ['# 晚渡', '# 旧稿\n> 依据原著 [第4章](Ch004.md)（L550–L554）改编。',
    '# 第 1 集《晚渡》\n> 原著行号：L1–L1｜目标时长：60s–90s｜版次：v1.2.0',
    '# 晚渡\n> 目标时长：1分30秒；版次：导演修订稿']) {
    assert.doesNotMatch(notes(inspect(head)), /题头/);
  }
});

test('原著对照兼容旧列名，只有明确声明单一行号区间时才核对上下界', () => {
  const draft = (head, range) => check('# 晚渡\n> ' + head + '\n## 场 1｜渡口 · 夜\n她移掌。\n## 原著逐段对照\n'
    + '| 原著行号 | 要点 | 处理 | 理由 |\n| --- | --- | --- | --- |\n| ' + range + ' | 移掌 | 保留 | 交代船票 |');
  const single = '原著行号：L20–L30';
  assert.doesNotMatch(notes(draft(single, 'L20–L30')), /原著对照/);
  for (const range of ['L19', 'L30–31']) assert.match(notes(draft(single, range)), /原著对照.*超出.*L20.*L30/);
  assert.doesNotMatch(notes(draft(single + '、L40–L50', 'L40')), /原著对照/);
  assert.doesNotMatch(notes(draft('依据原著改编。', 'L1')), /原著对照/);
});

test('题头标明秒数区间时与显式目标对照，不替旧稿补时或误解分秒混写', () => {
  const draft = (head, targetSec) => auditScreenplayQuality('# 晚渡\n> ' + head + '\n## 场 1｜渡口 · 夜\n她移掌。', { targetSec });
  const head = '原著：L3–L7，目标时长：60–90秒，版次：v2';
  for (const value of [59, 91]) {
    const r = draft(head, value);
    assert.match(notes(r), /题头.*目标时长.*60.*90/);
    assert.deepEqual(r.错误, []);
  }
  for (const value of [60, '90', null]) assert.doesNotMatch(notes(draft(head, value)), /题头/);
  assert.doesNotMatch(notes(draft('目标时长：1分30秒', 91)), /题头/);
  assert.match(notes(draft('原著：L32–L2，目标时长：90s')), /题头.*行号逆序/);
  assert.match(notes(draft('原著章段起止行号、目标时长区间与版次。')), /题头.*未填/);
});

test('场头核对显式空位和重复场号，保留分场、独立元信息与旧式自由标题', () => {
  const review = head => notes(check('# 晚渡\n' + head + '\n她移掌。'));
  assert.match(review('## 场 1｜ · 夜'), /场头.*地点/);
  assert.match(review('### 第 2 场｜渡口 · '), /场头.*时间/);
  assert.match(review('## 场 3｜〈地点 · 时间〉'), /场头.*地点.*时间/);
  assert.match(review('## 场 4'), /场头.*地点.*时间/);
  assert.match(review('## 场 1A｜渡口 · 夜\n门开。\n### 第 1a 场｜渡口 · 晨'), /场号.*重复.*1A/);
  for (const head of ['## 场 1A｜渡口 · 夜\n门开。\n### 第 1B 场｜渡口 · 晨',
    '## 场 2　异星浅滩 · 清晨', '## 场 1｜旧港', '## 追船', '## 场 1\n> **地点**：渡口\n> **时间**：黄昏']) {
    assert.doesNotMatch(review(head), /场头|场号/);
  }
});

test('场头兼容同一行分列的地点和时间，原著未标行号时不把章区间当行界', () => {
  const source = '> 原著：1–2\n## 场 1\n> **地点**：渡口；**时间**：夜\n她移掌。\n'
    + '## 原著逐段对照\n| 行号 | 原著要点 | 处理 | 理由 |\n| L820 | 船 | 保留 | 入场 |';
  assert.doesNotMatch(notes(check('# 晚渡\n' + source)), /场头|超出题头/);
  assert.match(notes(check('# 晚渡\n## 场 1｜地点：渡口｜时间：\n她移掌。')), /场头.*时间/);
});

test('集末明示定妆、伤损和道具去向的空值需复核，叙述旧稿和明确无变化兼容', () => {
  const review = state => notes(check(script + '## 集末状态、数值与道具结余\n' + state));
  const fieldList = review('- **定妆号**：；伤损变化：待补；道具去向：〈待填写〉');
  for (const name of ['定妆号', '伤损变化', '道具去向']) assert.match(fieldList, new RegExp('集末.*' + name));
  const table = '| 角色 | 伤损 | 定妆号 | 道具去向 |\n| --- | --- | --- | --- |\n';
  assert.match(review(table + '| 甲 | 无 | 01 |  |'), /集末.*道具去向/);
  assert.match(review('---\n<!-- 待填写 -->'), /缺集末状态/);
  assert.match(review('- **余额**：5-4=2'), /余额不符/);
  for (const value of ['- 定妆 01 冬装，票在左手。', '无。', '- 定妆号：01；伤损变化：无；道具去向：幕后归置',
    table + '| 甲 | 无变化 | 01 | 票留给乙 |']) {
    assert.doesNotMatch(review(value), /缺集末状态|集末明细|余额不符/);
  }
});

test('集末明细只剩占位或空表要提示，复杂算式中的连续星号不当成加粗', () => {
  const review = state => notes(check(script + '## 集末状态\n' + state));
  assert.match(review('- 〈当前阶段服装定妆号、伤损变化、跨镜核心单品道具去向。〉'), /集末.*定妆.*伤损.*道具/);
  assert.match(review('| 定妆号 | 伤损 | 道具去向 |\n| --- | --- | --- |'), /集末.*空表/);
  assert.doesNotMatch(review('余额：2**3+1=9'), /余额不符/);
  assert.match(review('**余额**：**5-4=2**'), /余额不符/);
});

test('集末明细的待填或待补带句号也要提醒，明确无伤损仍可交接', () => {
  const review = state => notes(check(script + '## 集末状态\n' + state));
  for (const marker of ['待填。', '待填写。', '待补.', '待补充 。']) {
    assert.match(review('- 定妆号：' + marker), /集末明细.*定妆号/);
  }
  assert.doesNotMatch(review('- 伤损变化：无。'), /集末明细|缺集末状态/);
});

test('集末表格带句号的待补不可放过，正文描述不按占位符处理', () => {
  const review = value => notes(check(script + '## 集末状态\n| 人物 | 道具去向 |\n| --- | --- |\n| 甲 | ' + value + ' |'));
  assert.match(review('待补。'), /集末明细.*道具去向/);
  assert.doesNotMatch(review('由甲暂存，下一站待补。'), /集末明细|缺集末状态/);
});

test('集末状态排除完整跨行注释，注释里的空字段和错误账式不参与复核', () => {
  const review = state => notes(check(script + '## 集末状态\n' + state));
  assert.match(review('<!--\n待填\n-->'), /缺集末状态/);
  assert.match(review('---\n<!-- 初稿 -->\n<!--\n第二稿\n-->'), /缺集末状态/);
  assert.match(review('- 定妆号：<!-- 旧版\n01 -->'), /集末明细.*定妆号/);
  assert.doesNotMatch(review('<!--\n- 定妆号：待补。\n余额：5-4=2\n-->\n票在甲手。'), /缺集末状态|集末明细|余额不符/);
  assert.doesNotMatch(review('<!-- 说明 -->票在甲手。<!-- 备注 -->'), /缺集末状态/);
});

test('数字序号的集末和公播标题仍进入本区，防止绕过脱敏与有声统计', () => {
  for (const prefix of ['2. ', '02、', '三．', '']) {
    const text = script + '## ' + prefix + '后期公播弹幕层\n- 有声：小满「快开船呀！」\n- 无声滚动：阿圆「蓝潮」\n## ' + prefix + '集末状态\n票归小汐。';
    const r = auditScreenplayQuality(text, { syncPolicy: { blindReviewRedactions: { privateSystemLeakTerms: ['蓝潮'] } } });
    assert.equal(r.指标.场次数, 1);
    assert.equal(r.指标.有声弹幕句数, 1);
    assert.equal(r.指标.无声弹幕句数, 1);
    assert.doesNotMatch(notes(r), /缺集末状态/);
    assert.equal(r.错误.filter(s => s.includes('私域底牌泄密')).length, 1);
  }
});

test('不足十字也不能把台词塞在全程默演里，单纯默演可恰好占满', () => {
  const silent = '[动作默演 3 秒] 她接过票。';
  const msg = r => r.错误.join('\n');
  assert.match(msg(check(script + silent, 3)), /默演.*净窗/);
  assert.match(msg(check('## 场 1\n' + silent, 2.99)), /默演.*净窗/);
  assert.equal(msg(check('## 场 1\n' + silent, 3)), '');
  assert.equal(msg(check(script + silent, 4)), '');
  for (const target of [-1, 0, '   ', true, '5s', NaN, Infinity]) assert.match(msg(check(script, target)), /目标时长/);
  assert.equal(msg(check(script, '10.0')), '');
  assert.equal(msg(check(script, null)), '');
});

test('原著逐段对照核对行号、理由和模板处理栏，空标题不可蒙混过关', () => {
  const pre = script + '## 原著逐段对照\n';
  const table = pre + '| 行号 | 原著要点 | 处理 | 理由 |\n| --- | --- | --- | --- |\n';
  const review = s => notes(check(s));
  assert.match(review(pre), /对照.*空/);
  assert.match(review(table), /对照.*空/);
  assert.match(review(table + '| L9–L2 | 移掌 | 保留 | 交代船票 |'), /L8.*逆序/);
  assert.match(review(table + '| L0 | 移掌 | 保留 | 开场 |'), /L8.*行号/);
  assert.match(review(table + '| L1 |  | 保留 |   |'), /L8.*要点.*理由/);
  assert.match(review(table + '| L1 | 开船 | 随便 | 铃响 |'), /L8.*处理/);
  for (const label of ['保留', 'S1删', 'S2 剪', 'L1因果修补', 'L1–L2因果修补']) {
    assert.doesNotMatch(review(table + '| L15–L17 | 票\\|孔 | ' + label + ' | 保护画面反差 |'), /对照/);
  }
  assert.doesNotMatch(review(pre + 'L1–L4 见本场。'), /对照/);
  assert.match(notes(auditScreenplayQuality(pre)), /对照.*空/);
});

test('集末余额只核对明确的加减等式，定点小数不被误报，忽略日期和复杂算式', () => {
  const result = s => notes(check(script + '## 集末状态\n- ' + s + '\n'));
  assert.match(result('积分：10−3＋2＝8'), /余额.*9/);
  assert.match(result('余额 0.3 - 0.1 = 0.1'), /余额.*0\.2/);
  for (const ok of ['余额 0.1 + 0.2 = 0.3', '积分：２０－８＝１２', '积分：3×2+1=7', '日期 2026-12-12', '备注：9-3=5', '余额：20-5=15+1']) assert.doesNotMatch(result(ok), /余额不符/);
});


test('浮动默演用下限判断物理不可能，估时留中值，短句不再出现无限语速', () => {
  const flexible = check(script + '[动作默演 2–4 秒] 她移掌。', 2.9);
  assert.deepEqual(flexible.错误, []);
  assert.equal(flexible.指标.默演累计秒, 3);
  const tiny = check(script + '[动作默演 3 秒] 她移掌。', 3.01);
  assert.match(tiny.错误.join(' '), /净窗/);
  assert.doesNotMatch(notes(tiny), /Infinity/);
});

test('粗体时间码不能吞掉对白，直播弹幕与集末物件归属不冒充场次', () => {
  for (const time of ['**00:03–00:04**', '**3.5–4.0 秒**', '（3—4秒）']) {
    const r = check(script + time + '　**主持人〔闭口 OS〕**　就这一次。\n## 直播弹幕层\n- 有声：乙「别怕。」\n## 集末物件归属\n钥匙在甲手中。');
    assert.equal(r.指标.场次数, 1);
    assert.equal(r.指标.说话人分布.主持人.osCount, 1);
    assert.equal(r.指标.有声弹幕句数, 1);
    assert.doesNotMatch(notes(r), /缺集末状态/);
  }
  assert.equal(check(script + '## 直播弹幕引发误会\n门开了。').指标.场次数, 2);
});

test('未加引号的公播内容仍查泄密，明示无声的夹行弹幕不计入配音', () => {
  const checkDm = line => auditScreenplayQuality(script + line, {syncPolicy:{blindReviewRedactions:{privateSystemLeakTerms:['海星']}}});
  for (const line of ['## 直播弹幕层\n- 有声：甲 海星', '> - 有声：甲 海星', '抬头。**甲〔有声弹幕，不出镜〕**　海星', '- **甲〔无声弹幕〕**　海星']) {
    const r = checkDm(line);
    assert.match(r.错误.join(' '), /私域底牌泄密/, line);
    if (line.includes('〔')) assert.match(r.错误.join(' '), /弹幕混入正场/);
    if (line.includes('无声')) assert.equal(r.指标.有声弹幕句数, 0);
  }
  assert.deepEqual(checkDm('门开了。她望着弹幕。').错误, []);
});
test('一行有心声和公播时逐段归属，公播泄密不能被心声遮住', () => {
  const inspect = text => auditScreenplayQuality('## 场 1\n' + text, {syncPolicy:{blindReviewRedactions:{privateSystemLeakTerms:['海星']}}});
  const one = '**阿晨〔闭口 OS〕**　等等。**甲〔有声弹幕〕**　海星';
  const mixed = inspect(one);
  assert.equal(mixed.指标.台词总句数, 1);
  assert.equal(mixed.指标.有声弹幕句数, 1);
  assert.match(mixed.错误.join(' '), /私域底牌泄密/);
  assert.doesNotMatch(inspect('**阿晨〔闭口 OS〕**　海星。**甲〔无声弹幕〕**　等等。').错误.join(' '), /私域底牌泄密/);
  assert.match(inspect('> **直播弹幕层**：有声：甲「海星」').错误.join(' '), /私域底牌泄密/);
});

test('时间码后的默演允许逗号附注，计一次且不占用说话人标签', () => {
  for (const time of ['**00:05–00:09**', '**5–9 秒**', '**00:05.00–00:09.00**']) {
    for (const mark of ['[动作默演约 4s，连续无声]', '[动作默演 4 秒,全程无声]', '[动作默演 4 秒；一镜到底]']) {
      const draft = script + time + '　' + mark + ' 她移掌。';
      const r = check(draft);
      assert.equal(r.指标.默演累计秒, 4);
      assert.equal(r.指标.台词总句数, 1);
      assert.doesNotMatch(notes(r), /默演未计时|台词标签格式建议/);
      assert.deepEqual(r.错误, []);
      assert.match(check(draft, 4).错误.join(' '), /净窗/);
    }
  }
  assert.match(notes(check(script + '**小汐[开口]**　别走。')), /台词标签格式建议/);
  const action = '## 场 1\n**00:00–00:04**　[动作默演约 4s，连续无声] 她移掌。';
  const sameLine = check(action + '**小汐〔开口〕**　别走。', 4);
  assert.equal(sameLine.指标.台词总句数, 1);
  assert.match(sameLine.错误.join(' '), /净窗/);
  assert.match(check(action + '**甲〔有声弹幕〕**　等等。').错误.join(' '), /弹幕混入正场/);
});

test('默演附注中另有时长或正文仅用中文描述须提醒，不擅自补时', () => {
  for (const line of ['**00:05–00:09**　[动作默演约 4s，改为五秒] 转身。', '[动作默演 4 秒,加 500ms] 转身。',
    '**8–12 秒｜连续无声表演，恰好四秒**　她停步。', '她连续无声三秒。',
    '[动作默演 4 秒，改为00:02] 她停步。', '[动作默演 4 秒，改为2 sec] 她停步。']) {
    const r = check(script + line);
    assert.equal(r.指标.默演累计秒, 0);
    assert.match(notes(r), /默演未计时/);
  }
  assert.doesNotMatch(notes(check(script + '她无声地看着站牌，四秒后转身。')), /默演未计时/);
});

test('原著对照按栏目核处理枚举，避免前缀蒙混，说明段落不强制表格', () => {
  const pre = script + '## 原著逐段对照\n';
  const row = s => notes(check(pre + '| 处理 | 原著要点 | 行号 | 理由 |\n|---|---|---|---|\n| ' + s + ' | 落水 | L1 | 保节奏 |'));
  for (const label of ['S12删', 'S1不删', 'L20', '保留待定', 'L2–L1因果修补']) assert.match(row(label), /处理方式/);
  for (const label of ['保留', 'S1 删', 'S2剪', 'L1 因果修补', 'L2因果修补', 'L1—L2 因果修补']) assert.doesNotMatch(row(label), /处理方式/);
  assert.match(notes(check(pre + '| 行号 | 原著要点 | 处理 |\n| --- | --- | --- |\n| L1 | 落水 | 保留 |')), /原著对照.*理由/);
  assert.match(notes(check(pre + '| 行号 | 原著要点 | 处理 | 理由 | 理由 |\n| L1 | 船 | 保留 | 甲 | 乙 |')), /原著对照.*重复/);
  assert.doesNotMatch(notes(check(pre + 'L1–L2 见正文，位置为 A | B。')), /对照/);
});

test('集末同一行的多条余额逐项复算，保留负值和小数精度', () => {
  const balance = s => notes(check(script + '## 集末状态\n- ' + s));
  assert.match(balance('积分：20−3＝17；余额：3.20-4.10=-0.80'), /余额不符.*-0\.90/);
  assert.equal((balance('余额 5-4=2，积分 8+1=7').match(/余额不符/g) || []).length, 2);
  assert.doesNotMatch(balance('积分 5-4=1，余额 8+1=9'), /余额不符/);
});

test('同一行动作有两个默演标记，已计时部分不能掩盖后半段歧义', () => {
  const r = check(script + '[动作默演 1 秒] 等船。[动作默演 3 秒，改为 4 秒] 她松手。');
  assert.equal(r.指标.默演累计秒, 1);
  assert.match(notes(r), /默演未计时/);
  assert.doesNotMatch(notes(check(script + '[动作默演 1 秒] 等船。[动作默演 3 秒] 她松手。')), /默演未计时/);
});

test('千分组和小数不可截断，多个账式用空格分隔也逐项复核', () => {
  const balance = s => notes(check(script + '## 集末状态\n- ' + s));
  for (const s of ['积分 2+3=5，余额 999+1=1,000', '余额：1,000,000.02-0.01=1,000,000.01', '积分 999+1=1,000+2']) {
    assert.doesNotMatch(balance(s), /余额不符/, s);
  }
  assert.match(balance('余额 1,000-0.50=999.25'), /余额不符.*999\.50/);
  assert.equal((balance('积分 999+2=1,000 余额：5-4=2').match(/余额不符/g) || []).length, 2);
});

test('原著表格中加粗仅影响显示，非法处理与行号照常提醒', () => {
  const pre = script + '## 原著逐段对照\n';
  const header = '| 行号 | 原著要点 | 处理 | 理由 |\n';
  const bold = '| **行号** | **原著要点** | **处理** | **理由** |\n';
  for (const h of [header, header.replace('原著要点', '**原著要点**'), bold]) {
    assert.doesNotMatch(notes(check(pre + h + '| **L1–L2** | **落水** | **S2 剪** | 保节奏 |')), /原著对照/);
    const bad = check(pre + h + '| **L2–L1** | **落水** | **保留待定** | **  ** |');
    assert.match(notes(bad), /原著对照.*行号逆序.*处理方式.*缺理由/);
    assert.deepEqual(bad.错误, []);
  }
});

test('已计时默演后又明确新增无声段落需提醒，同义复述不重计', () => {
  for (const s of ['[动作默演 1 秒] 她停步。接着连续无声三秒。', '[动作默演 1 秒] 她停步，然后再默演一秒。']) {
    const r = check(script + s);
    assert.match(notes(r), /默演未计时/);
    assert.equal(r.指标.默演累计秒, 1);
    assert.deepEqual(r.错误, []);
  }
  for (const s of ['[动作默演 3 秒] 连续无声三秒。', '接着[动作默演 3 秒] 连续无声三秒。', '[动作默演 3 秒] 她连续无声三秒，随后抬头。']) {
    const r = check(script + s);
    assert.doesNotMatch(notes(r), /默演未计时/);
    assert.equal(r.指标.默演累计秒, 3);
  }
});
