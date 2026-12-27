import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { SHA } from '../源码/存储.mjs';
import { 查询分集核对 } from '../源码/分集核对.mjs';

const id = 'IP900', ep = id + '-EP-010', ws = '生产过程/制作准备/Toonflow工作区/';
const project = '交付/OpenFilm工程/新第11集_验证/';
const first = 'EP11-S11C', second = 'EP11-S12';
const base = '1.0.5', target = '1.0.6';
const ref = { mediaType: 'image', rel: 'A.png', sha256: SHA('A'), role: 'firstFrame' };
const shot = (seg, fields) => ({ seg, duration: 6, targetChannel: 'oiioii', model: 'happywan', refs: [ref],
  prompt: 'internal-prompt', ...fields });
const handoff = { beats: [{ beatId: 'EP11-S11C_UI', shotIds: [first, second], channels: ['picture', 'sound'] }] };

function fixture(t, before, after, linked) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'episode-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '项目', id);
  fs.mkdirSync(dir, { recursive: true });
  function save(rel, obj) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj));
    return file;
  }
  const file = path.join(dir, '项目数据库.sqlite');
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE 项目(编号,UUID); CREATE TABLE 版本(资产编号,版本号,清单);" +
    "CREATE TABLE 采用(资产编号,版本号); CREATE TABLE 资产(编号,类型);");
  db.prepare('INSERT INTO 项目 VALUES(?,?)').run(id, 'unique-project');
  db.prepare('INSERT INTO 资产 VALUES(?,?)').run(ep, 'EP');
  db.prepare('INSERT INTO 采用 VALUES(?,?)').run(ep, target);
  let manifest, snapshot;
  for (const [version, data] of [[base, before], [target, after]]) {
    const refs=[];
    if(linked) {
      const asset_id=id+'-SHOT-011';
      if(version===base) db.prepare('INSERT INTO 资产 VALUES(?,?)').run(asset_id,'SHOT');
      refs.push({asset_id,version});
      const shotBytes=JSON.stringify({project_id:id,asset_id,version,type:'SHOT',refs:linked(version),
        data:{段号:'  '+first+'  ',时长:6,画面:'窗外',声音:'鸟叫'}});
      const snapshot=JSON.stringify({'asset.json':{sha256:SHA(shotBytes),size:Buffer.byteLength(shotBytes)}});
      db.prepare('INSERT INTO 版本 VALUES(?,?,?)').run(asset_id,version,snapshot);
      save('冻结快照/'+asset_id+'/'+version+'/'+SHA(snapshot)+'/asset.json',shotBytes);
    }
    const bytes = JSON.stringify({ project_id: id, asset_id: ep, version, type: 'EP', refs,
      data: { episode: 'EP11', epNum: 11, oiioii_dir: '手点', ...data } });
    const json = JSON.stringify({ 'asset.json': { sha256: SHA(bytes), size: Buffer.byteLength(bytes) } });
    manifest = SHA(json);
    db.prepare('INSERT INTO 版本 VALUES(?,?,?)').run(ep, version, json);
    snapshot = save('冻结快照/' + ep + '/' + version + '/' + manifest + '/asset.json', bytes);
  }
  db.close();
  const load = (options = {}) => 查询分集核对(root, { projectId: id, episodeId: ep, base, expected: target, ...options });
  const timeline = { projectId: id, episodeNumber: 11, fps: 24,
    editorialIdentity: { projectId: id, episode: 11, episodeAssetId: ep, episodeVersion: target, episodeManifestSha256: manifest },
    beatBindings: ['picture', 'sound'].map((channel, i) => ({ channel, beatId: handoff.beats[0].beatId,
      clipId: i ? 'a_27' : 'S11C_UI', adoptedShotId: first, frames: [10, 30], sourceSha256: SHA('clip') })),
  };
  function stamps() {
    return fs.readdirSync(dir, { recursive: true }).sort().map(rel => {
      const p = path.join(dir, rel), s = fs.statSync(p);
      return [rel, s.mtimeMs, s.isFile() && SHA(fs.readFileSync(p))];
    });
  }
  return { save, load, timeline, stamps, file, snapshot };
}

test('首次尚未比较；原始镜号不归并，路径变化、顺序、接帧依赖分别计算', t => {
  const original = [shot(first), shot(second, { firstFrame: { sourceSeg: first } }), shot('EP11-S14'), shot('EP11-S15')];
  const next = [shot(first, { prompt: 'changed', refs: [ref, { ...ref, role: 'lastFrame' }] }),
    { ...original[1], refs: [{ ...ref, rel: 'B.png' }] }, shot('EP11-S14_15_合拍')];
  const { load, stamps } = fixture(t, { shots: original }, { shots: next });
  const initial = stamps();
  assert.deepEqual(load({ base: '' }).counts, { uncompared: 3 });
  const p = load({ target });
  assert.equal(p.historical, true);
  assert.deepEqual(p.counts, { changed: 1, metadata: 1, added: 1, removed: 2 });
  assert.deepEqual(p.rows[0].fields.sort(), ['prompt', 'refs']);
  assert.deepEqual(p.rows[0].slots.map(s => [s.slot, s.kind]), [[2, '新增']]);
  assert.ok(p.rows[0].promptChanged && p.rows[1].pathOnly);
  assert.deepEqual(p.rows[1].linkedFrom, [first]);
  assert.deepEqual(p.rows.filter(r => r.change === 'removed').map(r => r.seg), ['EP11-S14', 'EP11-S15']);
  assert.equal(JSON.stringify(p).includes('internal-prompt'), false);
  assert.deepEqual(stamps(), initial, '不能产生 SQLite 旁文件或改动冻结版本');
});

