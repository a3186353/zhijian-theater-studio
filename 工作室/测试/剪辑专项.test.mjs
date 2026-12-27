import { reviewContext, testObservation } from './终审样例.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { auditOpenFilmProjectDir, auditTimelineFilterAndSpeedHazards, 核验平台发布包 } from '../源码/OpenFilm体检.mjs';
import { resolveMediaBinaries } from '../源码/后期/环境与锁.mjs';
import { buildMasterAudioFilterGraph, formatAssTime, sanitizeSubtitlesForProHygiene } from '../源码/后期/剪辑精修.mjs';
import { auditOpenFilmReleaseEvidence } from '../源码/后期/剪辑交接.mjs';
import { SHA } from '../源码/存储.mjs';

test('审片代理只核实独立文件，横竖 720p 与十进制 100MB 严格边界，不能拿音轨冒充画面', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-proxy-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const bins = resolveMediaBinaries();
  const make = (file, size, d = 1, audio = true) => {
    execFileSync(bins.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=' + size + ':r=25:d=' + d,
      ...(audio ? ['-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=1','-c:a','aac'] : []),
      '-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p', path.join(dir,file),
    ], {env:bins.env,windowsHide:true});
    return file;
  };
  const master = make('EP01_母版.mp4','1920x1080');
  const proxy = make('EP01_代理.mp4','1280x720');
  const check = (f, src = master) => 核验平台发布包({dir,id:'PJ315'}, {视频:src,审片代理:f});
  const valid = await check(proxy);
  assert.equal(valid.状态, 'passed', valid.错误?.join(' '));
  const strict = await 核验平台发布包({dir,id:'PJ315'}, {视频:master,审片代理:proxy,正式母版:true});
  assert.equal(strict.状态, 'blocked');
  assert.match(strict.错误.join(), /H\.264 High/u);
  assert.match(strict.错误.join(), /faststart/u);
  assert.doesNotMatch(strict.错误.join(), /审片代理P0/u);
  assert.equal(strict.成片明细[0].encoding.faststart,false);
  await assert.rejects(核验平台发布包({dir,id:'PJ315'}, {视频:master,正式母版:'false'}), /布尔值/u);
  assert.equal(valid.核验视频数, 1);
  assert.equal(valid.审片代理.file, proxy);
  assert.match(valid.审片代理.sha256, /^[a-f0-9]{64}$/u);
  assert.ok(valid.待核项.some(s => s.includes('全片实看')));
  const report = await 核验平台发布包({dir,id:'PJ315'}, {视频:dir,审片代理:proxy});
  assert.equal(report.核验视频数,1);
  const before = fs.readFileSync(path.join(dir,proxy));
  const missing='尚未生成的代理.mp4';
  await assert.rejects(核验平台发布包({dir,id:'PJ315'}, {视频:master,审片代理:missing,输出:missing}), /覆写|覆盖|输出/);
  assert.equal(fs.existsSync(path.join(dir,missing)),false);
  const subtitle=path.join(dir,'EP01.ass');
  fs.writeFileSync(subtitle,'[Script Info]');
  await assert.rejects(核验平台发布包({dir,id:'PJ315'}, {视频:master,输出:subtitle}), /覆盖/);
  assert.equal(fs.readFileSync(subtitle,'utf8'),'[Script Info]');
  await assert.rejects(核验平台发布包({dir,id:'PJ315'}, {视频:master,审片代理:proxy,输出:proxy}), /覆写|覆盖|输出/);
  const alias = path.join(dir,'同一文件.md');
  fs.linkSync(path.join(dir,proxy),alias);
  await assert.rejects(核验平台发布包({dir,id:'PJ315'}, {视频:master,审片代理:proxy,输出:alias}), /覆盖/);
  await assert.rejects(核验平台发布包({dir,id:'PJ315'}, {视频:master,审片代理:proxy,输出:master}), /覆盖/);
  assert.deepEqual(fs.readFileSync(path.join(dir,proxy)),before);
  const portrait = make('EP02_代理.mp4','720x1280');
  assert.equal((await check(portrait,make('EP02_母版.mp4','1080x1920'))).状态, 'passed');
  const delayed = 'EP01_错位.mp4';
  execFileSync(bins.ffmpeg, ['-hide_banner','-loglevel','error','-i',path.join(dir,proxy),
    '-itsoffset','0.5','-i',path.join(dir,proxy),'-map','0:v:0','-map','1:a:0',
    '-c','copy',path.join(dir,delayed)],{env:bins.env,windowsHide:true});
  assert.match((await check(delayed)).错误.join(' '),/音画相对起点/);
  for (const [bad,why] of [
    [master,/独立/], [portrait,/画幅|集号/], [make('EP01_错向.mp4','720x1280'),/画幅/],
    [make('EP01_720p.mp4','854x480'),/720p/], [make('EP01_过短.mp4','1280x720',0.4),/画面时长/],
    [make('EP01_哑片.mp4','1280x720',1,false),/音轨/], ['不存在.mp4',/找不到|不存在/],
  ]) {
    const result = await check(bad);
    assert.equal(result.状态,'blocked',bad);
    assert.match(result.错误.join(' '),why,bad);
  }
  const file = path.join(dir,proxy);
  fs.truncateSync(file, 99_999_999);
  assert.equal((await check(proxy)).状态,'passed');
  fs.truncateSync(file, 100_000_000);
  assert.match((await check(proxy)).错误.join(' '), /100MB/u);
  assert.equal((await check(undefined)).状态,'passed');
});

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-jl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'assets'));
  const bins = resolveMediaBinaries();
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=24:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, 'assets', 'clip.mp4'),
  ], { env: bins.env, windowsHide: true });
  return ({ fps = 24, video = '', audio = '', subtitles = [], shots, width, height, fitMode }) => {
    fs.writeFileSync(path.join(dir, 'film.html'), `<film>
      <section id="track_main_picture">
        <video id="S1" src="assets/clip.mp4#t=1,3" at="1" muted data-jl-split="true" ${video}></video>
      </section>
      ${audio}
    </film>`);
    fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({ fps, subtitles, shots, width, height, fitMode }));
    return auditOpenFilmProjectDir(dir, { bins, checkDigitalSilence: false });
  };
}

