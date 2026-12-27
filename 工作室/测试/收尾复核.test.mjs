import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  cleanAllEpisodeProjects,
  cleanEpisodeProjectResidue as clean,
  inventoryMultiRoundResidue,
} from '../源码/后期/收尾清理.mjs';
import { syncOpenFilmProjectSkill } from '../源码/后期/工程技能.mjs';
import { 一键出片, 渲染时间线 } from '../源码/后期/渲染.mjs';

const cli = fileURLToPath(new URL('../源码/后期/收尾清理.mjs', import.meta.url));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'close-review-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const put = (name, text) => {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive:true });
    fs.writeFileSync(p, text);
    return p;
  };
  put('工程/film.html', '<p>初稿</p>');
  const options = { projDir:dir, episodeProjDir:path.join(dir,'工程') };
  const run = (...args) => spawnSync(process.execPath,[cli,'--项目目录',dir,'--工程目录',options.episodeProjDir,...args],{encoding:'utf8',windowsHide:true});
  const exec = planSha256 => clean({...options,dryRun:false,planSha256});
  return { dir, options, put, run, exec };
}

test('清理命令只能执行同一目录的已演练清单，拒绝缺失、伪造、过期摘要和其他工程摘要', t=>{
  const { put, run, exec }=fixture(t);
  const old=put('工程/assets/旧.wav','abc');
  const other=fixture(t);
  other.put('工程/assets/旧.wav','abc');
  const dry=r=>JSON.parse(r('--演练').stdout).planSha256;
  const previous=dry(run);
  assert.match(previous,/^[a-f0-9]{64}$/);
  assert.throws(()=>exec(),/演练/);
  for(const args of [[],['--演练摘要','0'.repeat(64)],['--演练摘要',dry(other.run)]]){
    const result=run('--执行',...args);
    assert.equal(result.status,1);
    assert.match(result.stderr,/--演练摘要/);
  }
  const mtime=fs.statSync(old).mtime;
  put('工程/assets/旧.wav','xyz');
  fs.utimesSync(old,mtime,mtime);
  assert.equal(run('--执行','--演练摘要',previous).status,1);
  assert.equal(fs.readFileSync(old,'utf8'),'xyz');
  const digest=dry(run);
  const outcome=run('--执行','--演练摘要',digest);
  assert.equal(outcome.status,0,outcome.stderr);
  assert.equal(JSON.parse(outcome.stdout).planSha256,digest);
  assert.ok(!fs.existsSync(old));
});

test('新增副时间线及终审引用使旧清单整批失效，归档与审片证据仍在', t=>{
  const { put, options, exec }=fixture(t);
  const drop=put('工程/assets/过期.wav','old');
  const keep=['轨.mp3','预演.mp4','终审.png'].map(f=>put('工程/assets/'+f,'keep'));
  keep.push(put('工程/assets/manual_手工片.mp4','keep'));
  const { planSha256 }=clean(options);
  keep.push(put('工程/timelines/候选/timeline.json',JSON.stringify({src:'../../assets/'+encodeURIComponent('轨.mp3')})),
    put('工程/render_reviews/验收/记录.json','{"src":"assets/预演.mp4"}'),
    put('工程/final_review.json','{"frame":"assets/终审.png"}'),
    put('冻结快照/MEDIA/1/底图.png','keep'),
    put('生产过程/制作准备/Toonflow工作区/02_回片/EP1/复用.mp4','keep'));
  const before=keep.map(f=>fs.readFileSync(f));
  assert.throws(()=>exec(planSha256),/演练/);
  assert.ok(fs.existsSync(drop));
  const plan=clean(options);
  assert.deepEqual(plan.unreferencedAssets.map(x=>x.file),['assets/过期.wav']);
  exec(plan.planSha256);
  assert.ok(!fs.existsSync(drop));
  assert.deepEqual(keep.map(f=>fs.readFileSync(f)),before);
});

