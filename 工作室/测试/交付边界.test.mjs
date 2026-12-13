import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { 写入派生文稿 } from '../源码/存储.mjs';
import { checkReviewProxyFile } from '../源码/OpenFilm体检.mjs';

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('审片代理按精确文件编号判断，独立文件放行，真实硬链接拒绝', t => {
  const dir = scratch(t);
  const [master, proxy, alias] = ['master','proxy','alias'].map(n => path.join(dir, n + '.mp4'));
  fs.writeFileSync(master, 'abc');
  fs.writeFileSync(proxy, 'abc');
  fs.linkSync(master, alias);
  assert.throws(() => checkReviewProxyFile(alias, [master]), /独立于成片/u);
  assert.throws(() => checkReviewProxyFile(master, [master]), /独立于成片/u);
  const a = 2n ** 57n + 1n, b = a + 1n;
  assert.equal(Number(a), Number(b));
  for (const method of ['lstatSync','statSync']) {
    const original = fs[method];
    t.mock.method(fs, method, (name, opts) => {
      const stat = original(name, opts);
      if (name === master || name === proxy || name === alias) {
        const id = name === proxy ? b : a;
        stat.ino = opts?.bigint ? id : Number(id);
      }
      return stat;
    });
  }
  assert.equal(checkReviewProxyFile(proxy, [master]), 3);
  assert.throws(() => checkReviewProxyFile(alias, [proxy, master]), /独立于成片/u);
});

test('专项预检按行隔离三类制片表，示例往返，错表失败，不落盘', t => {
  const cwd = scratch(t);
  const cli = fileURLToPath(new URL('../入口/专项预检.mjs', import.meta.url));
  const run = (args, input = '') => spawnSync(process.execPath, [cli, ...args], { input, cwd, encoding:'utf8', windowsHide:true });
  const list = ['导演表', '声线表', '制片成本'].map(role => {
    const r = run(['--格式', role]);
    assert.equal(r.status, 0, r.stderr);
    const sample = JSON.parse(r.stdout);
    assert.equal(sample.专项, role);
    return sample;
  });
  const rows = list.flatMap(sample => [{ ...sample, id: '坏-' + sample.id, markdown:'未公开原文XYZ' }, sample]);
  const result = run([], rows.map(row => JSON.stringify(row)).join('\n'));
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /未公开原文XYZ/u);
  const results = result.stdout.trim().split(/\r?\n/u).map(line => JSON.parse(line));
  assert.equal(results.length, rows.length);
  results.forEach((r, i) => {
    assert.equal(r.id, rows[i].id);
    assert.equal(r.状态, i % 2 ? 'prechecked' : 'blocked', JSON.stringify(r));
  });
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('派生文稿首次创建独占，复写核对首行与链接，不能覆写其他原件',t=>{
  const root=scratch(t),dst=path.join(root,'稿','核验.md'),heading='# PJ901 编剧精准备稿包｜第 1 章\n\n- **目标章节**：第 1 章（共 1 章）\n- **衔接上集**：最新现行状态';
  const write=s=>写入派生文稿(dst,heading+'\n'+s);
  write('长文'.repeat(500));
  write('短文');
  assert.equal(fs.readFileSync(dst,'utf8'),heading+'\n短文');
  const alias=path.join(root,'链接.md');
  fs.linkSync(dst,alias);
  assert.throws(()=>write('错'),/覆盖/u);
  assert.equal(fs.readFileSync(alias,'utf8'),heading+'\n短文');
  fs.unlinkSync(alias);
  assert.throws(()=>写入派生文稿(dst,'# PJ901 备稿包旧剧本\n正文'),/覆盖/u);
  const wav=path.join(root,'母版.wav');
  fs.writeFileSync(wav,heading+'\n同名');
  assert.throws(()=>写入派生文稿(wav,heading+'\n报告'),/覆盖/u);
  const stat=fs.lstatSync,orig=fs.readFileSync(dst);
  t.mock.method(fs,'lstatSync',(p,opts)=>{
    const result=stat(p,opts);
    if(p===dst)result.ino+=opts?.bigint ? 1n : 1;
    return result;
  });
  assert.throws(()=>write('错'),/覆盖/u);
  assert.deepEqual(fs.readFileSync(dst),orig);
});

test('即使标题或首项相同也不能拿人工笔记当报告复写',t=>{
  const root=scratch(t), file=path.join(root,'核验.md'),title='# PJ315 多平台成片发布核验单\n\n';
  const report=title+'- **核验时间**：2026-12-13\n- **核验结论**：候选\n';
  for(const body of ['随手记，勿覆盖','- **核验时间**：昨天\n随手记','- **核验时间**：今天\n- **核验结论待确认**：请复核']){
    const draft=title+body;
    fs.writeFileSync(file,draft);
    assert.throws(()=>写入派生文稿(file,report),/覆盖/u);
    assert.equal(fs.readFileSync(file,'utf8'),draft);
  }
  fs.writeFileSync(file,'\uFEFF'+report.replaceAll('\n','\r\n'));
  const bom=fs.readFileSync(file);
  写入派生文稿(file,report);
  assert.deepEqual(fs.readFileSync(file),bom);
  写入派生文稿(file,report.replace('候选','通过'));
  assert.equal(fs.readFileSync(file,'utf8'),report.replace('候选','通过'));
});

test('派生文稿首次写入前拒绝媒体和数据库等非文本后缀，不创建空目录',t=>{
  const root=scratch(t), dir=path.join(root,'空目录');
  for(const name of ['片段.MP4','工程.json','项目数据库.sqlite','素材.md.wav','无扩展名']){
    assert.throws(()=>写入派生文稿(path.join(dir,name),'# 核验单\n'),/输出/u);
  }
  assert.equal(fs.existsSync(dir),false);
  for(const name of ['报告.MD','报告.txt','报告.markdown']){
    写入派生文稿(path.join(dir,name),'# 核验单\n');
    assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),'# 核验单\n');
  }
});

