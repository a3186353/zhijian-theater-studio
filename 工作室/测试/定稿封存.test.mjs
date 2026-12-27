import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { 登记, 保存, 采用版本, 精确版本 } from '../源码/资产.mjs';
import { SHA } from '../源码/存储.mjs';
import { 封存核验, 定稿封存 } from '../源码/定稿封存.mjs';

const entry = fileURLToPath(new URL('../入口/工作室.mjs', import.meta.url));
const project = 'SEAL01';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  初始化(root, { 项目: project, 名称: '定稿封存测试' });
  const run = (write, fn) => 运行项目(root, project, write, fn);
  const dir = run(false, c => c.dir);
  const file = rel => path.join(dir, rel);
  const put = (rel, content) => fs.writeFileSync(file(rel), content);
  const request = { 依据: '主创确认历史定稿', 条目: [] };
  run(true, c => {
    for (const n of [1,2]) {
      const make = (type, refs, data) => {
        const { 资产编号: id } = 登记(c, { 类型: type, 标题: type + n });
        const target = { 资产编号: id, 版本号: '1.0.0' };
        保存(c, { ...target, 资产正文对象: { project_id: project, asset_id: id, version: '1.0.0', type, refs, data } });
        采用版本(c, { ...target, 依据: '测试' });
        return { asset_id: id, version: '1.0.0' };
      };
      const content='原稿'+n,source_file='EP'+n+'.md',sha256=SHA(content);
      put(source_file,content);
      const script=make('SC', [], {format:'markdown',source_file,content,sha256});
      const ep=make('EP',[script],{epNum:n,episode:'EP0'+n,script:{path:source_file,sha256}});
      const projectPath='交付/OpenFilm工程/EP'+n,dirOut=projectPath+'/exports/';
      fs.mkdirSync(file(dirOut),{recursive:true});
      const base = '交付/定稿成片/第' + n + '集_';
      const item = { 集: n, 历史补登:true, 分集: ep.asset_id + '@1.0.0', 签发单: '交付/EP' + n + '.json' };
      const files = [], outputs={subtitles:{}};
      for (const [role, name] of Object.entries({纯净母版:'纯净母版.mp4', 字幕版:'手机大字字幕版.mp4', ASS:'手机字幕.ass', VTT:'手机字幕.vtt'})) {
        const bytes = n + name;
        const tag = n === 2 && name.endsWith('.mp4') ? '9x16竖屏_1080p_' : '1080p_';
        const filename='EP'+n+'_'+tag+name,src=dirOut+filename;
        const artifact={file:'exports/'+filename,sha256:SHA(bytes)};
        if(name.endsWith('.mp4'))outputs[role==='字幕版'?'subMaster':'cleanMaster']=artifact;
        else outputs.subtitles[role.toLowerCase()]=artifact;
        put(src, bytes);
        item[role] = base + name;
        put(item[role], bytes);
        if (name.endsWith('.mp4')) files.unshift({ file: src, sha256: SHA(bytes) });
      }
      const signed = JSON.stringify({ files, signedBy: '签发人', signedAt: '2026-12-24', episode: n, durationSec: 10, version: 'V1' });
      put(item.签发单, signed);
      const batchKey=String(n).repeat(24),digest=SHA('handoff'+n);
      const snap=精确版本(c,ep.asset_id,ep.version);
      const editorialHandoff={status:'passed',digest,adopted:{projectId:project,episode:n,episodeAssetId:ep.asset_id,
        episodeVersion:ep.version,episodeManifestSha256:snap.清单SHA256,snapshot:path.relative(c.dir,snap.dir).split(path.sep).join('/'),
        script:{assetId:script.asset_id,version:script.version,sha256}}};
      const masters={cleanMaster:outputs.cleanMaster,subMaster:outputs.subMaster};
      const technical=JSON.stringify({batchKey,status:'passed',editorialHandoff,outputs:masters,subtitles:outputs.subtitles});
      const review=JSON.stringify({verdict:'PASS',reviewedBy:'审者',handoffSha256:digest,masters});
      outputs.technicalReceipt={file:'exports/technical.json',sha256:SHA(technical)};
      put(dirOut+'technical.json',technical);
      put(dirOut+'final_review.json',review);
      put(dirOut+'render_provenance.json',JSON.stringify({schemaVersion:2,batchKey,tier:'master',outputs,
        editorialHandoff,finalReview:{receiptSha256:SHA(review)}}));
      item.签发单SHA256 = SHA(signed);
      request.条目.push(item);
    }
  });
  put('文档/操作请求/封存.json', JSON.stringify(request));
  function cli(...args) {
    const r = spawnSync(process.execPath, [entry, ...args, '--项目', project, '--json'], {
      cwd:root, env:{ ...process.env, STUDIO_ROOT:root }, windowsHide:true, encoding:'utf8',
    });
    const data = JSON.parse(r.stdout);
    assert.equal(r.status, data.成功 ? 0 : 1);
    return data;
  }
  const seal = (r = request) => run(true, c => 定稿封存(c, r));
  const audit = (集) => run(false, c => 封存核验(c, {集}));
  return { run, request, file, put, cli, seal, audit, item: request.条目[0] };
}