function stem({ at = 0.75, trim = '0.75,3.25', id = 'jl_S1', track = '', attrs = '' } = {}) {
  return `<section id="track_vo_native_${id}" ${track}>
    <audio id="${id}" data-jl-source="S1" src="assets/clip.mp4#t=${trim}" at="${at}" ${attrs}></audio>
  </section>`;
}

test('J/L 提前入声、延迟收声和一帧内的手调仍同步，主体漂移超过一帧即拦截', t => {
  const audit = project(t);
  for (const at of [0.75, 0.75 - 1 / 24, 0.75 + 1 / 24]) {
    assert.deepEqual(audit({ audio: stem({ at }) }).错误, []);
  }
  const drift = audit({ audio: stem({ at: 0.75 + 2 / 24, attrs: 'data-jl-manual="true"' }) });
  assert.match(drift.错误.join('\n'), /原生同期声.*漂移阻断.*jl_S1.*24fps/u);
  assert.equal(drift.状态, 'blocked');
});

test('同源 J/L 按源裁点和速度映射，能识别入点正确、后半段逐渐跑偏', t => {
  const audit = project(t);
  const video = 'speed="1.25"';
  assert.deepEqual(audit({ video, audio: stem({ at: 0.8, attrs: 'speed="1.25"' }) }).错误, []);
  assert.deepEqual(audit({ video, audio: stem({ at: 1.2, trim: '1.25,3', attrs: 'speed="1.25"' }) }).错误, []);
  const drift = audit({ video, audio: stem({ at: 1, trim: '1,3' }) });
  assert.match(drift.错误.join('\n'), /原生同期声.*漂移阻断.*0\.400s/u);
});

test('同源同期声跨轨重复混入须拦截，静音、关闭、拆段和音量为零的副本不计', t => {
  const audit = project(t);
  for (const options of [
    { track: 'muted' }, { track: 'hidden' }, { attrs: 'disabled' }, { attrs: 'volume="0"' },
    { attrs: `overrides='[{"volume":[[0,0],[4,0]]}]'` },
  ]) {
    assert.deepEqual(audit({ audio: stem() + stem({ id: 'copy', ...options }) }).错误, []);
  }
  assert.deepEqual(audit({ audio: stem({ trim: '0.75,2' }) + stem({ id: 'end', trim: '2,3.25', at: 2 }) }).错误, []);
  const dup = audit({ audio: stem() + stem({ id: 'copy' }) });
  assert.match(dup.错误.join('\n'), /原生同期声重复混入阻断.*jl_S1.*copy/u);
  assert.equal(dup.状态, 'blocked');
});

test('同一镜头声桥长短不同，主体同源同速同落点的整段混入仍需阻断', t => {
  const audit = project(t);
  const copied = audit({ audio: stem() + stem({ id: 'dup', trim: '1,3', at: 1 }) });
  assert.match(copied.错误.join('\n'), /原生同期声重复混入阻断.*jl_S1.*dup.*2\.000s/u);
  assert.equal(copied.状态, 'blocked');
  const speed = 'speed="1.25"';
  const fast = audit({ video: speed, audio: stem({ at: 0.8, attrs: speed }) + stem({ id: 'alt', trim: '1,3', at: 1, attrs: speed }) });
  assert.match(fast.错误.join('\n'), /原生同期声重复混入阻断.*1\.600s/u);
});

test('同源重复混入按可听窗口而非增益写法判定，只对重合的恒定增益区间取证', t => {
  const audit = project(t);
  const copied = points => audit({ audio: stem() + stem({ id: 'dup', attrs: `overrides='[{"volume":${JSON.stringify(points)}}]'` }) });
  assert.match(copied([[0, 1], [4, 1]]).错误.join('\n'), /原生同期声重复混入阻断.*2\.000s/u);
  assert.match(copied([[1, 0], [1.5, 1], [2, 1], [2.5, 0]]).错误.join('\n'), /原生同期声重复混入阻断.*0\.500s/u);
  assert.deepEqual(copied([[0.75, 1], [1, 0], [3, 0], [3.25, 1]]).错误, []);
});

test('原声交叉淡化、互补关键帧和非同落点不按重复混入处理', t => {
  const audit = project(t);
  const left = stem({ trim: '0.75,2.25', attrs: `overrides='[{"fade":[0,0.5]}]'` });
  const right = stem({ id: 'tail', trim: '1.75,3.25', at: 1.75, attrs: `overrides='[{"fade":[0.5,0]}]'` });
  assert.deepEqual(audit({ audio: left + right }).错误, []);
  const out = stem({ attrs: `overrides='[{"volume":[[1.75,1],[2.25,0]]}]'` });
  const incoming = stem({ id: 'tail', attrs: `overrides='[{"volume":[[1.75,0],[2.25,1]]}]'` });
  assert.deepEqual(audit({ audio: out + incoming }).错误, []);
  assert.deepEqual(audit({ audio: stem() + stem({ id: 'other', at: 0.78 }) }).错误, []);
});