test('演练后更换同大小的中转副本或归档本不得删除未验证的回片', t=>{
  const { put, options, exec }=fixture(t);
  const raw='生产过程/回片素材/批次一/片.mp4';
  const archive='生产过程/制作准备/Toonflow工作区/02_回片/EP1/片.mp4';
  const source=put(raw,'abc');
  put(archive,'abc');
  const plan=clean(options);
  assert.equal(plan.verifiedDuplicateTransferDirs.length,1);
  put(archive,'xyz');
  assert.throws(()=>exec(plan.planSha256),/演练/);
  assert.ok(fs.existsSync(source));
  put(raw,'xyz');
  assert.throws(()=>exec(plan.planSha256),/演练/);
  assert.equal(fs.readFileSync(source,'utf8'),'xyz');
  exec(clean(options).planSha256);
  assert.ok(!fs.existsSync(source));
});

test('正式工程、定稿和冻结快照在渲染、技能投影及清理之前拒写', async t=>{
  const { dir, put }=fixture(t);
  const ctx={dir,id:'PJ931'};
  for(const name of ['EP05_正式工程','定稿','冻结快照']){
    const ep=path.join(dir,name);
    for(const render of [一键出片,渲染时间线]) await assert.rejects(render(ctx,{工程:ep}),/只读|冻结快照/);
    assert.throws(()=>syncOpenFilmProjectSkill(ep),/只读|冻结快照/);
    assert.ok(!fs.existsSync(ep));
    put(name+'/film.html','<p>锁定</p>');
    const old=put(name+'/assets/留档.wav','keep');
    assert.throws(()=>clean({episodeProjDir:ep,dryRun:false}),/只读|冻结快照/);
    assert.throws(()=>clean({projDir:ep,dryRun:false}),/只读|冻结快照/);
    assert.ok(fs.existsSync(old));
  }
  assert.equal(syncOpenFilmProjectSkill(path.join(dir,'EP05_工作副本')).status,'synced');
});

test('执行中计算清单期间新增的工程引用会中止整批删除',t=>{
  const { put, options, exec }=fixture(t);
  const old=put('工程/assets/备用.mp4','keep');
  const other=put('工程/.pipeline-cache/深层/缓存.bin','keep');
  const { planSha256 }=clean(options);
  const read=fs.readSync;
  let changed=false;
  const cache=fs.statSync(other,{bigint:true});
  t.mock.method(fs,'readSync',(...args)=>{
    const result=read(...args);
    if(!changed && fs.fstatSync(args[0],{bigint:true}).ino===cache.ino){
      changed=true;
      put('工程/film.html','<video src="assets/备用.mp4"></video>');
    }
    return result;
  });
  assert.throws(()=>exec(planSha256),/引用.*变动/);
  assert.ok(changed);
  assert.ok(fs.existsSync(old));
  assert.ok(fs.existsSync(other));
});

test('清理严格解析参数，即使摘要有效也禁止多余值、终止符、未知选项或重复开关',t=>{
  const failed=[];
  for(const flags of [
    ['--执行','false'],['--执行','0'],['--','--执行'],['--执行','--执行'],['--执行','--未知'],
    ['--执行=1'],['--演练','--演练'],['--演练'],['--演练','--执行'],
    ['--执行','--项目目录','目录'],['--执行','--演练摘要','0'.repeat(64)],
  ]){
    const {run,put}=fixture(t);
    const old=put('工程/assets/删除候选.mp4','keep');
    const digest=JSON.parse(run('--演练').stdout).planSha256;
    const result=run(...flags,'--演练摘要',digest);
    if(result.status!==1 || !fs.existsSync(old))failed.push(flags.join(' '));
  }
  assert.deepEqual(failed,[]);
});

test('正式、冻结和定稿下的清理候选不能出现在演练清单，拒绝整批误删',t=>{
  const failed=[];
  for(const rel of ['工程/.pipeline-cache/冻结快照/重要.png','工程/.openfilm/chat/正式版/留档.wav',
    '工程/.openfilm/cache/定稿/证据.txt','工程/assets/正式剧本.md','生产过程/回片素材/第1集/冻结快照/留档.mp4']){
    const {put,options,exec}=fixture(t);
    const other=put('工程/assets/旧图.png','keep');
    const keep=put(rel,'keep');
    put('生产过程/制作准备/Toonflow工作区/02_回片/留档.mp4','keep');
    try{ exec(clean(options).planSha256); }catch(error){ assert.match(error.message,/只读|冻结快照/); }
    if(!fs.existsSync(keep)||!fs.existsSync(other))failed.push(rel);
  }
  assert.deepEqual(failed,[]);
});

