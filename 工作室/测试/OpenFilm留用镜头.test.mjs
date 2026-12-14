import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { 保存, 采用版本, 登记 } from '../源码/资产.mjs';
import { 初始化, 运行项目 } from '../源码/项目.mjs';
import { loadAdoptedEpisodeManifests } from '../源码/分集派生与核验.mjs';
import { readAdoptedEditorialHandoff } from '../源码/后期/采用版剪辑交接.mjs';
import { auditOpenFilmHandoff } from '../源码/后期/剪辑交接.mjs';
import { SHA } from '../源码/存储.mjs';

const projectId = 'PJEDIT';
const seg = 'EP1-S06A';
const source = 'EP5-S11A1.mp4';
const picture = { channel: 'picture', sha256: SHA(source), windowSec: [0, 1] };

function fixture(t, change = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-retained-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { 项目目录: dir } = 初始化(root, { 项目: projectId, 名称: '剪辑留用镜头夹具' });
  const exemption = '留用镜头台词豁免清单.json';
  const script = '第一集.md';
  const text = '主角甲闭口读到余额。';
  fs.writeFileSync(path.join(dir, source), source);
  fs.writeFileSync(path.join(dir, script), text);
  const episodeId = 运行项目(root, projectId, true, ctx => {
    function freeze(type, data, refs, files) {
      const id = 登记(ctx, { 类型: type, 标题: '第一集' }).资产编号;
      const version = '1.0.0';
      保存(ctx, { 资产编号: id, 版本号: version, 资产正文对象: {
        project_id: projectId, asset_id: id, version, type, refs, data,
      }, 文件: files.map(file => ({ 相对路径: file, 来源相对路径: file })) });
      采用版本(ctx, { 资产编号: id, 版本号: version, 依据: '留用测试' });
      return id;
    }
    const assetId = freeze('SC', {}, [], [script]);
    const beat = {
      beatId: 'ledger', scriptRef: '场1', fact: text, kind: 'required',
      shotIds: [seg], channels: ['picture'], protectedSources: [structuredClone(picture)],
    };
    const handoff = {
      approvedBy: '测试导演', script: { assetId, version: '1.0.0', sha256: SHA(text) },
      retainedShots: [{ seg, sha256: picture.sha256 }], beats: [beat],
    };
    const list = { retainedShots: ['EP01-S06A (EP5-S11A1 · 闭口窗)'] };
    const files = [exemption];
    change({ handoff, shot: handoff.retainedShots[0], beat, list, files });
    fs.writeFileSync(path.join(dir, exemption), JSON.stringify(list));
    return freeze('EP', {
      episode: 'EP01', shots: [{ seg: 'EP1-S03', duration: 5, prompt: '5秒' }],
      exempt_path: exemption, editorialHandoff: handoff,
    }, [{ asset_id: assetId, version: '1.0.0' }], files);
  });
  const ctx = { dir, id: projectId };
  return { dir, ctx, exemption: path.join(dir, exemption),
    read: () => readAdoptedEditorialHandoff(ctx, episodeId),
    shooting: () => 运行项目(root, projectId, false, c => loadAdoptedEpisodeManifests(c)) };
}

test('冻结清单的本集镜号只进入剪辑交接，正式编译仍须核对原片与保护窗', t => {
  const f = fixture(t);
  const result = f.read();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.adoptedShots, ['EP1-S03', seg]);
  assert.deepEqual(f.shooting().allShots.map(shot => shot.seg), ['EP1-S03']);
  const video = { src: source, in: 0, out: 2 };
  const timeline = {
    episodeNumber: 1, editorialIdentity: result.adopted, shots: [{ id: 'ledger_video', adoptedShotId: seg, video }],
    beatBindings: [{ beatId: 'ledger', channel: 'picture', clipId: 'ledger_video', aspect: '16:9',
      sourceSha256: picture.sha256, sourceWindowSec: [0, 1], frames: [0, 24] }],
  };
  const audit = () => auditOpenFilmHandoff({ ctx: f.ctx, projDir: f.dir, timeline, formal: true });
  assert.equal(audit().status, 'bound');
  video.out = 0.5;
  assert.match(audit().errors.join('\n'), /保护源秒窗/u);
  video.out = 2;
  fs.writeFileSync(path.join(f.dir, source), '换源');
  assert.match(audit().errors.join('\n'), /SHA-256 已漂移/u);
  fs.writeFileSync(f.exemption, '{}');
  assert.match(f.read().errors.join('\n'), /清单哈希已漂移/u);
});

for (const [name, change, expected] of [
  ['缺少导演确认', ({ handoff }) => { delete handoff.approvedBy; }, /缺少导演确认/u],
  ['缺少冻结附件', ({ files }) => files.pop(), /缺少同名冻结附件/u],
  ['镜号夹带描述', ({ shot }) => { shot.seg += ' (EP5-S11A1)'; }, /编号无效/u],
  ['跨集', ({ shot }) => { shot.seg = 'EP5-S11A1'; }, /跨集/u],
  ['等价镜号重复', ({ handoff, shot }) => handoff.retainedShots.push({ ...shot, seg: 'ep01_s06a' }), /留用镜头重复/u],
  ['与新拍镜号冲突', ({ shot }) => { shot.seg = 'EP01-S03'; }, /已拍清单冲突/u],
  ['豁免清单未列出', ({ list }) => { list.retainedShots = ['EP01-S06C']; }, /未列入冻结豁免清单/u],
  ['豁免清单重复', ({ list }) => list.retainedShots.push(seg), /镜号重复/u],
  ['剪辑漏镜', ({ list }) => list.retainedShots.push('EP1-S07'), /剪辑交接漏列/u],
  ['片源哈希不符', ({ shot }) => { shot.sha256 = SHA('其他原片'); }, /原片哈希/u],
  ['保护窗无效', ({ beat }) => { beat.protectedSources[0].windowSec = [1, 1]; }, /保护秒窗/u],
  ['混入可选片源', ({ beat }) => beat.protectedSources.push({ ...picture, sha256: SHA('备选') }), /原片哈希/u],
  ['多镜可替代', ({ beat }) => beat.shotIds.push('EP1-S03'), /单镜必兑现/u],
  ['只有可替换节拍', ({ beat }) => { beat.kind = 'replaceable'; }, /单镜必兑现/u],
]) {
  test(`剪辑留用拒绝${name}`, t => {
    assert.match(fixture(t, change).read().errors.join('\n'), expected);
  });
}