test('原声指向不存在的镜头时不能用声桥标记豁免，已停用的音轨不参与', t => {
  const audit = project(t);
  const orphan = attrs => stem({ at: 1.2, attrs }).replace('data-jl-source="S1"', 'data-jl-source="S2"');
  assert.deepEqual(audit({ audio: orphan('disabled') }).错误, []);
  const report = audit({ audio: orphan('data-bridge-ok="true"') });
  assert.match(report.错误.join('\n'), /原生同期声.*引用.*jl_S1.*S2/u);
  assert.equal(report.状态, 'blocked');
});

test('替换窗仅留下两端的 J/L 声桥时不误杀，主体仍有原声时保留同步检查', t => {
  const audit = project(t);
  const replacement = value => stem({
    at: 0.85,
    attrs: `overrides='[{"volume":[[0.75,1],[1,${value}],[3,${value}],[3.25,1]]}]'`,
  });
  assert.deepEqual(audit({ audio: replacement(0) }).错误, []);
  assert.match(audit({ audio: replacement(0.5) }).错误.join('\n'), /原生同期声.*漂移阻断/u);
});

test('字幕按输出帧时刻核对两帧空隙，24fps 和 30fps 不套用固定毫秒数', t => {
  const audit = project(t);
  for (const [fps, end, start, tooShort] of [
    [24, 0.96, 1.04, true], [24, 1 + 1 / 24, 1 + 3 / 24, false],
    [30, 1, 1.07, false], [30, 1, 1 + 1 / 30, true], [30, 1, 1 + 2 / 30, false],
    [60, 1, 1 + 2 / 60, false],
  ]) {
    const result = audit({ fps, subtitles: [{ start: 0, end, text: '第一句' }, { start, end: 2, text: '第二句' }] });
    assert.equal(result.状态, 'passed');
    const warning = result.警告.find(msg => msg.includes('字幕刷新间隔过短'));
    assert.equal(Boolean(warning), tooShort, JSON.stringify({ fps, end, start, warning }));
    if (tooShort) assert.ok(warning.includes(`${fps}fps`), warning);
  }
});

test('切点吸附后的 ASS 舍入不得吃掉第二帧，原时间线保持不变', () => {
  const subs = [{ start: 0.1, end: 1.60 }, { start: 1.56, end: 3.2 }];
  const [prev, next] = sanitizeSubtitlesForProHygiene(subs, {
    fps: 24, cutPoints: [1.50], options: { snapToShotCutSec: 0.18, minGapFrames: 2 },
  });
  assert.equal(formatAssTime(prev.end), '0:00:01.41');
  assert.equal(formatAssTime(next.start), '0:00:01.50');
  assert.equal(subs[0].end, 1.60);
  assert.equal(subs[1].start, 1.56);
});

test('字幕整理后按计划、ASS 和 VTT 各自的输出时刻均能看到指定帧数的空隙', () => {
  for (const fps of [24, 25, 30, 60, 24000 / 1001, 30000 / 1001]) {
    for (const minGapFrames of [1, 2, 3]) {
      for (const start of [1.04, 1.125, 1.50, 1.5002, 1.875, 2.04]) {
        const subs = [{ start: 0, end: start }, { start, end: 3 }];
        const [prev, next] = sanitizeSubtitlesForProHygiene(subs, { fps, options: { minGapFrames } });
        assert.equal(next.start, start);
        for (const encode of [t => t, t => Number(formatAssTime(t).split(':').at(-1)), t => Math.round(t * 1000) / 1000]) {
          let frames = 0;
          for (let n = 0; n / fps < encode(next.start); n++) if (n / fps >= encode(prev.end)) frames++;
          assert.ok(frames >= minGapFrames, JSON.stringify({ fps, minGapFrames, start, end: encode(prev.end), frames }));
        }
      }
    }
  }
});

