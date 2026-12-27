import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { auditContextGovernance, auditProjectAssetParity, auditReadTrace, checkWebHelperThresholds, findNestedAgentsFiles } from '../源码/上下文审计.mjs';
import { 刷新画布预览 } from '../源码/画布预览.mjs';
import { DEFAULT_PROMPT_POLICY } from '../源码/镜头正文.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

test('网页盲审按各自含义核阈值，互换数字、只改正文或变更量纲也能检出',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-ctx-audit-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const dir = path.join('工作室','源码','红队网页桥','prompts');
  fs.cpSync(path.join(ROOT,dir),path.join(tmp,dir),{recursive:true});
  const check = ()=> checkWebHelperThresholds(tmp,DEFAULT_PROMPT_POLICY);
  assert.deepEqual(check(),[]);
  for(const [kind,from,to] of [
    ['分镜质检','350–800','800–350'],['分镜质检','4000','4000.9'],['分镜质检','< 0.8s','< 0.9s'],
    ['分镜质检','15.0s','15.0 分钟'],['分镜质检','> 7.5','> 8.5'],
    ['剧本审校','≤ 24','≤ 30'],['剧本审校','4.5–5.5','4.5–6.0'],['剧本审校','> 7.5','> 9.0']
  ]){
    const file=path.join(tmp,dir,'漫剧'+kind+'助手_提示词.md');
    const original=fs.readFileSync(file,'utf8');
    assert.ok(original.includes(from),from);
    for (const i of new Set([original.indexOf(from),original.lastIndexOf(from)])) {
      fs.writeFileSync(file,original.slice(0,i)+to+original.slice(i+from.length)+'\n附录旧值 '+from);
      assert.ok(check().some(s=>s.includes(kind)),from+' at '+i);
    }
    fs.writeFileSync(file,original);
  }
});

