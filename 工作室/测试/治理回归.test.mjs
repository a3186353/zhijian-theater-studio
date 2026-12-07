import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkOiioiiManifestAndRemote,
  checkToonflowCanvases,
  DEFAULT_LEAKED_META_RE,
  findFragmentSecondRanges,
  LEAKED_META_WORDS,
  MAX_REF_AUDIO_SECONDS,
  pickOiioiiChecklistMarkdowns,
} from '../源码/verify_all_sync.mjs';
import { DEFAULT_PROMPT_POLICY } from '../源码/镜头正文.mjs';
import { checkHandoffSheets } from '../源码/同步检查.mjs';
import { 剥离分章头 } from '../源码/分场试写.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const POLICY = JSON.parse(fs.readFileSync(path.join(ROOT, '配置', '提示词策略.json'), 'utf8'));

function writeSilentWav(file, seconds, sampleRate = 8000) {
  const dataSize = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(44 + dataSize, 0x80);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  fs.writeFileSync(file, buf);
}

test('提示词策略.json 为唯一参数真源：保留中文主键并驱动预算、音频上限与元词表', () => {
  assert.equal(POLICY.创作硬顶, 4000);
  assert.equal(POLICY.目标长度上限, 4500);
  assert.equal(POLICY.本地长度上限, 5000);
  assert.deepEqual(POLICY.短镜推荐甜区, [350, 800]);
  assert.deepEqual(POLICY.长镜推荐甜区, [900, 1600]);
  assert.equal(Object.hasOwn(POLICY, '创作三档推荐预算'), false, '旧三档推荐预算必须删除');
  assert.deepEqual(DEFAULT_PROMPT_POLICY.短镜推荐甜区, POLICY.短镜推荐甜区);
  assert.equal(MAX_REF_AUDIO_SECONDS, POLICY.参考音频总长上限秒);
  assert.deepEqual([...LEAKED_META_WORDS], POLICY.通用泄露元词表);
  for (const w of POLICY.通用泄露元词表) assert.equal(DEFAULT_LEAKED_META_RE.test(`镜头里出现${w}。`), true, `应拦截 ${w}`);
  assert.equal(DEFAULT_LEAKED_META_RE.test('田啸压低重心，树皮碎屑随呼吸震落。'), false);
});

test('SYNC-02：碎秒表（跨度 < 1s）在识别与 Toonflow/OiiOii 门禁中均被硬阻断，整秒节拍放行', () => {
  assert.deepEqual(findFragmentSecondRanges('0–0.4s 抬手；0.4–1.2s 前冲'), ['0–0.4s', '0.4–1.2s']);
  assert.deepEqual(findFragmentSecondRanges('0–3s 潜行，3–6秒 扎眼，6.0–8.0s 弃木'), []);
  assert.deepEqual(findFragmentSecondRanges('【00.0–01.0 秒｜动作槽1】'), []);

  const tfDir = fs.mkdtempSync(path.join(os.tmpdir(), '碎秒画布-'));
  try {
    fs.writeFileSync(path.join(tfDir, '48 制作｜正剧第9集_测试.json'), JSON.stringify({
      toonflowCanvas: true,
      nodes: [{
        id: 'vg1',
        type: 'remote-videoGenerationNode',
        data: { label: 'EP9-S01｜测试', duration: 22, resolution: '720p', prompt: '0–0.4s 疾冲抬手，1–5s 侧身落地。' },
      }],
      edges: [],
    }), 'utf8');
    const tfRes = checkToonflowCanvases({ toonsDir: tfDir });
    assert.equal(tfRes.ok, false);
    assert.ok(tfRes.errors.some(e => e.includes('碎秒表') && e.includes('0–0.4s')), tfRes.errors.join('\n'));
  } finally {
    fs.rmSync(tfDir, { recursive: true, force: true });
  }

  const oiRes = checkOiioiiManifestAndRemote({
    draftsResult: { mapping: [{ seg: 'EP9-S02', client_id: 'c1', oiioiiAssetId: 'a1', status: 'empty', duration: 8, resolution: '1080p', model: 'magi2', refUris: [] }] },
    composition: { nodes: [{ client_id: 'c1', prompt: '0.2–0.8s 猛然抬头，1.0–4.0s 迈步。', generation_config: { duration: 8, resolution: '1080p', model_version: 'magi2' }, references: [] }] },
  });
  assert.equal(oiRes.ok, false);
  assert.ok(oiRes.errors.some(e => e.includes('碎秒表') && e.includes('0.2–0.8s')), oiRes.errors.join('\n'));
});

test('CODE-07：OiiOii 手点入口优先挑手点清单，排除 README/说明类文档', () => {
  const names = ['README.md', '00_说明.md', '00_前五集20个短段OiiOii备稿与手点清单.md', 'oiioii_drafts_result.json'];
  assert.equal(pickOiioiiChecklistMarkdowns(names)[0], '00_前五集20个短段OiiOii备稿与手点清单.md');
  assert.deepEqual(pickOiioiiChecklistMarkdowns(['README.md', 'readme.MD']), []);
});

test('CODE-06：手点交接单挂载超 15s 参考音频被拦截，合规音频放行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '交接单音频-'));
  try {
    const sheetDir = path.join(dir, '制作资料', '剧本', '第1集');
    fs.mkdirSync(sheetDir, { recursive: true });
    writeSilentWav(path.join(sheetDir, '长样音.wav'), 16);
    writeSilentWav(path.join(sheetDir, '短样音.wav'), 3);
    fs.writeFileSync(path.join(sheetDir, '第1集_手点交接单.md'), '# 交接\n- [长](长样音.wav)\n- [短](<短样音.wav>)\n', 'utf8');
    const errors = []; const warnings = []; const passes = [];
    checkHandoffSheets({ dir }, errors, warnings, passes, {});
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], /参考音频超长.*长样音\.wav.*16\.000s > 15s/u);
    assert.ok(passes.some(p => p.includes('2 条')), passes.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NEW-06：分场试写剥离分章 YAML 头，只保留 ORIGINAL_BODY_START 后正文', () => {
  const chapter = '---\ntitle: Ch004\nsha: abc\n---\n# 元数据\n<!-- ORIGINAL_BODY_START -->\n第一行正文\n第二行正文\n';
  assert.equal(剥离分章头(chapter), '第一行正文\n第二行正文\n');
  assert.equal(剥离分章头('---\na: 1\n---\n正文'), '正文');
});