const reportHeader='# PJ315 多平台成片发布核验单\n\n- **核验时间**：今天\n- **核验结论**：候选\n';

test('派生稿全字节校验，沿用完整表头、追加批注、替换同长正文都不得覆盖',t=>{
  const dir=scratch(t);
  const base=reportHeader+'第 1 镜\n';
  for (const [i,manual] of [base+'导演批注：别动',base.replace('第 1','第 9'),base.replace('**：候选','**草案：候选'),base.trimEnd()].entries()) {
    const p=path.join(dir,'稿'+i+'.md');
    写入派生文稿(p,base);
    fs.writeFileSync(p,manual);
    assert.throws(()=>写入派生文稿(p,base+'更新'),/覆盖/u);
    assert.equal(fs.readFileSync(p,'utf8'),manual);
  }
});

test('无凭据旧稿即便表头相同也拒绝覆盖，只有内容相同才可无损接管',t=>{
  const p=path.join(scratch(t),'核验.md'),s=reportHeader+'自留版本\n';
  fs.writeFileSync(p,s);
  assert.throws(()=>写入派生文稿(p,reportHeader+'新稿'),/覆盖/u);
  assert.equal(fs.readFileSync(p,'utf8'),s);
  写入派生文稿(p,s);
  写入派生文稿(p,reportHeader+'新稿');
  assert.equal(fs.readFileSync(p,'utf8'),reportHeader+'新稿');
});

test('派生稿写入中断不会截断旧稿，恢复后能再次导出',t=>{
  const dir=scratch(t),p=path.join(dir,'核验.md'),s=reportHeader+'初版';
  写入派生文稿(p,s);
  const write=fs.writeFileSync;
  const injected=t.mock.method(fs,'writeFileSync',function(file,data,opts){
    if(String(data).includes('更新甲')){
      write(file,Buffer.from("截断"),opts);
      throw Error('模拟写满');
    }
    return write(file,data,opts);
  });
  assert.throws(()=>写入派生文稿(p,reportHeader+'更新甲'),/模拟写满/u);
  assert.equal(fs.readFileSync(p,'utf8'),s);
  injected.mock.restore();
  写入派生文稿(p,reportHeader+'更新乙');
  assert.equal(fs.readFileSync(p,'utf8'),reportHeader+'更新乙');
});

