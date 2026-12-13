import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEpisodeProjectResidue } from '../源码/后期/收尾清理.mjs';

const raw = '项目/生产过程/回片素材';
const archive = '项目/生产过程/制作准备/Toonflow工作区/02_回片';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = (rel, data) => {
    const full = path.join(root, rel);
    if (data !== undefined) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, data);
    }
    return full;
  };
  const link = (rel, target) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.symlinkSync(file(target), file(rel), process.platform === 'win32' ? 'junction' : 'dir');
  };
  const clean = (dryRun, episode = '工程', planSha256) => cleanEpisodeProjectResidue({
    projDir: file('项目'), episodeProjDir: file(episode), dryRun, planSha256,
  });
  file('工程/film.html', '<video src="assets/used.mp4"></video>');
  return { file, link, clean };
}

for (const [alias, target] of [
  ['assets', 'outside.mp4'],
  ['.pipeline-cache', 'render.mp4'],
  ['.pipeline-cache/frames', 'render.mp4'],
  ['.openfilm', 'cache/copy.bin'],
  ['.openfilm/cache', 'copy.bin'],
  ['.openfilm/logs/deep', 'copy.bin'],
  ['exports/preview', 'render_provenance.json'],
]) {
  test('清理前拒绝工程目录映射，且同批其他文件保留 · ' + alias, t => {
    const { file, link, clean } = fixture(t);
    const external = file('外部/' + target, 'external');
    const local = file(alias === 'assets' ? '工程/.pipeline-cache/preview.tmp' : '工程/assets/old.mp4', 'local');
    link('工程/' + alias, '外部');
    for (const dry of [false, true]) {
      try {
        assert.throws(() => clean(dry), /目录映射|链接/u);
      } finally {
        assert.equal(fs.existsSync(external), true, '不得删除映射到的外部文件');
        assert.equal(fs.existsSync(local), true, '发现危险项前不得删除排在前面的普通文件');
      }
    }
  });
}

test('工程根和根的祖先均不允许穿过映射', t => {
  const { file, link, clean } = fixture(t);
  const old = file('工程/assets/old.mp4', 'keep');
  link('别名', '工程');
  link('父别名', '.');
  for (const episode of ['别名', '父别名/工程']) {
    assert.throws(() => clean(false, episode), /目录映射|链接/u);
    assert.equal(fs.readFileSync(old, 'utf8'), 'keep');
  }
});

test('中转与归档路径校验失败时，工程里的零引用素材和缓存也不得先删', t => {
  const { file, link, clean } = fixture(t);
  const old = file('工程/assets/old.mp4', 'keep');
  const cache = file('工程/.openfilm/chat/old.txt', 'keep');
  const original = file(raw + '/一/a.mp4', 'original');
  link(archive, raw);
  assert.throws(() => clean(false), /目录映射|链接/u);
  for (const f of [old, cache, original]) assert.equal(fs.existsSync(f), true, f);
});

test('中转批次深层映射不能进入待删除目录', t => {
  const { file, link, clean } = fixture(t);
  const first = file(raw + '/一/a.mp4', 'original');
  file(archive + '/a.mp4', 'original');
  file('外部/a.mp4', 'original');
  link(raw + '/二/深层', '外部');
  assert.throws(() => clean(false), /目录映射|链接/u);
  assert.equal(fs.existsSync(first), true);
});

test('安全工程演练与执行清单一致，保留已引用资产、元数据、归档和未匹配原片', t => {
  const { file, clean } = fixture(t);
  const keep = ['工程/assets/used.mp4', '工程/.pipeline-cache/meta/k.json', '工程/.pipeline-cache/meta/n.md',
    raw + '/二/b.mp4', archive + '/a.mp4'];
  const drop = ['工程/assets/old.mp4', '工程/.pipeline-cache/temp/a.bin', '工程/.openfilm/cache/s/a.bin',
    '工程/.openfilm/chat/thread', '工程/.openfilm/logs/r.log', raw + '/一/嵌套/a.mp4'];
  for (const rel of [...keep, ...drop]) file(rel, 'abc');
  const plan = clean(true);
  assert.equal(plan.freedBytes, 3 * drop.length);
  for (const rel of drop) assert.equal(fs.existsSync(file(rel)), true);
  assert.deepEqual(clean(false, '工程', plan.planSha256), { ...plan, dryRun: false });
  for (const rel of keep) assert.equal(fs.readFileSync(file(rel), 'utf8'), 'abc');
  for (const rel of [...drop, raw + '/一', '工程/.pipeline-cache/temp', '工程/.openfilm/cache']) {
    assert.equal(fs.existsSync(file(rel)), false, rel);
  }
});

