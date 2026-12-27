import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditProductionCost } from '../源码/制片成本核验.mjs';

const template = fs.readFileSync(new URL('../模板/单集制片状态与成本台账.md',import.meta.url),'utf8').trimEnd();
const head = template.slice(0,template.lastIndexOf('\n') + 1);
const row = (start='1000', cap='50 + 120', end='900', spent='100', seconds='20', result='5 pts/s · 重抽 10%') =>
  '| EP01 | HappyWan 按秒 | ' + [start,cap,end,spent,seconds,result].join(' | ') + ' |';
const run = (...args) => auditProductionCost({markdown:head+row(...args)});

test('按真实台账表头核预算与每有效秒成本，重排、全角、显式单位和千分位可读', () => {
  const normal = run();
  assert.deepEqual(normal.metrics,{rows:1,budgets:1,costs:1,rates:0});
  assert.match(normal.warnings.join(),/仅供参考/);
  const source = (head + row('1,000 积分','在途 30 pts ＋ 本批 970 积分 = 1000','900 pts','100积分','20 秒','５积分／秒 · 重抽率 １０％'))
    .split('\n').map(line=>line.startsWith('|') ? '|'+line.split('|').slice(1,-1).reverse().join('|')+'|' : line).join('\r\n');
  assert.deepEqual(auditProductionCost({markdown:source}), normal);
});

test('在途与本批按已填积分或同单位按秒、按条单价累计，未知单价不猜算', () => {
  const budget = '2 秒 × 5 积分/秒 + 3条 × 10 pts/条';
  assert.deepEqual(run('40',budget,'0','40','8').errors,[]);
  assert.equal(run('40',budget).metrics.budgets,1);
  assert.match(run('39.99',budget).errors.join(),/余额不足/u);
  assert.match(run('99','100').errors.join(),/余额不足/u);
  assert.match(run('105','10 + 100 = 100').errors.join(),/合计/u);
  for(const expr of ['3条×未知单价','5–10','100秒','待估','5 0 pts','3秒 × 10','3条 × 10 pts/s','3秒 × 10 pts/条']) {
    const r=run('1',expr);
    assert.deepEqual(r.errors,[],expr);
    assert.equal(r.metrics.budgets,0);
    assert.match(r.warnings.join(),/上界/u);
  }
});

test('小数按登记位数做十进制比较，无浮点进位误报，零秒不得冒充零成本', () => {
  assert.deepEqual(run('0.3','0.1 + 0.2','0.2','0.1','3s','0.03 pts/s').warnings,[]);
  assert.deepEqual(run('1000','1000','799','201','200','1.01 积分/秒 · 重抽100%').errors,[]);
  assert.match(run('1000','1000','799','201','200','1.00 pts/s · 重抽 0%').errors.join(),/均价/u);
  const zero=run('0','0','0','0','0','— · 重抽 0%');
  assert.equal(zero.metrics.costs,0);
  assert.match(zero.warnings.join(),/未定义/u);
  assert.deepEqual(zero.errors,[]);
  assert.match(run('0','0','0','0','0','0 pts/s · 重抽 0%').errors.join(),/未定义/u);
  assert.deepEqual(run('0','0','0','0','3','0 pts/s · 重抽 0%').errors,[]);
});

test('冲账、充值与共享批次不能强行以余额差替代实耗，缺失或批注不签已核', () => {
  for(const end of ['1,050','700']){
    const r=run('1000','200',end);
    assert.deepEqual(r.errors,[]);
    assert.match(r.warnings.join(),/充值|共享/u);
    assert.equal(r.metrics.costs,1);
  }
  for (const text of ['—','10元','涉及私有备注','<差值>','待补']) {
    const r=run('1000','100','900',text);
    assert.equal(r.metrics.costs,0);
    assert.ok(r.warnings.length);
    assert.doesNotMatch(JSON.stringify(r),/私有备注/u);
  }
});