test('只改交接，两个镜号都看到复合镜的声画窗，旧单保留；写锁优先于时间线读取', t => {
  const data = { shots: [shot(first), shot(second)], retakePlan: { pending: [first] } };
  const { load, save, timeline, stamps } = fixture(t, data, { ...data, editorialHandoff: handoff });
  save(project + 'timeline.json', timeline);
  const p = load();
  assert.equal(p.editorialOnly, true);
  assert.equal(p.evidence.timeline.state, 'bound');
  assert.equal(p.evidence.timeline.bindingCount, 2);
  assert.equal(p.rows[0].pendingRetake, true);
  assert.deepEqual(p.rows[1].windows.map(w => w.channel), ['picture', 'sound']);
  assert.deepEqual(p.rows[1].windows[1].frames, [10, 30]);
  save(project + 'timeline.json', { ...timeline, editorialIdentity: { ...timeline.editorialIdentity, episodeManifestSha256: SHA('wrong') } });
  assert.equal(load().evidence.timeline.state, 'conflict');
  save(project + 'timeline.json', '{');
  save(project + '.openfilm-pipeline.write.lock', 'live');
  const before = stamps();
  assert.equal(load().evidence.timeline.state, 'busy');
  assert.equal(load().rows[1].windows.length, 0);
  assert.deepEqual(stamps(), before);
});

test('已有原片索引同号多版只列候选，排除跨集和路径越界', t => {
  const data = { shots: [shot(first)] };
  const { load, save } = fixture(t, data, data);
  const items = ['EP11/片甲.mp4', 'EP11/片乙.mp4', 'EP12/片丙.mp4', '../片丁.mp4'].map(rel =>
    ({ key: first, rel: ws + '02_回片/' + rel, durationSec: 5, resolution: '1920x1080' }));
  save(ws + '可复用视频原片索引.json', { projectId: id, items });
  const p = load();
  assert.deepEqual(p.rows[0].candidates.map(c => c.name), ['片甲.mp4', '片乙.mp4']);
  assert.equal(p.rows[0].candidates[0].state, 'missing');
  assert.equal(p.evidence.index.skipped, 1);
  save(ws + '可复用视频原片索引.json', { projectId: 'IP901', items });
  assert.deepEqual(load().rows[0].candidates, []);
});

test('外部结果、在途、待对账、异版记录和工作区冲突分开，不带回远端凭证', t => {
  const data = { shots: [shot(first), shot(second), shot('EP11-S15')] };
  const { load, save } = fixture(t, data, data);
  const prefix = ws + '手点/oiioii_';
  function write(version, workspaceId = 'ws') {
    const derivedFrom = ep + '@' + version;
    save(prefix + 'composition.json', { workspaceId: 'ws', derivedFrom, nodes: data.shots.map((s,i) =>
      ({ client_id: 'c' + i, type: 'video', title: s.seg })) });
    save(prefix + 'drafts_result.json', { workspaceId, derivedFrom, mapping: data.shots.map(({ seg },i) =>
      ({ client_id: 'c' + i, seg, ep: 'EP11', oiioiiAssetId: 'asset' + i,
        status: ['generated', 'running', 'pending_reconcile'][i], remoteVideoUri: 'private-url' })) });
  }
  write(target);
  const p = load();
  assert.deepEqual(p.rows.map(r => r.external.states), [['generated'], ['running'], ['uncertain']]);
  assert.equal(JSON.stringify(p).includes('private-url'), false);
  write(base);
  assert.equal(load().rows[0].external.same, false);
  write(target, 'other');
  assert.equal(load().evidence.external.state, 'conflict');
  assert.equal(load().rows[0].external, null);
});

test('采用版、播出集号、冻结摘要不符和主库有未合并事务时不出清单', t => {
  const { load, snapshot, file, stamps } = fixture(t, { shots: [shot('EP10-S11C')] }, { shots: [shot(first)] });
  assert.throws(() => load({ expected: base }), /采用/);
  assert.throws(() => load(), /跨集/);
  const live = new DatabaseSync(file);
  try {
    live.exec("UPDATE 采用 SET 版本号='1.0.5'");
    const before = stamps();
    assert.throws(() => load(), /项目库忙/);
    assert.deepEqual(stamps(), before);
    live.exec("UPDATE 采用 SET 版本号='1.0.6'");
  } finally { live.close(); }
  fs.appendFileSync(snapshot, ' ');
  assert.throws(() => load({ base: '' }), /校验/);
});

test('仅顶层引用的冻结镜换图不再显示同版或仅改交接，冻结上下文换版亦须披露',t=>{
  for(const swap of [true,false]){
    const {load}=fixture(t,{},{editorialHandoff:handoff},v=>[{...ref,sha256:swap?SHA(v):SHA('画面')}]);
    const {rows,contextChanged,editorialOnly}=load();
    assert.equal(rows[0].seg,first);
    assert.equal(contextChanged,true);
    assert.equal(editorialOnly,false);
    assert.equal(rows[0].refCount,1);
    assert.equal(rows[0].change,swap?'changed':'same');
    assert.equal(rows[0].slots.length,swap?1:0);
  }
});