test('明确选择的抽静：target 不分轨，混音器默认压配乐，预检指出实际轨道与不识别的轨名', () => {
  const events = ['track_bgm', 'track_sfx'].map(section => ({ section, at: 0, duration: 12, in: 0, out: 12 }));
  const graph = drop => buildMasterAudioFilterGraph(events, { totalDuration: 12, audioMix: { silenceDrops: [drop] } });
  const win = { start: 8.8, end: 9.2 };
  const bgm = graph(win);
  assert.match(bgm, /between\(t,8\.8000,9\.2000\).*\[bgm_dropped\]/u);
  assert.equal(graph({ ...win, target: 'sfx' }), bgm);
  assert.equal(graph({ ...win, tracks: 'music' }), bgm);
  assert.notEqual(graph({ ...win, tracks: ['sfx'] }), bgm);
  assert.doesNotMatch(graph({ ...win, tracks: ['musicBus'] }), /between\(t,/u);
  const check = d => auditTimelineFilterAndSpeedHazards({ audioMix: { silenceDrops: [{ ...win, ...d }] } });
  assert.match(check({ target: 'sfx' }).join(), /target.*tracks.*track_bgm/u);
  assert.match(check({ target: 'bgm' }).join(), /target.*tracks.*track_bgm/u);
  assert.match(check({ tracks: ['sfx', 'musicBus'] }).join(), /musicBus/iu);
  assert.match(check({ tracks: { bgm: true } }).join(), /tracks.*track_bgm/u);
  for (const tracks of [undefined, 'music', 'amb', ['voice','foley','track_vo_dm'], 'all', '*']) assert.deepEqual(check({ tracks }), []);
});

test('明确选择的抽静：错锚、片头截断与无效窗须提醒，合法跨切提前量与未知时刻保持兼容', () => {
  const shots = [{ id: 'A' }, { id: 'B' }];
  const check = (d, videoById) => auditTimelineFilterAndSpeedHazards({ shots, audioMix: { silenceDrops: [d] } }, { videoById });
  const anchored = { anchorShotId: 'B', offsetAt: -0.25, durationSec: 0.25 };
  assert.match(check({ ...anchored, anchorShotId: 'X' }).join(), /锚点.*X/u);
  assert.match(check({ ...anchored, anchorShotId: 'A' }).join(), /片头/u);
  assert.match(check({ ...anchored, offsetSec: 'oops' }).join(), /偏移/u);
  assert.match(check({ ...anchored, offsetSec: -6.01 }, new Map([['B', {start:6}]])).join(), /片头/u);
  assert.match(check({ start: 3, end: 3 }).join(), /无效/u);
  assert.match(check({ at: 8, offsetSec: 0.2, duration: .25 }).join(), /偏移.*anchorShotId/u);
  assert.deepEqual(check(anchored), []);
  assert.deepEqual(check(anchored, new Map([['B', {start:6}]])), []);
  assert.deepEqual(check({ ...anchored, offsetSec: -6 }, new Map([['B', {start:6}]])), []);
  assert.deepEqual(check({ ...anchored, anchorShotId: 'A', offsetSec: 0 }), []);
});

test('明确选择的抽静与弹幕：弹幕只按声明帧窗提醒同帧字幕，首尾相接、错帧与未登记不误报', () => {
  const tl = { fps: 25, shots: [{id:'A'}], subtitles:[{text:'等一下',start:1,end:2}] };
  const inspect = frames => auditTimelineFilterAndSpeedHazards({ ...tl, comments:[{commentId:'dm1',text:'快看',textFrames:frames}] });
  assert.match(inspect([49,51]).join(), /弹幕.*dm1.*字幕.*49/u);
  for (const frames of [undefined,[10,25],[50,60],[49,49]]) assert.deepEqual(inspect(frames), []);
  assert.deepEqual(auditTimelineFilterAndSpeedHazards(tl), []);
  const checkAnchor = anchorShotId => auditTimelineFilterAndSpeedHazards({ ...tl, overlays:[{
    type:'live_hud',windows:[{start:0,end:2,comments:[{commentId:'dm1',msg:'快看',anchorShotId,offsetSec:.5}]}],
  }] });
  assert.match(checkAnchor('missing').join(), /弹幕.*dm1.*锚点.*missing/u);
  assert.deepEqual(checkAnchor('A'), []);
});

test('明确选择的抽静：剪辑专项入口提醒拟音丢锚与片头越界，保留分桶、数组和绝对落点的旧语义', async () => {
  const { inspectDraft } = await import('../入口/专项预检.mjs');
  const shots = ['A','B'].map(id => ({ id, video: {src:id+'.mov'} }));
  const snap = { id:'snap', src:'snap.wav', anchorShotId:'B', offsetSec:1.2 };
  const check = (audioTracks, silenceDrops) => {
    const result = inspectDraft({ 专项:'剪辑', timeline:{shots, audioTracks, audioMix:{silenceDrops}} });
    assert.equal(result.状态, 'prechecked');
    return result.警告.join('\n');
  };
  assert.match(check({sfx:[{...snap,anchorShotId:'missing'}]}), /snap.*锚点.*missing/u);
  assert.match(check([{...snap,anchorShotId:'A',offsetSec:-0.1}]), /snap.*片头/u);
  assert.match(check([{...snap,endAnchorShotId:'C'}]), /snap.*锚点.*C/u);
  assert.equal(check({sfx:[snap]}, [{anchorShotId:'B',offsetSec:.95,duration:.25,tracks:['music']}]), '');
  assert.equal(check([{...snap,anchorShotId:undefined,shotId:'旧',startSec:1.2}]), '');
  assert.match(check([], {at:1,duration:0.25}), /silenceDrops.*数组/u);
});

test('明确选择的抽静按混音器时长别名与结束点核对，0.2–0.4 秒含边界', () => {
  const inspect = silenceDrops => auditTimelineFilterAndSpeedHazards({ audioMix: { silenceDrops } });
  assert.deepEqual(inspect([
    { at: 0, duration: 0.2 }, { start: 1.2, end: 1.6 },
    { anchorShotId: 'S1', durationSec: 0.4 }, { at: 2, end: 3, durationSec: 0.3 },
  ]), []);
  const warnings = inspect([
    { at: 1, duration: 0.199 }, { anchorShotId: 'S2', durationSec: 0.401 },
    { start: 2, end: 2.6, tracks: ['bgm', 'ambience'] },
  ]);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /抽静.*#1.*0\.199s/u);
  assert.match(warnings[1], /抽静.*#2.*0\.401s/u);
  assert.match(warnings[2], /抽静.*#3.*0\.600s/u);
});

test('实测音频只豁免 durationSec 对应的抽静，窗外死寂仍告警', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-drop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  fs.mkdirSync(path.join(dir, '.pipeline-cache'));
  fs.writeFileSync(path.join(dir, 'film.html'), '<film></film>');
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({
    audioMix: { silenceDrops: [{ at: 1.05, durationSec: 0.4 }] },
  }));
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5',
    '-af', "volume='if(between(t,1,1.5)+between(t,2.3,2.95),0,1)':eval=frame",
    path.join(dir, '.pipeline-cache', 'mixed_master.wav'),
  ], { env: bins.env, windowsHide: true });
  const report = auditOpenFilmProjectDir(dir, { bins });
  const gaps = report.警告.filter(w => w.includes('数字死寂黑洞'));
  assert.equal(gaps.length, 1, JSON.stringify(gaps));
  assert.match(gaps[0], /\[2\.3/u);
});

