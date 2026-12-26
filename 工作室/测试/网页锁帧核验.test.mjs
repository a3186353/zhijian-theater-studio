import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestWebFrames, verifyWebFrames } from '../源码/网页锁帧核验.mjs';
import { planOmniBatch } from '../源码/分集派生与核验.mjs';

function fixture() {
  const version = 'PJ001-EP-001@1.0.1';
  const workspace = 'workspace-1';
  const shots = [], rows = [], details = [];
  for (const [i, mode] of ['firstframe2Video', 'frame2Video'].entries()) {
    const seg = 'EP01-S0' + (i + 1), assetId = 'id-' + i, title = seg + '｜镜头';
    const refs = ['首帧','尾帧'].slice(0,i + 1).map((role, k) => ({
      mediaType: 'image', role, rel: i + '-' + k + '.png', sha256: String(i+k+1).repeat(64),
    }));
    shots.push({ seg, duration: 4, mode, model: 'happywan', resolution: '720p', ratio: '16:9', targetChannel:'oiioii', refs });
    rows.push({ assetId, title, mode:'首尾帧', model:'HappyWan', settings:'16:9 · 4s · 720p',
      slots: refs.map(r => [r.role, r.rel]), empty: i ? [] : ['尾帧'] });
    details.push({ seg:'dir/' + seg, assetId, remoteDuration:4, status:'empty', matched:true,
      remotePromptHash:'same', promptHash:'same', frameNode:{
        version, workspace, title, mode, status:'empty', model:'happywan', ratio:'16:9', resolution:'720p',
        hashes:refs.map(r => r.sha256), uris:refs.map(r => 'hogi://image/' + r.rel),
      } });
  }
  const ep = { ownerTag:version, shots, oiioiiDir:'dir', script:{sha256:'a'.repeat(64)}, serialTailShots:[] };
  const report = { 模式:'live', OiiOii明细:details };
  const locked = new Set(shots.map(s => s.seg));
  const reply = { url:'https://www.oiioii.tv/space/' + workspace, rows };
  const issue = () => requestWebFrames(ep, locked, async ({ nonce }) => JSON.stringify({ nonce, ...reply }));
  const verify = ticket => verifyWebFrames(ticket,ep,locked,report);
  return { ep,locked,rows,details,reply,report,issue,verify };
}

test('单首、双锁按资产编号核对，现场凭据只能消费一次', async () => {
  const f = fixture();
  f.rows.reverse();
  const scope = planOmniBatch({ episodeFilter:'EP01', episodes:[f.ep], standaloneShots:[] }, true);
  assert.deepEqual(scope.included, f.locked);
  const ticket = await f.issue();
  assert.equal(f.verify(ticket).size,2);
  assert.throws(() => f.verify(ticket), /在线回读/);
  assert.throws(() => f.verify(f.reply), /在线回读/);
});

test('旧回读、非工作区网址、缺镜和无网页入口必须拒绝', async () => {
  for (const change of [
    f => { f.reply.nonce = 'previous'; },
    f => { f.reply.url = 'https://other.example/space/workspace-1'; },
    f => { f.rows.pop(); },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.issue, /网页锁帧/);
  }
  const f = fixture();
  await assert.rejects(requestWebFrames(f.ep, f.locked), /现场回读入口/);
});

test('空尾缺证、换图、错序、错镜、普通参考、离线和云端漂移都阻断', async () => {
  for (const change of [
    f => { f.rows[0].empty = []; },
    f => { f.rows[0].slots[0][1] = 'other.png'; },
    f => { f.rows[1].slots.reverse(); },
    f => { f.rows[1].assetId = f.rows[0].assetId; },
    f => { f.rows[1].mode = '全能参考'; },
    f => { f.rows[1].model = 'HappyWan Prime'; },
    f => { f.rows[1].settings = '16:9 · 7s · 720p'; },
    f => { f.rows[0].title = f.rows[1].title; },
    f => { f.report.模式 = 'offline'; },
    f => { f.details[0].status = 'running'; },
    f => { f.details[0].remotePromptHash = 'changed'; },
    f => { f.details[1].frameNode.hashes.reverse(); },
    f => { f.details[1].frameNode.uris.reverse(); },
    f => { f.details[0].frameNode.workspace = 'other'; },
    f => { f.details[0].frameNode.version = 'old'; },
  ]) {
    const f = fixture();
    change(f);
    const ticket = await f.issue();
    assert.throws(() => f.verify(ticket), /网页锁帧/);
  }
});

test('核验耗时超过五分钟或版本变化不能沿用旧证', async t => {
  const f = fixture();
  const ticket = await f.issue();
  t.mock.method(Date,'now',() => new Date().getTime() + 301000);
  assert.throws(() => f.verify(ticket), /在线回读/);
  const another = await f.issue();
  f.ep.ownerTag = 'PJ001-EP-001@1.0.2';
  assert.throws(() => f.verify(another), /在线回读/);
});