test('计划中途目录被替换为联接，整批复核先于第一项删除', t => {
  const { file, link, clean } = fixture(t);
  const old = file('工程/assets/old.mp4', 'original');
  const outside = file('外部/old.mp4', 'outside');
  const later = file('工程/.openfilm/logs/深层/日志.txt', 'keep');
  const read = fs.readdirSync;
  let changed = false;
  t.mock.method(fs, 'readdirSync', (dir, ...args) => {
    if (!changed && dir === file('工程/.openfilm/logs')) {
      changed = true;
      fs.renameSync(file('工程/assets'), file('工程/保存'));
      link('工程/assets', '外部');
    }
    return read(dir, ...args);
  });
  assert.throws(() => clean(false), /目录映射|链接/u);
  assert.equal(changed, true);
  assert.equal(fs.readFileSync(old, 'utf8'), 'outside');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside');
  assert.equal(fs.readFileSync(file('工程/保存/old.mp4'), 'utf8'), 'original');
  assert.equal(fs.readFileSync(later, 'utf8'), 'keep');
});

test('执行时新写入缓存的文件不属于计划，不得递归清空', t => {
  const { file, clean } = fixture(t);
  const stale = file('工程/.openfilm/cache/old.bin', 'old');
  const unlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', target => {
    if (target === stale) file('工程/.openfilm/cache/new.bin', 'new');
    return unlink(target);
  });
  clean(false, '工程', clean(true).planSha256);
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.readFileSync(file('工程/.openfilm/cache/new.bin'), 'utf8'), 'new');
});

test('工程引用兼容大小写和 URL 转义，保留含百分号的原文件名，演练与执行一致', t => {
  const { file, clean } = fixture(t);
  const keep = ['Hero.mp4', '上海 外景.MOV', 'cut 02.wav', 'cut%2002.wav', '序章 #1.mp3', '海风.ogg'];
  for (const name of keep) file('工程/assets/' + name, 'keep');
  const stale = file('工程/assets/retired.mp4', 'old');
  file('工程/film.html', '<p>100% %zz</p><video src="assets/hero.mp4#t=1,2"></video>');
  file('工程/timeline.json', JSON.stringify({ src: 'assets/' + encodeURIComponent('上海 外景.mov') }));
  file('工程/.pipeline-cache/compiled_plan.json', JSON.stringify({ src: 'assets/cut%2002.wav' }));
  file('工程/exports/render_provenance.json', JSON.stringify({ src: 'assets/序章%20%231.mp3' }));
  file('工程/exports/preview/render_provenance.json', JSON.stringify({ src: 'assets/' + encodeURIComponent('海风.ogg').toLowerCase() }));
  const plan = clean(true);
  assert.deepEqual(plan.unreferencedAssets, [{ file: 'assets/retired.mp4', bytes: 3 }]);
  assert.equal(plan.freedBytes, 3);
  assert.ok(fs.existsSync(stale));
  assert.deepEqual(clean(false, '工程', plan.planSha256), { ...plan, dryRun: false });
  assert.equal(fs.existsSync(stale), false);
  for (const name of keep) assert.equal(fs.readFileSync(file('工程/assets/' + name), 'utf8'), 'keep');
});