test('背景抽静不能掩盖活动人声死寂，按混音轨别名、多个抽静窗口和实播状态豁免', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-voice-drop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  const cache = path.join(dir, '.pipeline-cache');
  fs.mkdirSync(cache);
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    path.join(dir, 'voice.wav'), '-af', "volume='if(between(t,1,1.5),0,1)':eval=frame", path.join(cache, 'mixed_master.wav'),
  ], { env: bins.env, windowsHide: true });
  const stem = (id, attrs = '', track = '') => `<section id="track_vo_${id}" ${track}>
    <audio id="${id}" src="voice.wav" ${attrs}></audio></section>`;
  const gaps = (html, ...targets) => {
    fs.writeFileSync(path.join(dir, 'film.html'), '<film>' + html + '</film>');
    const silenceDrops = targets.map(tracks => ({ at: 1.05, durationSec: 0.4, tracks }));
    fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({ audioMix: { silenceDrops } }));
    const now = new Date();
    fs.utimesSync(path.join(cache, 'mixed_master.wav'), now, now);
    const r = auditOpenFilmProjectDir(dir, { bins, checkVoiceTrim: false, checkVoiceLoudness: false });
    assert.deepEqual(r.错误, []);
    return r.警告.filter(w => w.includes('数字死寂黑洞')).length;
  };
  const main = stem('main');
  const both = main + stem('system');
  assert.equal(gaps(main, ['bgm']), 1);
  assert.equal(gaps(main, undefined), 1);
  assert.equal(gaps(main, 'voice'), 0);
  assert.equal(gaps(both, ['vo_main']), 1);
  assert.equal(gaps(both, ['vo_main'], 'vo_system'), 0);
  assert.equal(gaps(both, 'all'), 0);
  assert.equal(gaps(both, '*'), 0);
  for (const inactive of [
    stem('main', 'at="2"'), stem('main', 'disabled'), stem('main', '', 'muted'), stem('main', '', 'hidden'),
    stem('main', 'volume="0"'), stem('main', `overrides='[{"volume":[[0,0],[1.6,0],[2,1]]}]'`),
  ]) assert.equal(gaps(inactive, ['bgm']), 0, inactive);
});

test('声场覆盖只计算正增益时窗，首尾或交叠轨静音不能填满整镜', t => {
  const audit = project(t);
  const gaps = audio => audit({audio}).警告.filter(w => /静音镜头缺失|非计划静音断层/u.test(w));
  const zero = `overrides='[{"volume":[[0,0],[4,0]]}]'`;
  const silent = stem({ attrs: zero });
  assert.match(gaps(silent).join(''), /静音镜头缺失/u);
  assert.match(gaps(`<section id="track_sfx"><audio src="assets/clip.mp4#t=0,4" ${zero}></audio></section>`).join(''), /静音镜头缺失/u);
  const middle = stem({attrs:`overrides='[{"volume":[[1,1],[1.3,0],[2.7,0],[3,1]]}]'`});
  assert.match(gaps(middle).join(''), /1\.300–2\.700/u);
  assert.deepEqual(gaps(middle + stem({id:'restore', trim:'1.3,2.7', at:1.3})), []);
  assert.deepEqual(gaps(stem()), []);
});

test('母版静音豁免仅认明确卡片名或标志，普通片段和父目录不误命中', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-card-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const inspect = (src, id='S1', attrs='') => {
    const file = path.join(dir,src);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file,'video');
    fs.writeFileSync(path.join(dir,'film.html'), `<film><section id="track_main_picture"><video id="${id}" src="${src}#t=0,4" muted ${attrs}></video></section></film>`);
    return auditOpenFilmProjectDir(dir,{tier:'master'}).静音豁免区间;
  };
  for (const src of ['assets/blackbird.mp4','assets/black_coat/shot.mp4','assets/black_coat.mp4','assets/translate.mp4']) {
    assert.deepEqual(inspect(src),[],src);
  }
  assert.deepEqual(inspect('assets/other.mp4','blackbird'),[]);
  assert.deepEqual(inspect('assets/black.mp4'),[[0,4]]);
  assert.deepEqual(inspect('assets/other.mp4','title_card'),[[0,4]]);
  assert.deepEqual(inspect('assets/blackbird.mp4','S1','data-silent-ok="true"'),[[0,4]]);
  for (const silentOk of [true, false, 'true', 'false']) {
    fs.writeFileSync(path.join(dir,'timeline.json'), JSON.stringify({shots:[{id:'S1',silentOk}]}));
    assert.deepEqual(inspect('assets/blackbird.mp4'), String(silentOk) === 'true' ? [[0,4]] : []);
  }
});

test('重复对白按双方可听区间交集核算，静音关键帧和原声替换窗不计', t => {
  const audit = project(t);
  const gain = points => points ? `overrides='[{"volume":${JSON.stringify(points)}}]'` : '';
  const overlap = (native, voice, video = '') => audit({
    video,
    audio: stem({at:0,trim:'0,4',attrs:gain(native)}) +
      `<section id="track_vo_main"><audio id="lead" at="0" src="assets/clip.mp4#t=0,4" ${gain(voice)}></audio></section>`,
  }).错误.filter(e => e.includes('重复对白')).join('');
  const zero = [[0,0],[4,0]];
  const head = [[0,1],[2,0],[4,0]], tail = [[0,0],[2,0],[4,1]];
  assert.equal(overlap(null,zero),'');
  assert.equal(overlap(zero,null),'');
  assert.equal(overlap(head,tail),'');
  assert.match(overlap(null,null),/重叠 4\.000s/u);
  assert.match(overlap(head,null,'data-replace-windows="0-1"'),/重叠 1\.000s/u);
});