test('02_回片不能兼任可删除工程，避免中转和归档原片同批消失',t=>{
  const {dir,put}=fixture(t);
  const folder='生产过程/制作准备/Toonflow工作区/02_回片/EP1';
  const source=put('生产过程/回片素材/'+'长批次'.repeat(12)+'/A.mp4','abc');
  const copy=put(folder+'/assets/A.mp4','abc');
  put(folder+'/film.html','<p>empty</p>');
  for(const projDir of [dir,undefined]){
    const options={projDir,episodeProjDir:path.join(dir,folder)};
    assert.throws(()=>clean(options),/02_回片|只读/);
    assert.throws(()=>clean({...options,dryRun:false}),/02_回片|只读/);
    assert.equal(fs.readFileSync(copy,'utf8'),'abc');
    assert.equal(fs.readFileSync(source,'utf8'),'abc');
  }
});

test('归档与中转同一文件硬链接不可作为两份独立凭据',t=>{
  const {dir,put,options}=fixture(t);
  const raw=put('生产过程/回片素材/EP1/首镜.mp4','copy');
  const folder=path.join(dir,'生产过程/制作准备/Toonflow工作区/02_回片');
  fs.mkdirSync(folder,{recursive:true});
  const archived=path.join(folder,'首镜.mp4');
  fs.linkSync(raw,archived);
  assert.throws(()=>clean(options),/凭据.*重合/);
  for(const file of [raw,archived]) assert.equal(fs.readFileSync(file,'utf8'),'copy');
});

test('归档技术单与终审回执独有的素材、轨道、预览缓存不可删除',t=>{
  const {put,options,exec}=fixture(t);
  const refs=['assets/final.png','.pipeline-cache/轨.wav','.openfilm/cache/预览.mp4'];
  const keep=refs.map(rel=>put('工程/'+rel,'keep'));
  put('工程/exports/technical.json',JSON.stringify({sources:refs.slice(1)}));
  put('工程/exports/final_review.json',JSON.stringify({frame:refs[0]}));
  const old=put('工程/assets/未用.mp4','old');
  const plan=clean(options);
  assert.equal(plan.freedBytes,3);
  exec(plan.planSha256);
  for (const p of keep)assert.equal(fs.readFileSync(p,'utf8'),'keep');
  assert.ok(!fs.existsSync(old));
});

for (const file of ['exports/final_review.json','exports/technical.json']) {
  test('清单核验中新建引用使整批失效 · '+file,t=>{
    const { put, options, exec }=fixture(t);
    const old=put('工程/assets/备用.mp4','keep');
    put('工程/exports/内容保留.txt','keep');
    const { planSha256 }=clean(options);
    const read=fs.readSync, ino=fs.statSync(old,{bigint:true}).ino;
    let changed=false;
    t.mock.method(fs,'readSync',(...args)=>{
      const result=read(...args);
      if(!changed && fs.fstatSync(args[0],{bigint:true}).ino===ino){
        changed=true;
        put('工程/'+file,JSON.stringify({clip:'assets/备用.mp4'}));
      }
      return result;
    });
    assert.throws(()=>exec(planSha256),/引用.*变动/);
    assert.ok(changed);
    assert.ok(fs.existsSync(old));
  });
}