test('重抽率与均价分别检查，不推测缺失字段和重抽分母', () => {
  for (const field of ['5/条','5 元/秒','5**0','5/30']) {
    assert.equal(run('1000','100','900','100','20',field).metrics.costs,0,field);
  }
  for (const field of ['6 pts/s · 重抽待填','6 积分/秒 / —','6 pts/s · 0%']) {
    const r = run('1000','100','900','100','20',field);
    assert.match(r.errors.join(),/均价/u);
  }
  const partial = run('1000','100','900','100','20','重抽率 10%');
  assert.equal(partial.metrics.costs,0);
  assert.equal(partial.metrics.rates,0);
  const unknown = run('1000','100','900','100','20','5 pts/s · 重抽 110%');
  assert.deepEqual(unknown.errors,[]);
  assert.match(unknown.warnings.join(),/口径/u);
  assert.equal(unknown.metrics.rates,0);
});

test('单一通道计费口径写反时报错，混合通道不武断归类', () => {
  const channel = name => auditProductionCost({markdown:head + row().replace('HappyWan 按秒',name)});
  for (const label of ['HappyWan 按条','OiiOii Magi-2 按条','Toonflow Seedance 2.5 按秒']) {
    assert.match(channel(label).errors.join(),/计费口径/u);
  }
  for (const label of ['OiiOii Magi-2 按秒','Toonflow Seedance 2.5 按条','HappyWan 按秒 / Toonflow Seedance 2.5 按条']) {
    assert.deepEqual(channel(label).errors,[]);
  }
});

test('256 个十进制半分界均须向上舍入，少一分必报错', () => {
  for (let i=0; i<256; i++) {
    const args = ['1000','1000',String(999-i*2),String(1+i*2),'200'];
    const ok = run(...args,((i+1)/100).toFixed(2)+' pts/s · 重抽 0%');
    assert.deepEqual(ok.errors,[]);
    assert.equal(ok.metrics.costs,1);
    assert.match(run(...args,(i/100).toFixed(2)+' pts/s · 重抽 0%').errors.join(),/均价/u);
  }
});

test('负数、列冲突、空模板与仅有示例均不能当作有效结算', () => {
  for (const args of [['-1'],['500','-1 + 10'],['500','100','-100'],['500','100','0','-1'],
    ['500','100','400','100','-1'],['500','100','400','100','20','5 pts/s · 重抽 -1%']]) {
    assert.ok(run(...args).errors.length,args.join('/'));
  }
  for(const markdown of [template,'','~~~\n'+head+row()+'\n~~~',head+row().replace(' | 20 | ',' | '),
    head.replace('开工前余额','完工后实测余额')+row()]){
    const r=auditProductionCost({markdown});
    assert.ok(r.errors.length+r.warnings.length);
    assert.equal(r.metrics.costs,0);
  }
});

test('同一表多批各算各的，不随意累加重叠成片秒数，错误只定位行', () => {
  const r=auditProductionCost({markdown:head+row()+'\n'+row('100','101').replace('EP01','保密批次')});
  assert.equal(r.metrics.rows,2);
  assert.equal(r.metrics.budgets,2);
  assert.match(r.errors.join(),/L\d+.*余额不足/u);
  assert.doesNotMatch(JSON.stringify(r),/保密批次/u);
});

test('本批显式乘式匹配通道，不把在途、摘要和否定句混算', () => {
  assert.match(run('1000','本批 5条 × 20 pts/条').errors.join(),/本批乘式/u);
  const bill = label => auditProductionCost({markdown:head+row('1000','在途 5条 × 20 pts/条 + 本批 5秒 × 20 pts/s').replace('HappyWan 按秒',label)});
  assert.match(bill('Toonflow Seedance (按秒)').errors.join(),/通道/u);
  assert.match(bill('Toonflow Seedance (按条)').errors.join(),/乘式/u);
  for (const label of ['HappyWan 按秒','HappyWan 禁止按条','Toonflow Seedance 2.5 不是按秒','Toonflow Seedance 3 按秒']) {
    assert.deepEqual(bill(label).errors,[]);
  }
  assert.deepEqual(auditProductionCost({markdown:head+row()+'\n\n| 集数 | 实耗积分 | 成片有效秒数 |\n|---|---|---|\n| 合计 | 100 | 20 |'}),run());
});