test('母版音轨早停按画面范围和豁免计缺口，未测得时长或探测失败标未完成', async t => {
  const { auditMasterDigitalSilence } = await import('../源码/OpenFilm体检.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-short-audio-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const bins = resolveMediaBinaries();
  const file = path.join(dir, 'short.mp4');
  execFileSync(bins.ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=s=160x90:r=24:d=10',
    '-f','lavfi','-i','sine=sample_rate=48000:d=3','-c:v','libx264','-preset','ultrafast','-c:a','aac',file], {env:bins.env,windowsHide:true});
  const inspect = (windows=[], probe) => auditMasterDigitalSilence(bins,file,windows,probe);
  assert.match(inspect().errors.join(''),/3\.000–8\.500s/u);
  assert.deepEqual(inspect([[3,10]]).errors,[]);
  assert.equal(inspect([[3,10]]).status,'passed');
  const p = {hasAudio:true,duration:10,videoDuration:10,videoStartTime:1,audioStartTime:3,audioDuration:8};
  assert.match(inspect([],p).errors.join(''),/0\.500–2\.000s/u);
  assert.equal(inspect([],{...p,audioStartTime:1,audioDuration:8.05}).status,'blocked');
  assert.equal(inspect([],{...p,audioStartTime:1,audioDuration:8.051}).status,'passed');
  const unknown = inspect([],{...p,audioStartTime:1,audioDuration:0});
  assert.deepEqual(unknown.errors,[]);
  assert.equal(unknown.status,'incomplete');
  assert.equal(auditMasterDigitalSilence(bins,path.join(dir,'missing.mp4')).status,'incomplete');
});

test('声场预检不虚构未开启的侧链降幅，低音量配乐和不重叠轨不提示', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-snr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  execFileSync(bins.ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i','sine=d=2',path.join(dir,'tone.wav')], {env:bins.env,windowsHide:true});
  const warnings = (volume, at, mix = {}, extra = '') => {
    fs.writeFileSync(path.join(dir,'timeline.json'), JSON.stringify(mix));
    fs.writeFileSync(path.join(dir,'film.html'), `<film><section id="track_vo_main"><audio id="lead" src="tone.wav"></audio></section>
      <section id="track_bgm"><audio id="bed" src="tone.wav" at="${at}" volume="${volume}" ${extra}></audio></section></film>`);
    return auditOpenFilmProjectDir(dir, {bins, checkVoiceTrim:false}).警告.filter(w => w.includes('人声配乐信噪比'));
  };
  assert.equal(warnings(1,0).length,1);
  assert.equal(warnings(1,0,{audioMix:{duckBgm:false}}).length,1);
  assert.equal(warnings(0.25,0).length,0);
  assert.equal(warnings(1,2).length,0);
  assert.equal(warnings(1,0,{},`overrides='[{"volume":[[0,0],[2,0]]}]'`).length,0);
  assert.match(warnings(1,0,{audioMix:{duckBgm:{splitBand:true}}}).join(''), /混音前.*核听侧链/u);
});

test('母版数字死寂对成品逐个核验，首尾、抽静和明确留白豁免，微弱底噪不阻断', async t => {
  const { auditMasterDigitalSilence } = await import('../源码/OpenFilm体检.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-silence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  const file = path.join(dir,'master.mp4');
  execFileSync(bins.ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=s=160x90:r=24:d=8',
    '-f','lavfi','-i','sine=sample_rate=48000:d=8','-c:v','libx264','-preset','ultrafast',
    '-af',"volume='if(between(t,1,1.8)+between(t,3,3.8)+between(t,0,0.45)+between(t,6.6,8),0,if(between(t,5,5.8),0.0001,1))':eval=frame",
    '-c:a','aac','-b:a','192k',file], {env:bins.env,windowsHide:true});
  const inspect = exemptions => auditMasterDigitalSilence(bins,file,exemptions);
  const holes = inspect([]);
  assert.equal(holes.errors.length,2,JSON.stringify(holes));
  assert.match(holes.errors.join(''), /死寂.*1\./u);
  assert.equal(inspect([[0.9,2]]).errors.length,1);
  fs.writeFileSync(path.join(dir,'film.html'), '<film><section id="track_main_picture"><video id="S1" src="master.mp4#t=0,2" muted data-silent-ok="true"></video></section></film>');
  fs.writeFileSync(path.join(dir,'timeline.json'), JSON.stringify({audioMix:{silenceDrops:[{at:3,durationSec:0.8,tracks:'all'}]}}));
  const master = auditOpenFilmProjectDir(dir,{tier:'master',bins});
  assert.deepEqual(inspect(master.静音豁免区间).errors,[]);
  const missing = auditMasterDigitalSilence(bins,path.join(dir,'absent.mp4'));
  assert.deepEqual(missing.errors,[]);
  assert.match(missing.warnings.join(''),/检测未完成/u);
});

test('仅对已标明形变风险的镜头提示变速和继承光流，显式覆盖有效', () => {
  const inspect = video => auditTimelineFilterAndSpeedHazards({
    retime: 'optical_flow', shots: [{ id: 'S1', video: { src: 'clip.mp4', ...video } }],
  });
  assert.deepEqual(inspect({ speed: 0.9 }), []);
  assert.deepEqual(inspect({ morphHazard: true, speed: 1, retime: 'preserve_sync' }), []);
  assert.deepEqual(inspect({ morphHazard: true, speed: 1, allowOpticalFlow: true }), []);
  const warnings = inspect({ morphHazard: true, speed: 0.9 });
  assert.ok(warnings.some(w => /突变.*S1.*0\.9/u.test(w)), JSON.stringify(warnings));
  assert.ok(warnings.some(w => /光流.*S1/u.test(w)), JSON.stringify(warnings));
});