test('清理按 OpenFilm 原生依赖保留页面、样式、脚本与转义文件名，仅删真正闲置资产', t => {
  const { file, clean } = fixture(t);
  file('工程/film.html', '<iframe src="pages/hud.html"></iframe><video src="assets/A&amp;B.mp4"></video>');
  file('工程/pages/hud.html', '<img src="../assets/logo.png"><link href="skin.css"><script src="init.js"></script>');
  file('工程/pages/skin.css', 'body { background: url("../assets/玻璃%20底.png") }');
  file('工程/pages/init.js', 'const stem = "../assets/hit.wav";');
  const names = ['A&B.mp4', 'logo.png', '玻璃 底.png', 'hit.wav'];
  for (const name of names) file('工程/assets/' + name, 'keep');
  const old = file('工程/assets/gone.bin', 'old');
  const plan = clean(true);
  assert.deepEqual(plan.unreferencedAssets, [{ file: 'assets/gone.bin', bytes: 3 }]);
  assert.deepEqual(clean(false, '工程', plan.planSha256), { ...plan, dryRun: false });
  assert.equal(fs.existsSync(old), false);
  for (const name of names) assert.equal(fs.readFileSync(file('工程/assets/' + name), 'utf8'), 'keep');
});

for (const [label, code] of [
  ['相对页面路径', 'img.src="assets/logo.png"'],
  ['拼接路径', 'img.src="assets/"+k+".png"'],
  ['设置属性', 'img.setAttribute("src",url())'],
]) {
  test('清理不猜测脚本运行时使用的路径 · ' + label, t => {
    const { file, clean } = fixture(t);
    file('工程/film.html', '<script src="pages/init.js"></script>');
    file('工程/pages/init.js', code);
    const keep = ['assets/logo.png', '.pipeline-cache/live.wav', '.openfilm/cache/render.mp4'];
    for (const rel of keep) file('工程/' + rel, 'keep');
    const plan = clean(true);
    assert.equal(plan.freedBytes, 0);
    assert.equal(plan.episodeCleanupSkipped, 'unresolved_references');
    assert.deepEqual(clean(false, '工程', plan.planSha256), { ...plan, dryRun:false });
    for (const rel of keep) assert.equal(fs.readFileSync(file('工程/' + rel),'utf8'),'keep');
  });
}

test('即使没有 assets，主页面、嵌套样式和计划引用的缓存也不得被删除', t => {
  const { file, clean } = fixture(t);
  file('工程/film.html', '<video src=".pipeline-cache/v.mp4"></video><link href="pages/main.css">');
  file('工程/pages/main.css', 'body{background:url("../.openfilm/cache/a%20b.png")}');
  file('工程/timeline.json', JSON.stringify({ src: '.pipeline-cache/audio/line.wav' }));
  const keep = ['.pipeline-cache/v.mp4', '.pipeline-cache/audio/line.wav', '.openfilm/cache/a b.png'];
  for (const rel of keep) file('工程/' + rel, 'keep');
  const old = file('工程/.pipeline-cache/old.wav', 'old');
  const plan = clean(true);
  assert.equal(plan.freedBytes, 3);
  assert.deepEqual(clean(false, '工程', plan.planSha256), { ...plan, dryRun:false });
  for (const rel of keep) assert.equal(fs.readFileSync(file('工程/' + rel),'utf8'),'keep');
  assert.equal(fs.existsSync(old), false);
});

test('清理参数只接受布尔值，空值不代表已确认执行', t => {
  const { file, clean } = fixture(t);
  const stale = file('工程/assets/inactive.wav', 'keep');
  for (const value of [null, 0, '', 'false']) assert.throws(() => clean(value), /dryRun/);
  assert.equal(fs.readFileSync(stale, 'utf8'), 'keep');
  assert.equal(clean(undefined).dryRun, true);
});

for (const [rel, content] of [
  ['timeline.json', '{"src":"assets/\\u006cogo.png"}'],
  ['.pipeline-cache/compiled_plan.json', '{"src":"assets/lo'],
  ['film.html', '<style>body{background:url("./assets/\\6c ogo.png")}</style>'],
  ['style.css', 'body{background:url("./assets/\\6c ogo.png")}'],
]) {
  test('清理保留转义引用或无法还原引用的素材 · ' + rel, t => {
    const { file, clean } = fixture(t);
    if (rel.endsWith('.css')) file('工程/film.html', '<link href="style.css">');
    file('工程/' + rel, content);
    const keep = file('工程/assets/logo.png', 'keep');
    assert.deepEqual(clean(true).unreferencedAssets, []);
    clean(false, '工程', clean(true).planSha256);
    assert.equal(fs.readFileSync(keep, 'utf8'), 'keep');
  });
}

