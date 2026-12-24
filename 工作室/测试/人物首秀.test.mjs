import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditCharacterDebuts, characterDebutIndex } from '../源码/人物首秀.mjs';
import { scanProjectDirectorAssets } from '../源码/导演备镜.mjs';
import { auditOpenFilmProjectDir } from '../源码/OpenFilm体检.mjs';
import { 补齐母版人物标签 } from '../源码/后期/渲染.mjs';

const policy = { characterDebuts: { fromEpisode: 12, entries: [
  { name: '林冬', episode: 1, aliases: ['小冬'] },
  { name: '林夏', episode: 12 },
  { name: '林秋', waitForFace: true },
  { name: '公播', exclude: '属于声源' },
] } };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-debut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '配置'));
  fs.writeFileSync(path.join(dir, '配置', '同步规则.json'), JSON.stringify(policy));
  return dir;
}

test('跨集比较只查已登记的更早集次，旧工程、其他项目和当前集重编不误拦', () => {
  const timeline = { episodeId: '正剧第十二集', debutCharacters: ['林夏', '林秋', '林冬冬', '林春', '主持人'] };
  assert.deepEqual(auditCharacterDebuts(policy, timeline), []);
  assert.match(auditCharacterDebuts(policy, { ...timeline, episodeNumber: 13 })[0], /第13集「林夏」第12集已介绍/);
  assert.deepEqual(auditCharacterDebuts(policy, { episodeNumber: 11, debutCharacters: ['林冬'] }), []);
  assert.deepEqual(auditCharacterDebuts({}, { episodeNumber: 12, debutCharacters: ['林冬'] }), []);
  assert.deepEqual(auditCharacterDebuts(policy, { episodeNumber: 12, debutCharacters: [
    { name: '林冬', voiceOnly: true }, { name: '林冬', isOffscreenVoiceOnly: true }, { name: '林冬', isEpisodeDebut: false },
  ], overlays: [{ type: 'live_hud', windows: [{ name: '林冬' }] }] }), []);
});

test('首秀声明、手排、镜内 HUD 及编译结果逐路拦截，别名合并且不把纯出镜当成首秀', () => {
  const entries = [
    { debutCharacters: ['小冬'] },
    { overlays: [{ type: 'char_badge', cues: [{ text: '林冬｜主持人' }] }] },
    { shots: [{ id: 's1', hud: { type: 'char_badge', name: '小冬', voiceOnly: true } }] },
  ];
  const plan = { episodeNumber: 12, charBadgeCues: [{ text: '林冬 · 主持人' }] };
  for (const item of entries) {
    const errors = auditCharacterDebuts(policy, item, 'demo_EP12');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /林冬.*第1集已介绍/);
  }
  assert.equal(auditCharacterDebuts(policy, null, '', plan).length, 1);
  assert.equal(auditCharacterDebuts(policy, Object.assign({}, ...entries), '', plan).length, 1);
  assert.match(auditCharacterDebuts(policy, { debutCharacters: ['公播'] }, 'EP12')[0], /声源/);
  assert.throws(() => characterDebutIndex({ characterDebuts: { fromEpisode: 1,
    entries: [{ name: '林冬', episode: 1 }, { name: '林夏', episode: 2, aliases: ['林 冬'] }] } }, 12), /冲突/);
});

test('备镜以正片记录优先，待露脸不抢挂，新人仍可按首章提示', t => {
  const dir = fixture(t);
  const names = ['林冬', '林夏', '林秋', '林春'];
  const speakers = names.map(speaker => ({ speaker, categories: ['对白'], lines: 1, chars: 4 }));
  const cards = names.map(name => ({ name: name + '.md', names: [name],
    content: 'name: ' + name + '\nfirst_chapter: 8\n| 身份定位 | 主持人 |' }));
  const { speakerReadiness: rows } = scanProjectDirectorAssets(dir, speakers, null,
    { epNum: 12, minCh: 8, maxCh: 8 }, false, cards);
  assert.deepEqual(rows.map(r => r.isEpisodeDebut), [false, true, false, true]);
  assert.deepEqual(rows.map(r => r.suggestedCharBadge?.name ?? null), [null, '林夏', null, '林春']);
  assert.match(rows[0].badgeNote, /第1集已介绍/);
  assert.match(rows[2].badgeNote, /首次清晰露脸/);
});

test('OpenFilm 预览工程拦截重挂，不同时催促给同一个人补标', t => {
  const dir = fixture(t);
  const proj = path.join(dir, 'EP12_预览');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'clip.mp4'), 'fixture');
  fs.writeFileSync(path.join(proj, 'film.html'), '<film data-fps="24"><section id="track_main_picture">' +
    '<video id="s1" src="clip.mp4#t=0,3" at="0" muted data-silent-ok="true"></video></section></film>');
  fs.writeFileSync(path.join(proj, 'timeline.json'), JSON.stringify({
    episodeNumber: 12, shots: [], overlays: [], debutCharacters: ['林冬', '林春', { name: '林秋', voiceOnly: true }],
  }));
  const report = auditOpenFilmProjectDir(proj, { ctx: { dir }, checkDigitalSilence: false, checkVoiceTrim: false });
  assert.equal(report.状态, 'blocked');
  assert.match(report.错误.join(), /人物首秀查重.*林冬/);
  const missing = report.警告.filter(w => w.includes('漏挂人物')).join();
  assert.doesNotMatch(missing, /林冬|林秋/);
  assert.match(missing, /林春/);
});

test('独立补标入口从上级目录识别集号，写片之前拒绝重复人物', async t => {
  const dir = fixture(t);
  fs.mkdirSync(path.join(dir, '第12集'));
  const source = path.join(dir, '第12集', 'master.mp4');
  const output = path.join(dir, 'out.mp4');
  fs.writeFileSync(source, 'fixture');
  await assert.rejects(补齐母版人物标签({ dir }, { 纯净母版: source, 输出母版: output,
    标签: [{ name: '小冬', start: 1 }] }), /人物首秀查重.*林冬/);
  assert.equal(fs.existsSync(output), false);
});