test('工程体检以当前活动镜头实际速度为准，手工恢复 1 倍即不再提醒', t => {
  const audit = project(t);
  const inspect = (video, speed) => audit({ video, shots: [{ id: 'S1', video: { src: 'assets/clip.mp4', morphHazard: true, speed } }] });
  const slow = inspect('speed="0.9"', 1);
  assert.equal(slow.状态, 'passed');
  assert.ok(slow.警告.some(w => /突变.*S1.*0\.9/u.test(w)), JSON.stringify(slow.警告));
  for (const control of ['speed="1"', 'disabled']) {
    assert.ok(!inspect(control, 0.9).警告.some(w => w.includes('突变')));
  }
});

function replacementProbe(t, tailSec = 0.3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-tail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  execFileSync(bins.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
    '-af', 'apad=pad_dur=' + tailSec, path.join(dir, 'v.wav'),
  ], { env: bins.env, windowsHide: true });
  return (end, { attrs = '', replace = true, trimOk = false, track = '', id = 'line', extra = [], replaceWindow = [0, 2] } = {}) => {
    const voice = { id, src: 'v.wav', trimOk, ...(replace ? { replaceWindow } : {}) };
    const shots = [{ id: 'S1', ...(track ? {} : { voice }) }];
    const audioTracks = track ? [{ ...voice, track, anchorShotId:'S1' }] : undefined;
    fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({ shots: [...shots, ...extra], audioTracks }));
    fs.writeFileSync(path.join(dir, 'film.html'), '<film><section id="track_vo_main"><audio id="' + id + '" src="v.wav#t=0,' + end + '" ' + attrs + '></audio></section></film>');
    const r = auditOpenFilmProjectDir(dir, { bins, checkVoiceLoudness: false, checkDigitalSilence: false });
    assert.deepEqual(r.错误, []);
    return r.警告.filter(w => w.includes('替音护尾'));
  };
}

test('局部替音按实际播放时间核对尾静音，豁免已核听、非替音与停用片段', t => {
  const check = replacementProbe(t);
  assert.match(check(1.08).join(''), /line.*0\.080s/u);
  assert.equal(check(1.119).length, 1);
  assert.equal(check(1.08, { track: 'vo_main' }).length, 1);
  assert.equal(check(1.12, { attrs: 'speed="1.05"' }).length, 1);
  for (const end of [1.12, 1.15, 1.2]) assert.deepEqual(check(end), []);
  for (const opts of [{ trimOk: true }, { replace: false }, { attrs: 'disabled' }, { attrs: 'muted' }, { attrs: 'speed="0.5"' }]) {
    assert.deepEqual(check(1.08, opts), []);
  }
});

test('局部替音的真实 ID 不被另一镜默认别名或配乐的 trimOk 遮蔽', t => {
  const check = replacementProbe(t);
  for (const track of ['bgm', 'vo_main']) {
    const extra = [{ id:'S2', voice:{ id:'other', src:'v.wav', track, trimOk:true } }];
    assert.match(check(1.08, { id:'vo_S2', extra }).join(''), /vo_S2.*0\.080s/u);
  }
});

test('局部替音识别编译到主对白的 dialogue 轨，普通配乐不按对白检查', t => {
  const check = replacementProbe(t);
  assert.match(check(1.08, { track:'dialogue' }).join(''), /line.*0\.080s/u);
  assert.deepEqual(check(1.08, { track:'dialogue', trimOk:true }), []);
  for (const track of ['bgm', 'voice_bgm']) assert.deepEqual(check(1.08, { track }), []);
});

test('局部替音无可测尾静音时只提示核听，已核听和非替音照常豁免', t => {
  const check = replacementProbe(t, 0);
  assert.match(check(1).join(''), /替音护尾待核.*未测得连续 30ms/u);
  assert.deepEqual(check(1, { trimOk:true }), []);
  assert.deepEqual(check(1, { replace:false }), []);
  const clipped = replacementProbe(t);
  assert.match(clipped(1.02).join(''), /替音护尾待核/u);
});

test('局部替音末 20ms 的负无穷 RMS 识别为数字静音，仍不足 30ms', t => {
  const check = replacementProbe(t, 0.02);
  assert.match(check(1.02).join(''), /替音护尾待核.*末 20ms.*静音/u);
});

test('局部替音仅在能识别的声明窗内检查，分轨支持按锚点补齐窗长', t => {
  const check = replacementProbe(t);
  assert.equal(check(1.08, { replaceWindow: { start:0, end:1.1 } }).length, 1);
  assert.equal(check(1.08, { track:'dialogue', replaceWindow: { start:0 } }).length, 1);
  for (const replaceWindow of [{}, true, [1, 0], [-1, 0], { start:1 }, [0], { start: 'x', end:2 }]) {
    assert.deepEqual(check(1.08, { replaceWindow }), []);
  }
});

test('竖屏重构按实播源比例、镜头覆盖和全局 fitMode 判定黑边风险', t => {
  const audit = project(t);
  const inspect = (shot = {}, opts = {}) => audit({
    width: 1080, height: 1920, shots: [{ id: 'S1', video: { src: 'assets/clip.mp4' }, ...shot }], ...opts,
  }).警告.filter(w => w.includes('竖屏补黑边'));
  assert.match(inspect().join(''), /S1.*160x90.*1080x1920/u);
  assert.equal(inspect({ fitMode:'contain' }, { fitMode:'cover' }).length, 1);
  assert.deepEqual(inspect({}, { fitMode:'cover' }), []);
  assert.deepEqual(inspect({ reframe: { cropTrack: [{ t:0, cx:0.5, cy:0.6 }] } }), []);
  assert.deepEqual(inspect({}, { video:'disabled' }), []);
  assert.deepEqual(inspect({}, { width:1920, height:1080 }), []);
});