test('副时间线专用素材仍受保护', t => {
  const { file, clean } = fixture(t);
  file('工程/assets/used.mp4', 'used');
  file('工程/timelines/手工/film.html', '<audio src="../../assets/mix.wav"></audio>');
  const special = file('工程/assets/mix.wav', 'keep');
  assert.deepEqual(clean(true).unreferencedAssets, []);
  clean(false, '工程', clean(true).planSha256);
  assert.equal(fs.readFileSync(special, 'utf8'), 'keep');
});

for (const [label, page] of [
  ['依赖页缺失', null],
  ['嵌套引用越出工程目录', '<iframe src="../../外部/film.html"></iframe>'],
  ['无法解析的嵌套路径', '<script src="bad%xx.js"></script>'],
  ['嵌套脚本动态生成素材路径', '<script>img.src = makePath();</script>'],
  ['主页面动态生成素材路径', '<script>fetch(makePath())</script>'],
]) {
  test('依赖不明时保留全部素材 · ' + label, t => {
    const { file, clean } = fixture(t);
    const main = label.startsWith('主页面');
    file('工程/film.html', main ? page : '<iframe src="pages/hud.html"></iframe>');
    if (page && !main) file('工程/pages/hud.html', page);
    const unused = file('工程/assets/held.bin', 'keep');
    assert.deepEqual(clean(true).unreferencedAssets, []);
    clean(false, '工程', clean(true).planSha256);
    assert.equal(fs.readFileSync(unused, 'utf8'), 'keep');
  });
}

test('嵌套页面经过联接时不得读取工程外的内容或判素材闲置', t => {
  const { file, link, clean } = fixture(t);
  file('工程/film.html', '<iframe src="pages/hud.html"></iframe>');
  file('工程/pages/hud.html', '<script src="alias/unsafe.js"></script>');
  const external = file('外部/unsafe.js', 'const icon = "../../assets/logo.png";');
  link('工程/pages/alias', '外部');
  const asset = file('工程/assets/logo.png', 'keep');
  let readOutside = false;
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (String(target).endsWith('unsafe.js')) readOutside = true;
    return read(target, ...args);
  });
  for (const dry of [true, false]) {
    try {
      assert.deepEqual(clean(dry).unreferencedAssets, []);
    } catch (error) {
      assert.match(error.message, /链接|目录映射/u);
    }
  }
  assert.equal(readOutside, false);
  assert.equal(fs.readFileSync(asset, 'utf8'), 'keep');
  assert.ok(fs.existsSync(external));
});

test('清理前能识别普通数字无法分开的文件编号，保留整批', t => {
  const { file, clean } = fixture(t);
  const first = file('工程/assets/before.mp4', 'abc');
  const old = file('工程/assets/old.mp4', 'keep');
  const report = clean(true);
  assert.equal(report.freedBytes, 7);
  assert.doesNotThrow(() => JSON.stringify(report));
  const original = fs.lstatSync;
  const a = 2n ** 57n + 1n, b = a + 1n;
  assert.equal(Number(a), Number(b));
  let reads = 0;
  t.mock.method(fs, 'lstatSync', (name, opts) => {
    const stat = original(name, opts);
    if (name === old && stat) {
      // 枚举和登记时尚未替换，整批复查时换成同大小、同时间的另一个文件。
      const id = ++reads <= 2 ? a : b;
      stat.ino = opts?.bigint ? id : Number(id);
    }
    return stat;
  });
  assert.throws(() => clean(false), /清理目标已变动/u);
  assert.equal(fs.readFileSync(first, 'utf8'), 'abc');
  assert.equal(fs.readFileSync(old, 'utf8'), 'keep');
});