test('派生稿发布前再次比对，写入期间出现手改或抢先新建的原稿要保留',t=>{
  const dir=scratch(t),p=path.join(dir,'核验.md'),blank=path.join(dir,'另一份.md'),s=reportHeader+'初版';
  写入派生文稿(p,s);
  const write=fs.writeFileSync;
  for(const target of [p,blank]){
    const injected=t.mock.method(fs,'writeFileSync',(file,data,opts)=>{
      write(file,data,opts);
      if(String(data).includes('更新甲'))write(target,s+'手改');
    });
    assert.throws(()=>写入派生文稿(target,reportHeader+'更新甲'));
    injected.mock.restore();
    assert.equal(fs.readFileSync(target,'utf8'),s+'手改');
  }
});

test('派生稿中断在最终发布时，源稿不变且重试可用，不残留暂存目录',t=>{
  const dir=scratch(t),p=path.join(dir,'核验.md'),s=reportHeader+'旧内容';
  写入派生文稿(p,s);
  const link=fs.linkSync;
  const blocked=t.mock.method(fs,'linkSync',(source,target)=>{
    if(target===p&&path.basename(source)==='doc')throw Error('模拟发布失败');
    return link(source,target);
  });
  assert.throws(()=>写入派生文稿(p,reportHeader+'更新一'),/模拟发布失败/);
  blocked.mock.restore();
  assert.equal(fs.readFileSync(p,'utf8'),s);
  assert.equal(fs.readdirSync(dir).length,2);
  写入派生文稿(p,reportHeader+'更新二');
  assert.equal(fs.readFileSync(p,'utf8'),reportHeader+'更新二');
});

test('派生稿拒绝被替换、借用或硬链接的凭据，目标不变',t=>{
  const dir=scratch(t), p=path.join(dir,'核验.md'),s=reportHeader+'同一份';
  写入派生文稿(p,s);
  const stamp=path.join(dir,fs.readdirSync(dir).find(n=>n.endsWith('.sha256')));
  const before=fs.readFileSync(stamp);
  assert.ok(!before.toString().includes('核验'));
  const write=()=>写入派生文稿(p,reportHeader+'更新');
  const other=path.join(dir,'另一份.md');
  写入派生文稿(other,s);
  const alias=path.join(dir,'硬链接');
  fs.linkSync(stamp,alias);
  assert.throws(write,/覆盖/);
  fs.unlinkSync(alias);
  fs.copyFileSync(path.join(dir,fs.readdirSync(dir).find(n=>n.endsWith('.sha256')&&n!==path.basename(stamp))),stamp);
  assert.throws(write,/覆盖/);
  fs.writeFileSync(stamp,'用户文件');
  assert.throws(write,/覆盖/);
  assert.equal(fs.readFileSync(stamp,'utf8'),'用户文件');
  assert.equal(fs.readFileSync(p,'utf8'),s);
});

test('派生稿初次暂存中断不能留下半份成品，既有并发暂存目录不得误清理',t=>{
  const dir=scratch(t),p=path.join(dir,'核验.md'),s=reportHeader+'初版';
  const write=fs.writeFileSync;
  const fault=t.mock.method(fs,'writeFileSync',(file,data,opts)=>{
    write(file,Buffer.from(data).subarray(0,5),opts);
    throw Error('模拟首次写满');
  });
  assert.throws(()=>写入派生文稿(p,s),/模拟首次写满/);
  fault.mock.restore();
  assert.deepEqual(fs.readdirSync(dir),[]);
  写入派生文稿(p,s);
  const stamp=fs.readdirSync(dir).find(n=>n.endsWith('.sha256'));
  const stage=path.join(dir,stamp+'.tmp');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage,'doc'),'进行中');
  assert.throws(()=>写入派生文稿(p,reportHeader+'新稿'),{code:'EEXIST'});
  assert.equal(fs.readFileSync(path.join(stage,'doc'),'utf8'),'进行中');
  assert.equal(fs.readFileSync(p,'utf8'),s);
});