test('平台核验按实测像素拦截冒充 1080p 的 480p 成片，720p 达到底线', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-release-dim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bins = resolveMediaBinaries();
  for (const [size, low] of [['854x480', true], ['720x1280', false], ['720x1200', false]]) {
    const file = 'EP01_1080p_' + size + '.mp4';
    execFileSync(bins.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=' + size + ':r=24:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, file),
    ], { env: bins.env, windowsHide: true });
    const report = await 核验平台发布包({ dir, id:'PJ315' }, { 视频:file });
    assert.equal(report.错误.some(w => w.includes('分辨率不达标P0') && w.includes(size)), low);
    assert.equal(report.警告.some(w => w.includes('竖屏画幅偏差') && w.includes(size)), size === '720x1200');
    assert.equal(report.状态, low ? 'blocked' : 'passed');
  }
});

test('发布核验输出不能覆盖工程页面、分轨、他稿或空白文件，同项目同类报告仍可复写',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-doc-out-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {ffmpeg,env}=resolveMediaBinaries();
  const file='EP01.mp4';
  execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=black:s=1280x720:d=1','-c:v','libx264','-preset','ultrafast',path.join(dir,file)],{env,windowsHide:true});
  const run=输出=>核验平台发布包({dir,id:'PJ315'},{视频:file,输出});
  const lost=[];
  for (const [name,body] of [['film.html','<video src="EP01.mp4"></video>'],['stems/master.wav','RIFF....WAVE'],['剧本.md','# 本集剧本'],['空文件.md',''],['同标题手稿.md','# PJ315 多平台成片发布核验单\n\n随手记，勿覆盖'],['旧项目.md','# PJ316 多平台成片发布核验单\n']]) {
    const dst=path.join(dir,name);
    fs.mkdirSync(path.dirname(dst),{recursive:true});
    fs.writeFileSync(dst,body);
    await run(name).catch(e=>assert.match(e.message,/覆盖|覆写/u));
    if(fs.readFileSync(dst,'utf8')!==body)lost.push(name);
  }
  assert.deepEqual(lost,[]);
  await run('报告.md');
  await run('报告.md');
  assert.match(fs.readFileSync(path.join(dir,'报告.md'),'utf8'),/^# PJ315 多平台成片发布核验单/u);
});

test('终审回执单源契约：工程根 final_review.json 为唯一工作真源，误放 exports/ 报 pending 且校验归档 rootSha256', t => {
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openfilm-root-review-'));
  t.after(() => fs.rmSync(projDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(projDir, 'exports'), { recursive: true });

  const cleanSha = SHA('clean-mp4');
  const subSha = SHA('sub-mp4');
  const outputs = { cleanMaster: { sha256: cleanSha }, subMaster: { sha256: subSha } };
  const handoff = { status: 'passed', digest: SHA('handoff-digest'), beats: [], comments: [] };
  const baseReceipt = {
    ...testObservation(outputs), reviewedBy: '独立盲审员',
    reviewedAt: '2026-12-17T20:00:00+08:00',
    verdict: 'PASS',
    handoffSha256: handoff.digest,
    masters: outputs,
    passes: { silentStory: true, isolatedAudio: true, continuousPlayback: true },
    beats: [],
    comments: [],
  };

  // 1) 仅放 exports/final_review.json 而缺工程根回执 -> pending 且指明唯一工作真源
  fs.writeFileSync(path.join(projDir, 'exports', 'final_review.json'), JSON.stringify(baseReceipt), 'utf8');
  const misplaced = auditOpenFilmReleaseEvidence({ ...reviewContext, projDir, handoff, outputs });
  assert.equal(misplaced.status, 'pending');
  assert.match(misplaced.errors.join('\n'), /唯一工作真源.*exports\/final_review\.json/u);

  // 2) 工程根写入真源后通过，归档副本附加合法 rootSha256 可透传，损坏 rootSha256 被拦截
  const rootBytes = Buffer.from(JSON.stringify(baseReceipt, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'final_review.json'), rootBytes);
  const rootOk = auditOpenFilmReleaseEvidence({ ...reviewContext, projDir, handoff, outputs });
  assert.equal(rootOk.status, 'passed', rootOk.errors.join('\n'));

  const rootSha256 = SHA(rootBytes);
  fs.writeFileSync(
    path.join(projDir, 'exports', 'final_review.json'),
    JSON.stringify({ ...baseReceipt, rootSha256 }, null, 2) + '\n',
    'utf8',
  );
  const archivedOk = auditOpenFilmReleaseEvidence({ ...reviewContext,
    projDir,
    handoff,
    outputs,
    receiptFile: 'exports/final_review.json',
  });
  assert.equal(archivedOk.status, 'passed', archivedOk.errors.join('\n'));
  assert.equal(archivedOk.review.rootSha256, rootSha256);

  const badRootSha = auditOpenFilmReleaseEvidence({ ...reviewContext,
    projDir,
    handoff,
    outputs,
    receipt: { ...baseReceipt, rootSha256: 'invalid-sha' },
  });
  assert.equal(badRootSha.status, 'blocked');
  assert.match(badRootSha.errors.join('\n'), /rootSha256/u);
});