test('独立手工页、场景及大小写混用的副时间线保留素材和嵌套依赖',t=>{
  const {put,options,exec}=fixture(t);
  put('工程/film.html','<img src="assets/main.png">');
  put('工程/pages/manual_cut.html','<img src="../assets/logo.png">');
  put('工程/scenes/held.html','<link href="skin.css">');
  put('工程/scenes/skin.css','p{background:url("../assets/海%20面.png")}');
  put('工程/timelines/备份/Film.html','<audio src="../../assets/对白.wav"></audio>');
  put('工程/Pages/备用/静帧.HTM','<img src="../../assets/备用.png">');
  const keep=['main.png','logo.png','海 面.png','对白.wav','备用.png'].map(f=>put('工程/assets/'+f,'keep'));
  const old=put('工程/assets/未用.mp4','old');
  const dry=clean(options);
  assert.deepEqual(dry.unreferencedAssets,[{file:'assets/未用.mp4',bytes:3}]);
  exec(dry.planSha256);
  for(const file of keep)assert.equal(fs.readFileSync(file,'utf8'),'keep');
  assert.ok(!fs.existsSync(old));
});

test('未挂接的手工页使用动态路径时保留全部素材与缓存',t=>{
  const {put,options,exec}=fixture(t);
  put('工程/scenes/未挂接.html','<script>img.src = resolveName()</script>');
  const keep=[put('工程/assets/标.png','keep'),put('工程/.pipeline-cache/声音.wav','keep')];
  const dry=clean(options);
  assert.equal(dry.episodeCleanupSkipped,'unresolved_references');
  exec(dry.planSha256);
  for(const file of keep)assert.equal(fs.readFileSync(file,'utf8'),'keep');
});

test('手工说明、工程元数据、脚本和未知格式不进入废媒体清单',t=>{
  const {put,options,exec}=fixture(t);
  const names=['手工说明.md','映射.json','覆写.css','备注.txt','手工_保留.png','manual_cut.mp4','原始文件','自定义.xyz','工作.psd','登记.sqlite'];
  const keep=names.map(f=>put('工程/assets/'+f,'keep'));
  keep.push(put('工程/.pipeline-cache/素材备注.txt','keep'));
  const old=put('工程/assets/空拍.png','old');
  const dry=clean(options);
  assert.equal(dry.freedBytes,3);
  exec(dry.planSha256);
  for(const file of keep)assert.equal(fs.readFileSync(file,'utf8'),'keep');
  assert.ok(!fs.existsSync(old));
});

test('管线工程含 opaque 动态脚本页 (!live) 时安全清理 .openfilm/cache 与 .pipeline-cache 临时媒体且 100% 保护 assets/ 与 pages/', t => {
  const { put, options, exec } = fixture(t);
  const hudPage = put('工程/pages/hud.html', '<script>window.film = { duration: 5, frame(t) { return t; } };</script>');
  put('工程/film.html', '<film><section id="layer_overlays"><iframe src="pages/hud.html"></iframe></section></film>');
  put('工程/timeline.json', JSON.stringify({ episodeId: 'EP08', fps: 24, shots: [] }));
  const keepMeta = put('工程/.pipeline-cache/compiled_plan.json', JSON.stringify({ ok: true }));
  const keepRefCache = put('工程/.pipeline-cache/explicit_ref.wav', 'ref-wav');
  put('工程/timeline.json', JSON.stringify({ episodeId: 'EP08', fps: 24, audioRef: 'explicit_ref.wav', shots: [] }));
  const keepUnusedAsset = put('工程/assets/unreferenced_in_opaque.mp4', 'must-keep-asset');
  const dropPipeMedia = put('工程/.pipeline-cache/norm_temp.mp4', 'temp-pipe-media');
  const dropOfCache = put('工程/.openfilm/cache/thumb.bin', 'of-cache');
  const dropOfChat = put('工程/.openfilm/chat/session.png', 'of-chat');

  const dry = clean(options);
  assert.equal(dry.episodeCleanupSkipped, 'unresolved_references');
  assert.deepEqual(dry.unreferencedAssets, []);
  assert.equal(dry.pipelineCacheMedia.length, 1);
  assert.equal(dry.openfilmCacheDirs.length, 2);

  exec(dry.planSha256);
  assert.equal(fs.readFileSync(keepUnusedAsset, 'utf8'), 'must-keep-asset');
  assert.ok(fs.existsSync(hudPage));
  assert.ok(fs.existsSync(keepMeta));
  assert.equal(fs.readFileSync(keepRefCache, 'utf8'), 'ref-wav');
  assert.ok(!fs.existsSync(dropPipeMedia));
  assert.ok(!fs.existsSync(dropOfCache));
  assert.ok(!fs.existsSync(dropOfChat));
});