test('派生稿回退到上次生成内容也属于手改，不得静默抹除',t=>{
  const p=path.join(scratch(t),'核验.md'),s=reportHeader+'初版';
  写入派生文稿(p,s);
  写入派生文稿(p,reportHeader+'新版');
  fs.writeFileSync(p,s);
  assert.throws(()=>写入派生文稿(p,reportHeader+'第三版'),/覆盖/u);
  assert.equal(fs.readFileSync(p,'utf8'),s);
});

test('派生稿删除后可同路径新建另一种报告，不接受旧类型的内容',t=>{
  const p=path.join(scratch(t),'核验.md'),s=reportHeader+'初版';
  写入派生文稿(p,s);
  fs.unlinkSync(p);
  const fresh='# PJ901 新稿\n\n新稿内容\n';
  写入派生文稿(p,fresh);
  assert.equal(fs.readFileSync(p,'utf8'),fresh);
  assert.throws(()=>写入派生文稿(p,s),/覆盖/u);
});

test('派生稿原件被移出或替换的最后一刻保存了批注，必须原样恢复',t=>{
  const p=path.join(scratch(t),'核验.md'),s=reportHeader+'初版';
  写入派生文稿(p,s);
  const rename=fs.renameSync;
  let saved=false;
  t.mock.method(fs,'renameSync',(source,target)=>{
    if(!saved&&(source===p||target===p)){ fs.appendFileSync(p,'手动保存');saved=true; }
    return rename(source,target);
  });
  assert.throws(()=>写入派生文稿(p,reportHeader+'更新一'),/覆盖/u);
  assert.equal(saved,true);
  assert.equal(fs.readFileSync(p,'utf8'),s+'手动保存');
});

test('派生稿移出后又有同名文件，保留现场及旧稿，不覆盖任何一份',t=>{
  const dir=scratch(t),p=path.join(dir,'核验.md'),s=reportHeader+'初版';
  写入派生文稿(p,s);
  const link=fs.linkSync;
  t.mock.method(fs,'linkSync',(source,target)=>{
    if(target===p&&!fs.existsSync(p))fs.writeFileSync(p,'另一位编辑');
    return link(source,target);
  });
  const backup=()=>fs.readdirSync(dir,{recursive:true}).find(n=>path.basename(n)==='old');
  assert.throws(()=>写入派生文稿(p,reportHeader+'新稿'),e=>!!backup()&&e.message.includes(path.join(dir,backup())));
  assert.equal(fs.readFileSync(p,'utf8'),'另一位编辑');
  assert.equal(fs.readFileSync(path.join(dir,backup()),'utf8'),s);
});

test('派生稿发布第二个凭据时出错，留存两份稿件并报告旧稿位置，禁止自动重试',t=>{
  const dir=scratch(t),p=path.join(dir,'核验.md'),s=reportHeader+'初版',next=reportHeader+'新稿';
  写入派生文稿(p,s);
  const link=fs.linkSync;
  const fault=t.mock.method(fs,'linkSync',(source,target)=>{
    if(path.basename(source)==='hash')throw Error('模拟凭据链接失败');
    return link(source,target);
  });
  const pathOfOld=()=>path.join(dir,fs.readdirSync(dir).find(n=>n.endsWith('.tmp')),'old');
  assert.throws(()=>写入派生文稿(p,next),e=>e.message.includes(pathOfOld()));
  fault.mock.restore();
  assert.equal(fs.readFileSync(p,'utf8'),next);
  assert.equal(fs.readFileSync(pathOfOld(),'utf8'),s);
  assert.throws(()=>写入派生文稿(p,s),{code:'EEXIST'});
  assert.equal(fs.readFileSync(p,'utf8'),next);
});