test('路由表只认有效行，目录、本体、表内名称及唯一版本互相对应', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ctx-route-'));
  t.after(() => fs.rmSync(tmp, {recursive:true,force:true}));
  const base = path.join(tmp,'.agents','skills');
  fs.cpSync(path.join(ROOT,'.agents','skills'),base,{recursive:true});
  const index = path.join(base,'SKILL-INDEX.md'), skill = path.join(base,'comic-studio','SKILL.md');
  const src = fs.readFileSync(index,'utf8'), body = fs.readFileSync(skill,'utf8');
  const row = src.split(/\r?\n/).find(s=>s.includes('(comic-studio/SKILL.md)'));
  const report = () => auditContextGovernance(tmp,{includeProjects:false});
  const issues = () => report().issues.filter(s=>s.includes('路由表')||s.includes('Skill 名称'));
  assert.deepEqual(issues(),[]);
  for (const bad of [row+'\n'+row, row.replace('[comic-studio]','[openfilm]'), '见 [入口](comic-studio/SKILL.md)',
    '~~~md\n'+row+'\n~~~',row.replace(/\| [\d.]+ \|/u,'|   |'),
    row+'\n'+row.replaceAll('comic-studio','ghost')]) {
    fs.writeFileSync(index,src.replace(row,bad));
    assert.ok(issues().length,bad);
  }
  for (const malformed of [src.replace(/^\| --- .*$/mu,''),src.replace(/^\| --- .*$/mu,'| --- | --- |'),
    src.replace(/^\|/gmu,'    |')]) {
    fs.writeFileSync(index,malformed);
    assert.ok(issues().length);
  }
  fs.writeFileSync(index,src);
  fs.writeFileSync(skill,body.replace('name: comic-studio','name: openfilm'));
  assert.ok(issues().length);
  fs.writeFileSync(skill,body);
  assert.equal(report().skills.find(s=>s.name==='comic-studio').version, /version: ["']?([\d.]+)/u.exec(body)[1]);
});

test('核对版本只查本机固定 Skill，回传摘要匹配才归入实读清单，不采信扫描或旧版本', () => {
  const rel='.agents/skills/comic-studio/SKILL.md';
  const cli = (hits,scanned=[])=> {
    const r=spawnSync(process.execPath,['工作室/源码/上下文审计.mjs','--读取记录','--核对版本'],{
      cwd:ROOT, encoding:'utf8',input:JSON.stringify({hits,scanned})
    });
    const report=JSON.parse(r.stdout);
    assert.equal(r.status,report.ok?0:1);return report;
  };
  const digest = createHash('sha256').update(fs.readFileSync(path.join(ROOT,rel))).digest('hex');
  const hit={p:rel,lines:[1,2],sha:digest};
  const r=cli([hit,{...hit,lines:[2,4]}],['.agents/skills/openfilm/SKILL.md']);
  assert.equal(r.ok,true);
  assert.deepEqual(r.skills,[{name:'comic-studio',version:/version: ["']?([\d.]+)/u.exec(fs.readFileSync(path.join(ROOT,rel),'utf8'))[1],lines:3}]);
  assert.deepEqual(cli([{...hit,lines:[]}]).skills,[]);
  for (const p of [path.join(ROOT,rel),rel.toLowerCase(),'.\\'+rel.replaceAll('/','\\')]) {
    assert.equal(cli([{...hit,p,sha:'0'.repeat(64)}]).ok,false,p);
  }
  for (const bad of [{...hit,sha:'0'.repeat(64)}, {...hit,sha:undefined},
    {...hit,p:rel.replace('comic-studio','unknown')},{...hit,lines:[9999999]}]){
    const badReport=cli([hit,bad]);
    assert.equal(badReport.ok,false);
    assert.deepEqual(badReport.skills,[]);
  }
});

test('五岗仍必检，手动磨刀须经实际路由、版本、只读标记和摘要核实', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-manual-skill-'));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const skills = path.join(tmp,'.agents','skills');
  fs.cpSync(path.join(ROOT,'.agents','skills'),skills,{recursive:true});
  const index = path.join(skills,'SKILL-INDEX.md'), original = fs.readFileSync(index,'utf8');
  const rel = '.agents/skills/drama-sharpen/SKILL.md', file = path.join(tmp,rel);
  const body = fs.readFileSync(file,'utf8');
  const version = body.match(/^  version: "([0-9.]+)"\r?$/mu)?.[1];
  assert.ok(version);
  const check = (extra={}) => auditReadTrace([{hits:[{p:rel,sha:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    lines:[1,2,4,5,6],...extra}]}],tmp);
  assert.deepEqual(check().skills,[{name:'drama-sharpen',version,lines:5}]);
  assert.equal(check({lines:[999999]}).ok,false);
  assert.equal(check({sha:'b'.repeat(64)}).ok,false);
  assert.equal(check({p:'伪造/'+rel}).ok,false);
  assert.equal(check({p:rel.replace('drama-sharpen','fake')}).ok,false);
  for (const fake of [body.replace('invocation: true','invocation: false'),body.replace('name: drama-sharpen','name: fake'),
    body.replace('  version:','    version:')]) {
    fs.writeFileSync(file,fake);
    assert.equal(check().ok,false);
  }
  fs.writeFileSync(file,body);
  for (const changed of [original.replace(/^.*\[drama-sharpen\].*$/mu,''), original.replace('drama-sharpen/SKILL.md) | '+version,'drama-sharpen/SKILL.md) | 9.9.9')]) {
    fs.writeFileSync(index,changed);
    assert.equal(check().ok,false);
  }
  fs.writeFileSync(index,original);
  fs.linkSync(file,path.join(tmp,'linked.md'));
  assert.equal(check().ok,false);
});

test('制作基线覆盖已暂存、未跟踪及改名删除，避坑池只准向待消化表尾追加六列',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-ctx-git-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:tmp,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q');
  const pit='工作室/避坑池.md',read=p=>fs.readFileSync(path.join(ROOT,p),'utf8');
  const put=(p,text)=>{fs.mkdirSync(path.dirname(path.join(tmp,p)),{recursive:true});fs.writeFileSync(path.join(tmp,p),text)};
  const src=read(pit).replaceAll('\r\n','\n');
  const anchor=/\n+---\n+## 二/u.exec(src)[0];
  const append=(s)=>src.replace(anchor,'\n'+s+anchor);
  const good='| 2026-12-12 | EP01 | 甲\\|乙 | 修复 | 2 | 待复核 |';
  put(pit,src);
  put('AGENTS.md','root');
  put('.agents/skills/abc/SKILL.md','skill');
  git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','base');
  const base=git('rev-parse','HEAD');
  const cli=(b=base)=>{
    const r=spawnSync(process.execPath,[path.join(ROOT,'工作室','源码','上下文审计.mjs'),'--制作基线',b],{cwd:tmp,encoding:'utf8',windowsHide:true});
    assert.match(r.stdout,/^\{/u,r.stderr);
    const report=JSON.parse(r.stdout);
    assert.equal(r.status,report.ok?0:1);return report;
  };
  assert.equal(cli().ok,true);
  assert.equal(cli('--help').ok,false);
  put('工作室/测试/普通.test.mjs','export {};');
  put(pit,append(good).replaceAll('\n','\r\n'));
  const r=cli(); assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.review.length,1);
  assert.doesNotMatch(JSON.stringify(r),/甲|乙/);
  for(const bad of [append(good.replace(' | 修复','')),append(good.replace(' | 2 |',' | 0 |')),append(good.replace(' | 修复 |',' |   |')),
    append(good.replace('甲','甲\n')),append(good.replace('\\|','|')),src+'\n'+good,
    src.replace('示例，勿删','例'),src.replace('复用瓶颈','变化'),src.replace('周期修剪','修改')]){
    put(pit,bad);assert.equal(cli().ok,false,bad.slice(-60));
  }
  put(pit,src);
  put(pit,append(good));git('add',pit);put(pit,src);
  assert.deepEqual(cli().review.map(s=>s.count),[2]);
  git('restore','--staged',pit);
  put('AGENTS.md','changed');git('add','AGENTS.md');
  put('工作室/资料来源/知识库/新主题.md','fake');
  git('mv','.agents/skills/abc/SKILL.md','普通文件.md');
  const a=cli();assert.equal(a.ok,false);
  for(const file of ['AGENTS.md','新主题.md','abc/SKILL.md'])assert.ok(a.issues.some(s=>s.includes(file)),file);
});

test('读取记录只认回传行和实际出包卡号，不能靠只扫目录、多次调用或同名荐卡误判', () => {
  const book='工作室/资料来源/知识库/01_编剧与片头.md';
  const audit = (...rows) => {
    const cli=spawnSync(process.execPath,[path.join(ROOT,'工作室','源码','上下文审计.mjs'),'--读取记录'],{
      cwd:ROOT,encoding:'utf8',input:rows.map(r=>JSON.stringify(r)).join('\n')
    });
    const report=JSON.parse(cli.stdout);
    assert.equal(cli.status,report.ok?0:1);
    return report;
  };
  const hit = (p,lines=[1]) => ({args:{file:p},hits:[{p,lines}],scanned:[p]});
  assert.equal(auditReadTrace([{hits:[],scanned:[book]}],ROOT).readCoverage,'实读未知');
  assert.equal(auditReadTrace([hit('README.md')]).readCoverage,'仅统计返回行，版本未核');
  const single = {结果:{命中知识卡:['卡 01'],备稿正文:'示例正文不回显'}};
  const ok = audit({hits:[],scanned:[book]},hit('README.md',[1,2]),hit('README.md',[1]),single,
    {推荐知识卡:['卡 01','卡 02'],命中知识卡:['卡 1']});
  assert.equal(ok.ok,true);
  assert.equal(ok.returnedLines,2);
  assert.equal(ok.returnedFiles,1);
  assert.deepEqual(ok.cards,[1]);
  assert.doesNotMatch(JSON.stringify(ok), /示例正文/);
  for (const bad of [hit(book),hit(book.replaceAll('/','\\')),hit('工作室/资料来源/知识库/冻结卡片库/赛道.md'),
    {命中知识卡:['卡 02']},{命中知识卡:['卡 01','卡 02']},{命中知识卡:'卡 02'},
    hit('文档.md',[0]),hit('文档.md',['3']),{unrelated:1}]){
    assert.equal(audit(single,bad).ok,false,JSON.stringify(bad));
  }
  assert.equal(audit().ok,false);
  assert.equal(audit(hit(book,[])).returnedFiles,0);
  assert.equal(audit({...hit(book), ...single}).ok,false);
  assert.equal(audit({...single, 命中知识卡:['卡 03']}).ok,false);
  assert.equal(audit({结果:{输出文件:'甲.md',目标章节:[1,2]}}).ok,true);
  assert.equal(audit({结果:{输出文件:'乙.md',剧本路径:'剧.md',场次拆解:[]}}).ok,true);
  assert.equal(audit({结果:{输出文件:'乙.md'}}).ok,false);
  assert.equal(audit({结果:{备镜包正文:'无卡',推荐知识卡:['卡 01','卡 02']}}).ok,true);
});

test('预算查询可在空目录运行，6000 B 的参考文件与资产模板走不同上限', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ctx-budget-'));
  try {
    const cli = spawnSync(process.execPath, [path.join(ROOT, '工作室', '源码', '上下文审计.mjs'), '--预算'], { cwd: tmp, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    const limits = JSON.parse(cli.stdout);
    assert.deepEqual([limits.refMaxBytes, limits.assetsMaxBytes], [6500, 5500]);
    assert.deepEqual(fs.readdirSync(tmp), []);
    for (const [dir, max] of [['references', limits.refMaxBytes], ['assets', limits.assetsMaxBytes]]) {
      const base = path.join(tmp, '.agents', 'skills', 'comic-studio', dir);
      fs.mkdirSync(base, { recursive: true });
      for (const length of [max, max + 1, 6000]) {
        fs.writeFileSync(path.join(base, length + '.md'), 'x'.repeat(length));
      }
    }
    const { issues } = auditContextGovernance(tmp, { includeProjects: false });
    const over = issues.filter(x => /^(?:reference 超限|asset 模板超限)/.test(x)).map(x => x.split('comic-studio/').at(-1)).sort();
    assert.deepEqual(over, ['assets/5501.md', 'assets/6000.md', 'references/6501.md']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('真实工作区通过上下文审计（含项目级 includeProjects:true）：整树≤55KB、单Skill≤6.5KB、AGENTS≤5KB、5大核心Skill、0断链与0重复规则', () => {
  const res = auditContextGovernance(ROOT, { includeProjects: true });
  assert.equal(res.ok, true, '审计失败:\n' + res.issues.join('\n'));
  assert.ok(res.totalBytes <= 55000, `总字节 ${res.totalBytes} 超过 55000`);
  const agentsBytes = fs.statSync(path.join(ROOT, 'AGENTS.md')).size;
  assert.ok(agentsBytes <= 5000, `AGENTS.md 字节 ${agentsBytes} 超过 5000`);
  assert.equal(res.brokenLinks.length, 0);
  assert.equal(res.duplicates.length, 0);
});

test('收尾 C6 核对 README 和 STATE 的完片声明，规划与剧本定稿不要求双母版', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'studio-ctx-c6-'));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const settings = path.join(tmp,'制作资料','剧情与设定'), final = path.join(tmp,'交付','定稿成片');
  for (const dir of [settings, final]) fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(tmp,'README.md'),'- 正剧第 5 集已完成\n- 第6集剧本定稿\n- 第7集预告已完成\n');
  fs.writeFileSync(path.join(settings,'STATE-001_状态.md'),
    '| 集 | 说明 |\n| --- | --- |\n| **新第 5 集 5.4.7** *(1080p 正式定稿)* | 已定稿 |\n| EP06 规划预填态 | 台词已完成 |\n');
  const audit = () => auditProjectAssetParity(tmp);
  assert.equal(audit().length,2);
  fs.writeFileSync(path.join(final,'第5集_纯净母版.mp4'),'clean');
  for (const file of ['第5集_预告字幕版.mp4','第50集_字幕版.mp4','EP05_无字幕版.mp4']) fs.writeFileSync(path.join(final,file),'wrong');
  assert.equal(audit().length,2);
  fs.writeFileSync(path.join(final,'第5集_字幕版.mp4'),'sub');
  assert.deepEqual(audit(),[]);
});

test('提示词策略.json 唯一真源、3份网页盲审提示词规范与 CLI 静态依赖树完整性', () => {
  assert.equal(DEFAULT_PROMPT_POLICY.创作提醒线, 4000);
  assert.equal(DEFAULT_PROMPT_POLICY.目标长度上限, 4500);
  assert.equal(DEFAULT_PROMPT_POLICY.本地长度上限, 5000);
  assert.equal(DEFAULT_PROMPT_POLICY.参考音频总长上限秒, 15.0);

  const webHelpers = ['漫剧剧本审校助手_提示词.md', '漫剧分镜质检助手_提示词.md', '漫剧成片初筛助手_提示词.md'];
  for (const fname of webHelpers) {
    const abs = path.join(ROOT, '工作室', '源码', '红队网页桥', 'prompts', fname);
    assert.equal(fs.existsSync(abs), true, `缺少网页盲审提示词: ${fname}`);
    const text = fs.readFileSync(abs, 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fm, `${fname} 缺少 frontmatter`);
    const descMatch = fm[1].match(/^description:\s*(.+)$/m);
    assert.ok(descMatch && descMatch[1].trim().length <= 1024, `${fname} description 超过 1024 字符`);
    assert.ok(fs.statSync(abs).size <= 5500, `${fname} 体积超限`);
  }

  // 从工作室入口递归校验全部相对静态导入文件均存在，且 --帮助 零报错启动
  const cliEntry = path.join(ROOT, '工作室', '入口', '工作室.mjs');
  const visited = new Set();
  const walkImports = (fileAbs) => {
    const norm = path.resolve(fileAbs);
    if (visited.has(norm)) return;
    visited.add(norm);
    assert.equal(fs.existsSync(norm), true, `静态导入文件不存在: ${norm}`);
    const src = fs.readFileSync(norm, 'utf8');
    for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      walkImports(path.resolve(path.dirname(norm), m[1]));
    }
  };
  walkImports(cliEntry);
  const helpRes = spawnSync(process.execPath, [cliEntry, '--帮助'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(helpRes.status, 0, helpRes.stderr);
});

test('上下文审计阻断未登记 Skill、超限文件、断链、重复规则与退役违规', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ctx-full-'));
  try {
    fs.cpSync(path.join(ROOT, '.agents'), path.join(tmp, '.agents'), { recursive: true });
    fs.cpSync(path.join(ROOT, '配置'), path.join(tmp, '配置'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '资料来源'), path.join(tmp, '工作室', '资料来源'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '示例'), path.join(tmp, '工作室', '示例'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '源码'), path.join(tmp, '工作室', '源码'), { recursive: true });
    fs.cpSync(path.join(ROOT, '工作室', '模板'), path.join(tmp, '工作室', '模板'), { recursive: true });
    if (fs.existsSync(path.join(ROOT, 'docs'))) {
      fs.cpSync(path.join(ROOT, 'docs'), path.join(tmp, 'docs'), { recursive: true });
    }
    fs.mkdirSync(path.join(tmp, '工作室', '入口'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, '工作室', '入口', '专项预检.mjs'), path.join(tmp, '工作室', '入口', '专项预检.mjs'));
    fs.mkdirSync(path.join(tmp, '工作室', '测试'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '工作室', '测试', '提示词预算.test.mjs'), '// stub\n');
    for (const dir of ['任务记录/历史归档', '项目/IP004/任务记录', '项目/IP004/制作资料/界面与特效']) {
      fs.mkdirSync(path.join(tmp, dir), { recursive: true });
    }
    for (const doc of [
      '任务记录/历史归档/工作室底座演进里程碑总账.md',
      '项目/IP004/制作资料/界面与特效/IP004_UI与HUD统一总库清单_v3.md',
      '项目/IP004/制作资料/IP004专属制作补充.md',
    ]) fs.writeFileSync(path.join(tmp, doc), '# stub\n');
    fs.writeFileSync(
      path.join(tmp, '项目/IP004/任务记录/IP004_前四集定稿与第五集冻结里程碑总账.md'),
      '# stub\n\n## 2026-11-23 至 11-26 主预告定版、UI 总库 v3 与首轮归并\n',
    );
    for (const rel of [
      'AGENTS.md', 'README.md', 'SCOPE.md', '工作室/制作工作流.md', '工作室/避坑池.md', '工作室/入口/使用.md',
      'studio-workbench/纸间剧场工作台.exe', 'studio-workbench/docs/Toonflow能力对照表.md',
    ]) {
      fs.cpSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    const stubNovelDir = path.join(tmp, '项目/IP004/来源/小说接入/NOVEL-ae5260e684eb815283f55aee5b520dbc0742be05be8c8a3d3af9969027a01b70/原稿');
    fs.mkdirSync(stubNovelDir, { recursive: true });
    fs.writeFileSync(path.join(stubNovelDir, '国运求生：唯有我能识别异界万物 - 罾阿牛.txt'), 'stub\n');
    const stubPlotDir = path.join(tmp, '项目/IP004/制作资料/剧情与设定');
    fs.mkdirSync(stubPlotDir, { recursive: true });
    fs.writeFileSync(path.join(stubPlotDir, 'PLOT-001_首季四篇剧情主线_1.0.0.md'), '# stub\n');
    fs.writeFileSync(path.join(stubPlotDir, 'PLOT-001_首季四篇剧情主线_2.0.0.md'), '# stub\n');
    fs.writeFileSync(path.join(tmp, '项目/IP004/README.md'), '# stub\n\n## 正剧单集时长与片头\n');

    const baseCheck = auditContextGovernance(tmp);
    assert.equal(baseCheck.ok, true, baseCheck.issues.join('\n'));

    // 1. 未在 SKILL-INDEX.md 登记的新 Skill 必须拦截（无需 openai.yaml）
    const rogueDir = path.join(tmp, '.agents', 'skills', 'unregistered-skill');
    fs.mkdirSync(rogueDir, { recursive: true });
    fs.writeFileSync(path.join(rogueDir, 'SKILL.md'), '---\nname: rogue\nversion: "1.0.0"\ndescription: test\n---\n# rogue\n');
    let r1 = auditContextGovernance(tmp);
    assert.equal(r1.ok, false);
    assert.ok(r1.issues.some(x => x.includes('unregistered-skill') && x.includes('未出现在 SKILL-INDEX.md')));
    fs.rmSync(rogueDir, { recursive: true, force: true });

    // 2. 单 reference > 6500 B、整树 > 55000 B 与 AGENTS.md 超限必须拦截
    const bigRef = path.join(tmp, '.agents', 'skills', 'comic-studio', 'references', '取材与规划.md');
    const origRef = fs.readFileSync(bigRef, 'utf8');
    fs.writeFileSync(bigRef, origRef + '\n' + '超限测试句。'.repeat(2600));
    let r2 = auditContextGovernance(tmp);
    assert.equal(r2.ok, false);
    assert.ok(r2.issues.some(x => x.includes('reference 超限')));
    assert.ok(r2.issues.some(x => x.includes('整树总量超限')));
    fs.writeFileSync(bigRef, origRef);

    const origAgents = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents + '\n' + '超限文本。'.repeat(500));
    let rAgents = auditContextGovernance(tmp);
    assert.equal(rAgents.ok, false);
    assert.ok(rAgents.issues.some(x => x.includes('AGENTS.md 超限')));
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents);

    // 3. 断链与跨文件重复规则（含 AGENTS.md <-> Skill）必须拦截
    const dupLine = '这是一条用于审计测试的跨文件完全重复长规则句，用于确认系统会拦截重复条款。';
    const prodSkill = path.join(tmp, '.agents', 'skills', 'comic-studio', 'SKILL.md');
    const reviewSkill = path.join(tmp, '.agents', 'skills', 'comic-media-review', 'SKILL.md');
    const origProd = fs.readFileSync(prodSkill, 'utf8');
    const origReview = fs.readFileSync(reviewSkill, 'utf8');
    fs.writeFileSync(prodSkill, origProd + '\n' + dupLine + '\n[坏链接](references/不存在的文件.md#缺锚点)\n');
    fs.writeFileSync(reviewSkill, origReview + '\n' + dupLine + '\n');
    let r3 = auditContextGovernance(tmp);
    assert.equal(r3.ok, false);
    assert.ok(r3.issues.some(x => x.includes('目标文件不存在')));
    assert.ok(r3.issues.some(x => x.includes('跨文件重复规则')));
    fs.writeFileSync(prodSkill, origProd);
    fs.writeFileSync(reviewSkill, origReview);

    const dupAgentsLine = '这是一条验证根规则与技能文件之间不能出现跨文件重复长句的测试条款。';
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents + '\n' + dupAgentsLine + '\n');
    fs.writeFileSync(reviewSkill, origReview + '\n' + dupAgentsLine + '\n');
    let r3b = auditContextGovernance(tmp);
    assert.equal(r3b.ok, false);
    assert.ok(r3b.issues.some(x => x.includes('AGENTS.md') && x.includes('跨文件重复规则')));
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), origAgents);
    fs.writeFileSync(reviewSkill, origReview);

    // 4. SKILL-INDEX.md 版本号与 SKILL.md 本体不一致及已退役 comic-production 回流必须拦截
    const mismatched = origProd.replace(/version:\s*["']?[^"'\r\n]+["']?/, 'version: "9.9.9"');
    fs.writeFileSync(prodSkill, mismatched);
    let r4 = auditContextGovernance(tmp);
    assert.equal(r4.ok, false);
    assert.ok(r4.issues.some(x => x.includes('comic-studio') && x.includes('版本号与本体不一致')));
    fs.writeFileSync(prodSkill, origProd);

    const retiredProdDir = path.join(tmp, '.agents', 'skills', 'comic-production');
    fs.mkdirSync(retiredProdDir, { recursive: true });
    fs.writeFileSync(path.join(retiredProdDir, 'SKILL.md'), '---\nname: comic-production\nversion: "2.0.0"\n---\n# old\n');
    let r4b = auditContextGovernance(tmp);
    assert.equal(r4b.ok, false);
    assert.ok(r4b.issues.some(x => x.includes('comic-production')));
    fs.rmSync(retiredProdDir, { recursive: true, force: true });

    // 5. 已清理过时空壳/合并碎文件回流与外部全局 Skill 隔离缺失必须拦截
    const retiredStub = path.join(tmp, '.agents', 'skills', 'comic-studio', 'references', 'GPT-6.2可视化剧本.md');
    fs.writeFileSync(retiredStub, '# stale\n');
    let r5 = auditContextGovernance(tmp);
    assert.equal(r5.ok, false);
    assert.ok(r5.issues.some(x => x.includes('GPT-6.2可视化剧本.md') && x.includes('回流')));
    fs.rmSync(retiredStub);

    const mergedStub = path.join(tmp, '.agents', 'skills', 'jimeng-video-prompts', 'references', '提示词预算表.md');
    fs.writeFileSync(mergedStub, '# merged\n');
    let r5b = auditContextGovernance(tmp);
    assert.equal(r5b.ok, false);
    assert.ok(r5b.issues.some(x => x.includes('提示词预算表.md') && x.includes('回流')));
    fs.rmSync(mergedStub);

    for (const relImgStub of ['角色服化道设计.md', '参考选择与阶段连续.md']) {
      const imgStub = path.join(tmp, '.agents', 'skills', 'comic-image-assets', 'references', relImgStub);
      fs.writeFileSync(imgStub, '# retired\n');
      const rImg = auditContextGovernance(tmp);
      assert.equal(rImg.ok, false);
      assert.ok(rImg.issues.some(x => x.includes(relImgStub) && x.includes('回流')));
      fs.rmSync(imgStub);
    }

    const idxPath = path.join(tmp, '.agents', 'skills', 'SKILL-INDEX.md');
    const origIdx = fs.readFileSync(idxPath, 'utf8');
    fs.writeFileSync(idxPath, origIdx.replace(/dreamina-canvas-cli/g, 'removed'));
    let r6 = auditContextGovernance(tmp);
    assert.equal(r6.ok, false);
    assert.ok(r6.issues.some(x => x.includes('外部全局多媒体 Skill')));
    fs.writeFileSync(idxPath, origIdx);

    // 6. 任务记录 > 10240 B 仍拦截，但历史记录内死链已豁免
    const bigRecord = path.join(tmp, '任务记录', '2026-12-01_超限记录测试.md');
    fs.writeFileSync(bigRecord, '# 超限测试\n' + '过程日志。'.repeat(1500));
    let r7 = auditContextGovernance(tmp);
    assert.equal(r7.ok, false);
    assert.ok(r7.issues.some(x => x.includes('任务记录超限') && x.includes('2026-12-01_超限记录测试.md')));
    fs.rmSync(bigRecord);

    const legacyBrokenRec = path.join(tmp, '任务记录', '2026-11-99_历史死链豁免.md');
    fs.writeFileSync(legacyBrokenRec, '# 历史记录\n[旧路径](已退役脚本/不存在.mjs)\n', 'utf8');
    let r7b = auditContextGovernance(tmp);
    assert.equal(r7b.ok, true, '任务记录历史死链应豁免:\n' + r7b.issues.join('\n'));
    fs.rmSync(legacyBrokenRec);

    // 7. 代码块内伪链接放行，现役 docs 断链拦截，file:/// 与 %20 编码正常解析
    const activeDoc = path.join(tmp, 'docs', '_link_parse_test.md');
    const targetDoc = path.join(tmp, 'docs', '带空格 文档.md');
    fs.mkdirSync(path.dirname(targetDoc), { recursive: true });
    fs.writeFileSync(targetDoc, '# 标题\n## 目标小节\n内容。\n', 'utf8');
    const fileUrl = `file:///${tmp.replace(/\\/g, '/')}/docs/%E5%B8%A6%E7%A9%BA%E6%A0%BC%20%E6%96%87%E6%A1%A3.md#L1-L3`;
    fs.writeFileSync(
      activeDoc,
      [
        '# 链接解析验证',
        `[有效带空格链接](${fileUrl})`,
        '```markdown',
        '[代码块伪链接](不存在的路径/fake.md)',
        '```',
      ].join('\n'),
      'utf8',
    );
    let r8 = auditContextGovernance(tmp);
    assert.equal(r8.ok, true, r8.issues.join('\n'));

    fs.writeFileSync(activeDoc, '# 链接解析验证\n[坏链接](不存在的记录引用.md)\n', 'utf8');
    let r9 = auditContextGovernance(tmp);
    assert.equal(r9.ok, false);
    assert.ok(r9.issues.some(x => x.includes('目标文件不存在') && x.includes('不存在的记录引用.md')));
    fs.rmSync(activeDoc);
    fs.rmSync(targetDoc);

    // 7b. #L 行号锚点范围校验（覆盖 .md 与 .mjs 目标文件：合法范围放行，越界、0行与逆序拦截）
    const lineCheckDoc = path.join(tmp, 'docs', '_line_anchor_test.md');
    const threeLineTarget = path.join(tmp, 'docs', '_three_lines.md');
    const twoLineMjs = path.join(tmp, '工作室', '源码', '_two_lines.mjs');
    fs.writeFileSync(threeLineTarget, '# 一\n二\n三\n', 'utf8');
    fs.writeFileSync(twoLineMjs, 'export const a = 1;\nexport const b = 2;\n', 'utf8');
    fs.writeFileSync(
      lineCheckDoc,
      '# 行号测试\n[合法md](_three_lines.md#L1-L3)\n[合法mjs](../工作室/源码/_two_lines.mjs#L2)\n',
      'utf8',
    );
    assert.equal(auditContextGovernance(tmp).ok, true, '合法行号范围应通过');
    for (const badAnchor of ['_three_lines.md#L1-L4', '_three_lines.md#L0', '_three_lines.md#L3-L2', '../工作室/源码/_two_lines.mjs#L1-L9']) {
      fs.writeFileSync(lineCheckDoc, `# 行号越界测试\n[越界](${badAnchor})\n`, 'utf8');
      const rBadLine = auditContextGovernance(tmp);
      assert.equal(rBadLine.ok, false, `${badAnchor} 应被拦截`);
      assert.ok(rBadLine.issues.some(x => x.includes('目标行号锚点失效') && x.includes(badAnchor)), badAnchor);
    }
    fs.rmSync(lineCheckDoc, { force: true });
    fs.rmSync(threeLineTarget, { force: true });
    fs.rmSync(twoLineMjs, { force: true });

    // 8. C7: 项目/*/任务记录/*.md 超限拦截，历史归档/ 子目录豁免
    const projBigRec = path.join(tmp, '项目', 'IP004', '任务记录', '2026-12-02_项目超限测试.md');
    const projArchDir = path.join(tmp, '项目', 'IP004', '任务记录', '历史归档');
    fs.mkdirSync(projArchDir, { recursive: true });
    const projArchBig = path.join(projArchDir, '2026-11-01_归档大文件.md');
    fs.writeFileSync(projArchBig, '# 历史归档\n' + '归档文本。'.repeat(1800), 'utf8');
    assert.equal(auditContextGovernance(tmp).ok, true, '项目历史归档目录大文件应豁免');
    fs.writeFileSync(projBigRec, '# 项目超限\n' + '过程日志。'.repeat(1800), 'utf8');
    let r10 = auditContextGovernance(tmp);
    assert.equal(r10.ok, false);
    assert.ok(r10.issues.some(x => x.includes('任务记录超限') && x.includes('项目/IP004/任务记录/2026-12-02_项目超限测试.md')));
    fs.rmSync(projBigRec);
    fs.rmSync(projArchBig);

    // 9. P0-5: 配置/*.md 纳入链接校验（含 file:///F:/纸间剧场Studio/... 映射回当前 rootDir）
    const cfgTestPath = path.join(tmp, '配置', '_test_route.md');
    fs.writeFileSync(
      cfgTestPath,
      '# 路由测试\n[有效映射](file:///F:/纸间剧场Studio/工作室/源码/上下文审计.mjs)\n',
      'utf8',
    );
    assert.equal(auditContextGovernance(tmp).ok, true, 'file:///F:/纸间剧场Studio/... 应映射到当前 rootDir 并通过');
    fs.writeFileSync(
      cfgTestPath,
      '# 路由测试\n[坏映射](file:///F:/纸间剧场Studio/工作室/源码/不存在的桥接脚本.mjs)\n',
      'utf8',
    );
    let r11 = auditContextGovernance(tmp);
    assert.equal(r11.ok, false);
    assert.ok(r11.issues.some(x => x.includes('配置/_test_route.md') && x.includes('不存在的桥接脚本.mjs')));
    fs.rmSync(cfgTestPath, { force: true });

    // 10. 关键规则自洽守卫与漏扫文档（避坑池/多项目目录）断链拦截
    const routingPath = path.join(tmp, '配置', '模型路由策略.md');
    const origRouting = fs.readFileSync(routingPath, 'utf8');
    fs.writeFileSync(routingPath, origRouting.replace('Gemini 4 Neon / Carbon', 'Gemini 4 Neon / Carbon / Hydrogen'), 'utf8');
    let rConflict = auditContextGovernance(tmp);
    assert.equal(rConflict.ok, false);
    assert.ok(rConflict.issues.some(x => x.includes('模型路由策略.md 规则自相矛盾')));
    fs.writeFileSync(routingPath, origRouting, 'utf8');

    const pitfallPath = path.join(tmp, '工作室', '避坑池.md');
    const origPitfall = fs.readFileSync(pitfallPath, 'utf8');
    fs.writeFileSync(pitfallPath, origPitfall + '\n[断链测试](不存在的避坑文件.md)\n', 'utf8');
    let rPitfall = auditContextGovernance(tmp);
    assert.equal(rPitfall.ok, false);
    assert.ok(rPitfall.issues.some(x => x.includes('工作室/避坑池.md -> 不存在的避坑文件.md')));
    fs.writeFileSync(pitfallPath, origPitfall, 'utf8');

    const pj2Dir = path.join(tmp, '项目', 'PJ002');
    fs.mkdirSync(pj2Dir, { recursive: true });
    fs.writeFileSync(path.join(pj2Dir, 'README.md'), '# PJ002\n[缺件](不存在的设定.md)\n', 'utf8');
    let rPj2 = auditContextGovernance(tmp);
    assert.equal(rPj2.ok, false);
    assert.ok(rPj2.issues.some(x => x.includes('项目/PJ002/README.md -> 不存在的设定.md')));
    fs.rmSync(pj2Dir, { recursive: true, force: true });

    // 10b. Toonflow 媒体目录 00 预览漏挂与活动说明卡旧 OpenFilm 工程残留拦截
    const tfTestDir = path.join(tmp, '项目', 'IP004', '生产过程', '制作准备', '2026-11-21_Toonflow整理副本');
    const ofRoot = path.join(tmp, '项目', 'IP004', '交付', 'OpenFilm工程');
    fs.mkdirSync(path.join(ofRoot, 'IP004_正剧第1集_1080p定稿工程'), { recursive: true });
    fs.mkdirSync(path.join(ofRoot, 'IP004_正剧第2集_1080p定稿工程'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, 'assets', 'card-1'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, 'assets', 'card-arch'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, '已完结画布'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, '01_成片', '定稿成片'), { recursive: true });
    fs.mkdirSync(path.join(tfTestDir, '回片审看_EP1'), { recursive: true });
    fs.writeFileSync(path.join(tfTestDir, '01_成片', '定稿成片', 'EP01_master.mp4'), 'stub-master');
    fs.writeFileSync(path.join(tfTestDir, '回片审看_EP1', 'clip1.mp4'), 'stub-mp4');
    fs.writeFileSync(
      path.join(tfTestDir, 'assets', 'card-1', 'content.md'),
      '定稿工程位于 `项目/IP004/交付/OpenFilm工程/IP004_正剧第{1,2}集_1080p定稿工程/`。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tfTestDir, 'assets', 'card-arch', 'content.md'),
      '历史工程 `OpenFilm工程/IP004_历史已删工程/film.html`。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tfTestDir, '已完结画布', '41 历史画布.json'),
      JSON.stringify({ toonflowCanvas: true, nodes: [{ id: 'a1', data: { textPath: 'assets/card-arch/content.md' } }], edges: [] }),
      'utf8',
    );
    const ep1PreviewPath = path.join(tfTestDir, '回片审看_EP1', '00 EP1回片预览.json');
    fs.writeFileSync(
      ep1PreviewPath,
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          { id: 't1', data: { textPath: 'assets/card-1/content.md' } },
          { id: 'v1', data: { outputs: { video: { value: { url: '回片审看_EP1/clip1.mp4' } } } } },
        ],
        edges: [],
      }),
      'utf8',
    );
    let rTfOk = auditContextGovernance(tmp);
    assert.equal(rTfOk.ok, true, '完整挂载且花括号工程均存在时应通过:\n' + rTfOk.issues.join('\n'));

    // 漏挂新回片拦截
    fs.writeFileSync(path.join(tfTestDir, '回片审看_EP1', 'clip2_unmounted.mp4'), 'stub-mp4');
    let rTfUnmounted = auditContextGovernance(tmp);
    assert.equal(rTfUnmounted.ok, false);
    assert.ok(rTfUnmounted.issues.some(x => x.includes('未挂载到目录 00 预览画布') && x.includes('clip2_unmounted.mp4')));
    fs.rmSync(path.join(tfTestDir, '回片审看_EP1', 'clip2_unmounted.mp4'));

    // 缺少 00*.json 预览画布拦截 + 多层嵌套声音子目录（04_声音/.../精选成品/）漏挂拦截与 刷新画布预览 自动补全闭环
    const nestedVoiceDir = path.join(tfTestDir, '04_声音', '14_Breeze_EP9_1.1.0补音与公播弹幕', '精选成品');
    fs.mkdirSync(nestedVoiceDir, { recursive: true });
    fs.writeFileSync(path.join(nestedVoiceDir, 'dm1_piaozaijian.wav'), 'stub-wav-1');
    let rTfNoPrev = auditContextGovernance(tmp);
    assert.equal(rTfNoPrev.ok, false);
    assert.ok(rTfNoPrev.issues.some(x => x.includes('缺少 00*.json 预览画布') && x.includes('精选成品')));
    刷新画布预览({ id: 'IP004', dir: path.join(tmp, '项目', 'IP004') }, { 工作区: tfTestDir });
    assert.equal(auditContextGovernance(tmp).ok, true, '刷新画布预览后嵌套声音子目录应通过');
    fs.writeFileSync(path.join(nestedVoiceDir, 'dm1_piaozaijian_v2.wav'), 'stub-wav-2');
    let rTfVoiceV2Miss = auditContextGovernance(tmp);
    assert.equal(rTfVoiceV2Miss.ok, false, '新增嵌套 wav 未刷预览必须检出');
    assert.ok(rTfVoiceV2Miss.issues.some(x => x.includes('dm1_piaozaijian_v2.wav')));
    const memSnapRel = '生产过程/制作准备/_mem_preview_snap.json';
    fs.copyFileSync(path.join(nestedVoiceDir, '00 预览.json'), path.join(tmp, '项目', 'IP004', memSnapRel));
    刷新画布预览(
      { id: 'IP004', dir: path.join(tmp, '项目', 'IP004') },
      { 工作区: tfTestDir, 目录: '04_声音/14_Breeze_EP9_1.1.0补音与公播弹幕/精选成品', 内存画布: memSnapRel },
    );
    fs.rmSync(path.join(tmp, '项目', 'IP004', memSnapRel), { force: true });
    assert.equal(auditContextGovernance(tmp).ok, true, '带内存画布快照二次刷新预览后新增嵌套 wav 应补挂通过');
    fs.rmSync(path.join(tfTestDir, '04_声音'), { recursive: true, force: true });

    // 活动说明卡残留已删除 OpenFilm 工程拦截（含代码块内残留）、缺失 textPath、缺失挂载 url 与损坏 JSON 拦截
    fs.writeFileSync(
      path.join(tfTestDir, 'assets', 'card-1', 'content.md'),
      '```text\nOpenFilm工程/IP004_正剧第1集_3.1.13旧试剪/film.html\n```\n',
      'utf8',
    );
    let rTfStaleOf = auditContextGovernance(tmp);
    assert.equal(rTfStaleOf.ok, false);
    assert.ok(rTfStaleOf.issues.some(x => x.includes('不存在的 OpenFilm 工程') && x.includes('3.1.13旧试剪')));
    fs.writeFileSync(path.join(tfTestDir, 'assets', 'card-1', 'content.md'), '# ok\n', 'utf8');

    // 缺失 textPath 与缺失节点挂载 url 拦截
    const brokenCanvas = path.join(tfTestDir, '11 测试活动画布.json');
    fs.writeFileSync(
      brokenCanvas,
      JSON.stringify({
        toonflowCanvas: true,
        nodes: [
          { id: 'bt1', data: { textPath: 'assets/missing-card/content.md' } },
          { id: 'bi1', data: { outputs: { image: { value: { url: '视觉参考/不存在的图.png' } } } } },
        ],
        edges: [],
      }),
      'utf8',
    );
    let rTfBrokenNodes = auditContextGovernance(tmp);
    assert.equal(rTfBrokenNodes.ok, false);
    assert.ok(rTfBrokenNodes.issues.some(x => x.includes('文本节点缺失') && x.includes('missing-card')));
    assert.ok(rTfBrokenNodes.issues.some(x => x.includes('挂载文件缺失') && x.includes('不存在的图.png')));

    // 损坏 JSON 语法拦截
    fs.writeFileSync(brokenCanvas, '{ broken json', 'utf8');
    let rTfBadJson = auditContextGovernance(tmp);
    assert.equal(rTfBadJson.ok, false);
    assert.ok(rTfBadJson.issues.some(x => x.includes('JSON 文件语法损坏')));

    fs.rmSync(path.join(tmp, '项目', 'IP004', '生产过程'), { recursive: true, force: true });
    fs.rmSync(path.join(tmp, '项目', 'IP004', '交付'), { recursive: true, force: true });

    // 10c. NEW-01：现役 *_1.0.0.md 剧本/分镜稿纳入断链扫描，仅 历史归档/ 豁免
    const scriptDir = path.join(tmp, '项目', 'IP004', '制作资料', '剧本', '第9集');
    fs.mkdirSync(path.join(scriptDir, '历史归档'), { recursive: true });
    fs.writeFileSync(path.join(scriptDir, '新第9集_导演分镜表_1.0.0.md'), '# 分镜\n[缺图](不存在的关键帧.png)\n', 'utf8');
    fs.writeFileSync(path.join(scriptDir, '历史归档', '旧稿_2.0.0.md'), '# 旧稿\n[旧链](早已清退.md)\n', 'utf8');
    let rScript = auditContextGovernance(tmp);
    assert.ok(rScript.issues.some(x => x.includes('新第9集_导演分镜表_1.0.0.md') && x.includes('不存在的关键帧.png')), '*_1.0.0.md 断链必须检出');
    assert.ok(!rScript.issues.some(x => x.includes('早已清退.md')), '历史归档/ 内旧稿应豁免');
    fs.rmSync(scriptDir, { recursive: true, force: true });

    // 10c2. 界面与特效 / 预告 / 文档 / OpenFilm工程 说明文档纳入自动断链扫描
    for (const [subRel, fname, deadRef] of [
      ['制作资料/界面与特效', 'UI测试.md', '不存在的UI画布.json'],
      ['制作资料/预告', '预告说明.md', '不存在的旧工程/film.html'],
      ['文档', '索引测试.md', '已清退索引目标.md'],
      ['交付/OpenFilm工程/某工程', '00_使用说明.md', '不存在的源码.mjs'],
    ]) {
      const subDir = path.join(tmp, '项目', 'IP004', ...subRel.split('/'));
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, fname), `# 测试\n[断链](${deadRef})\n`, 'utf8');
      const rSub = auditContextGovernance(tmp);
      assert.ok(rSub.issues.some(x => x.includes(fname) && x.includes(deadRef)), `${subRel}/${fname} 断链必须检出`);
      fs.rmSync(path.join(subDir, fname), { force: true });
    }
    fs.rmSync(path.join(tmp, '项目', 'IP004', '交付'), { recursive: true, force: true });

    // 10d. 嵌套 AGENTS.md 拦截，且外部参考仓库目录 .ref_repos/ 应安全跳过
    const refRepoDir = path.join(tmp, '.ref_repos', 'external-demo');
    fs.mkdirSync(refRepoDir, { recursive: true });
    fs.writeFileSync(path.join(refRepoDir, 'AGENTS.md'), '# external ref repo\n', 'utf8');
    let rRefSkip = auditContextGovernance(tmp);
    assert.equal(rRefSkip.ok, true, '.ref_repos 外部参考仓库的 AGENTS.md 应豁免:\n' + rRefSkip.issues.join('\n'));
    fs.rmSync(path.join(tmp, '.ref_repos'), { recursive: true, force: true });

    const nestedAgentsDir = path.join(tmp, '项目', 'IP004', '生产过程', '某工作区');
    fs.mkdirSync(nestedAgentsDir, { recursive: true });
    fs.writeFileSync(path.join(nestedAgentsDir, 'AGENTS.md'), '# 嵌套规则\n', 'utf8');
    let rNested = auditContextGovernance(tmp);
    assert.equal(rNested.ok, false);
    assert.ok(rNested.issues.some(x => x.includes('嵌套 AGENTS.md') && x.includes('某工作区/AGENTS.md')));
    fs.rmSync(path.join(tmp, '项目', 'IP004', '生产过程'), { recursive: true, force: true });

    // 10e. DOC-17：网页盲审提示词阈值与 提示词策略.json 脱节、残留旧三档预算或 docs/ 残留伪 *_SKILL.md 必须拦截
    const shotHelper = path.join(tmp, '工作室', '源码', '红队网页桥', 'prompts', '漫剧分镜质检助手_提示词.md');
    const origShotHelper = fs.readFileSync(shotHelper, 'utf8');
    fs.writeFileSync(shotHelper, origShotHelper.replace(/1,?600/gu, '1,700') + '\n旧档推荐 1800 字。\n', 'utf8');
    let rHelper = auditContextGovernance(tmp);
    assert.equal(rHelper.ok, false);
    assert.ok(rHelper.issues.some(x => x.includes('漫剧分镜质检助手_提示词.md') && x.includes('1600')));
    assert.ok(rHelper.issues.some(x => x.includes('已废止的旧提示词预算口径')));
    fs.writeFileSync(shotHelper, origShotHelper, 'utf8');
    const scriptHelper = path.join(tmp, '工作室', '源码', '红队网页桥', 'prompts', '漫剧剧本审校助手_提示词.md');
    const origScriptHelper = fs.readFileSync(scriptHelper, 'utf8');
    fs.writeFileSync(scriptHelper, origScriptHelper.replace(/7\.5/gu, '8.5'), 'utf8');
    let rHelper2 = auditContextGovernance(tmp);
    assert.ok(rHelper2.issues.some(x => x.includes('漫剧剧本审校助手_提示词.md') && x.includes('7.5')));
    fs.writeFileSync(scriptHelper, origScriptHelper, 'utf8');
    const staleDocsSkill = path.join(tmp, 'docs', '漫剧剧本审校助手_SKILL.md');
    fs.writeFileSync(staleDocsSkill, '# stale\n', 'utf8');
    let rHelper3 = auditContextGovernance(tmp);
    assert.equal(rHelper3.ok, false);
    assert.ok(rHelper3.issues.some(x => x.includes('严禁在 docs/ 下残留伪 *_SKILL.md')));
    fs.rmSync(staleDocsSkill, { force: true });

    // 10f. 本地正文只引策略，独立网页端仍核阈值。
    const checklistPath = path.join(tmp, '.agents', 'skills', 'jimeng-video-prompts', 'references', '改稿与送前核对.md');
    const origChecklist = fs.readFileSync(checklistPath, 'utf8');
    fs.writeFileSync(checklistPath, origChecklist.replace('配置/提示词策略.json','配置/失效.json'), 'utf8');
    let rChecklist = auditContextGovernance(tmp);
    assert.ok(rChecklist.issues.some(x => x.includes('改稿与送前核对.md') && x.includes('唯一')));
    fs.writeFileSync(checklistPath, origChecklist, 'utf8');

    const studioSkillPath = path.join(tmp, '.agents', 'skills', 'comic-studio', 'SKILL.md');
    const origStudioSkill = fs.readFileSync(studioSkillPath, 'utf8');
    fs.writeFileSync(studioSkillPath, origStudioSkill+'\n画内开口 ≤ 28 字\n','utf8');
    const rStudioSkill = auditContextGovernance(tmp);
    assert.ok(rStudioSkill.issues.some(x => x.includes('comic-studio/SKILL.md') && x.includes('重复维护')));
    fs.writeFileSync(studioSkillPath, origStudioSkill, 'utf8');

    // 10g. 复盘回归：角色卡中少一层 ../ 解析落入 项目/工作室/... 必须拦截，不得被误判为未检出项目而静默放行
    const roleDir = path.join(tmp, '项目', 'IP004', '制作资料', '剧情与设定', '角色');
    fs.mkdirSync(roleDir, { recursive: true });
    const badRoleCard = path.join(roleDir, '99_断链回归测试.md');
    fs.writeFileSync(
      badRoleCard,
      '# 测试角色卡\n[少一层路径](../../../../工作室/资料来源/电影视听分册/03_环境搏杀与重物奇观.md)\n',
      'utf8',
    );
    const rBadRole = auditContextGovernance(tmp);
    assert.equal(rBadRole.ok, false, '角色卡少一层 ../ 落入 项目/工作室/... 必须被断链拦截');
    assert.ok(rBadRole.issues.some(x => x.includes('目标文件不存在') && x.includes('99_断链回归测试.md')));
    fs.rmSync(badRoleCard);

    // 11. P0-5: 干净检出态（删除未跟踪目录 任务记录/ 项目/ 素材库/）应豁免未跟踪目录断链
    for (const ignoredDir of ['任务记录', '项目', '素材库']) {
      fs.rmSync(path.join(tmp, ignoredDir), { recursive: true, force: true });
    }
    let r12 = auditContextGovernance(tmp);
    assert.equal(r12.ok, true, '干净检出态应通过上下文审计:\n' + r12.issues.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('嵌套规则仅豁免仓根 .scratch，业务子目录同名和相似前缀仍拦截', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-nested-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const governed = ['项目/示例/.scratch', '工作室/源码', '.scratch-copy'];
  for (const dir of ['.scratch/vendor/core', '.ref_repos/vendor', ...governed]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'AGENTS.md'), '# 测试规则\n');
  }
  assert.deepEqual(findNestedAgentsFiles(root), governed.map(dir => dir + '/AGENTS.md').sort());
});