test('封存命令演练只读，批量登记不授予发布资格，重复请求复核原物', t => {
  const { cli, run, item, put } = fixture(t);
  const args = ['制片','定稿封存','--请求','文档/操作请求/封存.json'];
  assert.equal(cli(...args, '--演练').结果.状态, 'dry_run');
  assert.equal(cli('质检','封存核验').成功, false);
  const result = cli(...args).结果;
  assert.equal(result.授权发布, false);
  assert.equal(result.条目.length, 2);
  run(false, c => {
    const snap = 精确版本(c, result.条目[0].资产编号, '1.0.0');
    assert.equal(snap.body.data.release, undefined);
    assert.equal(snap.files['签发单.json'].sha256, item.签发单SHA256);
  });
  assert.ok(cli(...args).结果.条目.every(row => row.复用));
  assert.equal(cli('质检','封存核验','--集','EP01').结果.条目[0].结论, '已定稿封存');
  put(item.纯净母版, '9纯净母版.mp4');
  assert.equal(cli(...args).成功, false);
  const bad = cli('质检','封存核验');
  assert.equal(bad.成功, false);
  assert.equal(bad.结果.条目[1].结论, '已定稿封存');
});
test('共享配置、工作副本和后续分集采用变化不追溯已封存的成片', t => {
  const { put, run, seal, audit, item, file } = fixture(t);
  seal();
  const before = audit();
  put('配置/同步规则.json', '{"fps":60,"新增下一集豁免":true}');
  fs.unlinkSync(file('交付/OpenFilm工程/EP1/exports/EP1_1080p_纯净母版.mp4'));
  run(true, c => {
    const [id, v] = item.分集.split('@');
    const body = 精确版本(c, id, v).body;
    const target = { 资产编号:id, 版本号:'1.0.1' };
    保存(c, { ...target, 资产正文对象: { ...body, version: '1.0.1' } });
    采用版本(c, { ...target, 依据:'后续制作', 基于版本:v });
  });
  assert.equal(before.状态, 'archive_verified');
  assert.deepEqual(audit(), before);
  assert.ok(seal().条目.every(row => row.复用));
});
test('签发单、字幕、母版、防篡改快照均须复验，不能换清单覆盖旧档', t => {
  const { file, seal, audit, item, request, run } = fixture(t);
  const result = seal();
  const frozen = run(false, c => 精确版本(c, result.条目[0].资产编号, '1.0.0').dir);
  for (const p of [item.签发单, item.字幕版, item.ASS, item.VTT].map(file).concat(path.join(frozen, '签发单.json'))) {
    const old = fs.readFileSync(p);
    fs.writeFileSync(p, Buffer.alloc(old.length, 42));
    assert.equal(audit('第1集').状态, 'blocked');
    fs.writeFileSync(p, old);
  }
  assert.equal(audit().状态, 'archive_verified');
  assert.equal(audit(3).状态, 'blocked');
  assert.throws(() => audit('EP1a'), /集号/);
  assert.throws(() => seal({...request, 条目:[{...item, ASS:'其他.ass'}]}), /禁止替换/);
  fs.unlinkSync(file(item.VTT));
  assert.equal(audit(1).状态, 'blocked');
});
test('竖屏封存只匹配编译器导出的无画幅标签字幕', t => {
  const { put, seal } = fixture(t);
  put('交付/OpenFilm工程/EP2/exports/EP2_9x16竖屏_1080p_手机字幕.ass', '其他字幕');
  assert.equal(seal().条目[1].结论, '已定稿封存');
});
test('首次封存拒绝跨集、换签发单、错误字幕和不符导出，失败整批回滚', t => {
  const { request, seal, audit, put, item, run } = fixture(t);
  const second = request.条目[1];
  for (const change of [{分集:item.分集}, {签发单SHA256:'0'.repeat(64)}, {ASS:item.ASS}, {VTT:'交付/定稿成片/../a.vtt'}]) {
    assert.throws(() => seal({ ...request, 条目:[item, {...second, ...change}] }));
    assert.throws(() => audit(), /尚无/);
  }
  assert.throws(() => seal({ ...request, 条目:[item, item] }), /重复/);
  put('交付/OpenFilm工程/EP2/exports/EP2_1080p_手机字幕.ass', '其他版本');
  assert.throws(() => seal(), /同批导出/);
  assert.equal(run(false, c => c.db.prepare("SELECT COUNT(*) AS n FROM 资产 WHERE 类型='REPORT'").get().n), 0);
});

test('旧档补登须有双片、外挂与同批技术凭证，挪目录和仅有手签无效',t=>{
  const {seal,put,file,item}=fixture(t);
  const doc=JSON.parse(fs.readFileSync(file(item.签发单)));
  const before=JSON.stringify(doc);
  for (const r of doc.files) {
    const alias='交付/OpenFilm工程/'+path.basename(r.file);
    fs.copyFileSync(file(r.file),file(alias));
    r.file=alias;
  }
  for(const ext of ['ass','vtt']){
    const name='EP1_1080p_手机字幕.'+ext;
    fs.copyFileSync(file('交付/OpenFilm工程/EP1/exports/'+name),file('交付/OpenFilm工程/'+name));
  }
  const replacement=JSON.stringify(doc);
  put(item.签发单,replacement);
  item.签发单SHA256=SHA(replacement);
  assert.throws(()=>seal(),/历史补登/);
  put(item.签发单,before);
  item.签发单SHA256=SHA(before);
  put('交付/OpenFilm工程/EP1/exports/technical.json','{}');
  assert.throws(()=>seal(),/历史补登/);
});