test('--全部工程 批量清理、持久化 SHA-256 缓存命中失效、跳过只读定稿工程与 final_review 误放提示', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-cleanup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cacheFile = path.join(dir, '.test-sha-cache.json');
  const put = (rel, text) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    return abs;
  };

  put('交付/OpenFilm工程/EP08_精剪工作区/film.html', '<video src="assets/used8.mp4"></video>');
  put('交付/OpenFilm工程/EP08_精剪工作区/timeline.json', '{}');
  const keep8 = put('交付/OpenFilm工程/EP08_精剪工作区/assets/used8.mp4', 'used-8');
  const drop8 = put('交付/OpenFilm工程/EP08_精剪工作区/assets/orphan8.mp4', 'drop-8');
  put('交付/OpenFilm工程/EP08_精剪工作区/exports/final_review.json', '{"verdict":"PASS"}');

  put('交付/OpenFilm工程/EP09_精剪工作区/film.html', '<iframe src="pages/dyn.html"></iframe>');
  put('交付/OpenFilm工程/EP09_精剪工作区/pages/dyn.html', '<script>window.film={frame(t){}};</script>');
  put('交付/OpenFilm工程/EP09_精剪工作区/timeline.json', '{}');
  const keep9Asset = put('交付/OpenFilm工程/EP09_精剪工作区/assets/opaque9.mp4', 'keep-9-opaque');
  const drop9Cache = put('交付/OpenFilm工程/EP09_精剪工作区/.openfilm/cache/c9.bin', 'drop-9');

  put('交付/OpenFilm工程/EP01_1080p定稿工程/film.html', '<p>readonly</p>');
  const keepReadonly = put('交付/OpenFilm工程/EP01_1080p定稿工程/assets/readonly.mp4', 'keep-readonly');

  const dropTransfer = put('生产过程/回片素材/批次A/shot1.mp4', 'same-video-payload');
  put('生产过程/制作准备/Toonflow工作区/02_回片/EP08/shot1.mp4', 'same-video-payload');

  const stats1 = { hits: 0, misses: 0 };
  const dry1 = cleanAllEpisodeProjects({ projDir: dir, dryRun: true, shaCachePath: cacheFile, shaCacheStats: stats1 });
  assert.equal(dry1.batchMode, true);
  assert.equal(dry1.skippedReadOnlyProjects.length, 1);
  assert.match(dry1.skippedReadOnlyProjects[0].dir, /EP01_1080p定稿工程/u);
  assert.ok(stats1.misses > 0);
  const ep8Rep = dry1.projectReports.find(r => r.dir.includes('EP08_精剪工作区'));
  assert.ok(ep8Rep?.warnings?.some(w => w.includes('唯一工作真源')));

  const stats2 = { hits: 0, misses: 0 };
  const dry2 = cleanAllEpisodeProjects({ projDir: dir, dryRun: true, shaCachePath: cacheFile, shaCacheStats: stats2 });
  assert.equal(dry2.planSha256, dry1.planSha256);
  assert.equal(stats2.misses, 0);
  assert.ok(stats2.hits > 0);

  // 修改中转文件内容后缓存自动失效重算并拒绝旧摘要
  put('生产过程/回片素材/批次A/shot1.mp4', 'same-video-payload-mutated');
  assert.throws(
    () => cleanAllEpisodeProjects({ projDir: dir, dryRun: false, planSha256: dry1.planSha256, shaCachePath: cacheFile }),
    /演练/u,
  );
  put('生产过程/回片素材/批次A/shot1.mp4', 'same-video-payload');

  const cliDry = spawnSync(process.execPath, [cli, '--项目目录', dir, '--全部工程', '--哈希缓存', cacheFile, '--演练'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(cliDry.status, 0, cliDry.stderr);
  const planSha = JSON.parse(cliDry.stdout).planSha256;
  const cliExec = spawnSync(process.execPath, [cli, '--项目目录', dir, '--全部工程', '--哈希缓存', cacheFile, '--执行', '--演练摘要', planSha], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(cliExec.status, 0, cliExec.stderr);

  assert.ok(fs.existsSync(keep8));
  assert.ok(!fs.existsSync(drop8));
  assert.ok(fs.existsSync(keep9Asset));
  assert.ok(!fs.existsSync(drop9Cache));
  assert.ok(fs.existsSync(keepReadonly));
  assert.ok(!fs.existsSync(dropTransfer));
});

test('--盘点多轮残留 纯只读扫描 preview 孤本风险、多版旧字幕与历史审片批次且零文件删除', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-residue-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cacheFile = path.join(dir, '.inv-sha.json');
  const put = (rel, text) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    return abs;
  };

  put('交付/定稿成片/EP07_正式定稿_纯净母版.mp4', 'archived-master-bytes');
  const epDir = '交付/OpenFilm工程/EP07_精剪工程';
  put(`${epDir}/timeline.json`, '{}');
  put(`${epDir}/exports/render_provenance.json`, JSON.stringify({
    batchKey: 'batch_active_r14',
    outputs: {
      subtitles: { ass: { file: 'exports/EP07_R14.ass' } },
    },
  }));
  const fArchivedPreview = put(`${epDir}/exports/preview/EP07_R14_archived_dup.mp4`, 'archived-master-bytes');
  const fUnarchivedPreview = put(`${epDir}/exports/preview/EP07_R14_only_copy.mp4`, 'unique-unarchived-master');
  const fActiveSub = put(`${epDir}/exports/EP07_R14.ass`, '[Script Info] active');
  const fOldSub = put(`${epDir}/exports/EP07_R12.ass`, '[Script Info] old-r12');
  const fActiveBatch = put(`${epDir}/render_reviews/batch_active_r14/report.json`, '{"ok":true}');
  const fOldBatch = put(`${epDir}/render_reviews/batch_old_r10/frame.png`, 'old-frame');
  put(`${epDir}/exports/final_review.json`, '{"verdict":"PASS"}');

  const badCli = spawnSync(process.execPath, [cli, '--项目目录', dir, '--盘点多轮残留', '--执行'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(badCli.status, 1);

  const tree = () => fs.readdirSync(dir, {recursive: true}).sort();
  const before = tree();
  const okCli = spawnSync(process.execPath, [cli, '--项目目录', dir, '--全部工程', '--哈希缓存', cacheFile, '--盘点多轮残留'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(okCli.status, 0, okCli.stderr);
  const inv = JSON.parse(okCli.stdout);
  assert.equal(inv.readOnly, true);
  assert.equal(inv.projectCount, 1);
  const proj = inv.projects[0];
  assert.equal(proj.misplacedFinalReview, true);
  assert.equal(proj.activeSubtitles.length, 1);
  assert.equal(proj.historicalSubtitles.length, 1);
  assert.equal(proj.historicalSubtitles[0].file, 'exports/EP07_R12.ass');
  const dupPrev = proj.previewFiles.find(x => x.file.endsWith('archived_dup.mp4'));
  const riskPrev = proj.previewFiles.find(x => x.file.endsWith('only_copy.mp4'));
  assert.equal(dupPrev.unarchivedMasterRisk, false);
  assert.equal(dupPrev.matchedFinalDeliverables.length, 1);
  assert.equal(riskPrev.unarchivedMasterRisk, true);
  assert.equal(proj.renderReviewBatches.find(b => b.batchKey === 'batch_active_r14').isActiveBatch, true);
  assert.equal(proj.renderReviewBatches.find(b => b.batchKey === 'batch_old_r10').isActiveBatch, false);

  for (const f of [fArchivedPreview, fUnarchivedPreview, fActiveSub, fOldSub, fActiveBatch, fOldBatch]) {
    assert.ok(fs.existsSync(f), `只读盘点不得删除任何文件: ${f}`);
  }
  assert.equal(inv.cache, 'memory');
  assert.ok(inventoryMultiRoundResidue({ projDir: dir, shaCachePath: cacheFile }).readOnly);
  assert.deepEqual(tree(), before);
  assert.equal(fs.existsSync(cacheFile), false);
});
