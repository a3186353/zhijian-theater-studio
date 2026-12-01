import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const WORKSPACE_ID = '7fe24591-3ecd-4144-9f02-4a9bb37909ec';
const BASE = 'f:/纸间剧场Studio/项目/IP004/生产过程/制作准备/2026-11-21_Toonflow整理副本';
const OIIOII_DIR = path.join(BASE, 'OiiOii短段手点入口');
const EP_BASE = 'f:/纸间剧场Studio/项目/IP004/制作资料/剧本';
const OIIOII_NODE = 'F:/oiioii-cli/runtime/node/node.exe';
const OIIOII_CLI = 'F:/oiioii-cli/npm/node_modules/@oiioii/cli/dist/cli.js';
const FFPROBE = 'D:/openfilm/resources/runtime/ffmpeg/ffprobe.exe';

let failures = 0;
function fail(msg) { console.error('FAIL:', msg); failures++; }

// 1. OiiOii points balance & live assets check
const ptsJson = JSON.parse(execFileSync(OIIOII_NODE, [OIIOII_CLI, '--json', 'points', 'balance'], { encoding: 'utf8' }));
const pts = ptsJson.data.points;
console.log('OiiOii points balance:', pts);
if (pts !== 15963) fail(`Points changed! Expected 15963, got ${pts}`);

const liveJson = JSON.parse(execFileSync(OIIOII_NODE, [OIIOII_CLI, '--json', 'workspace', 'assets', 'list', WORKSPACE_ID], { encoding: 'utf8' }));
const liveAssets = liveJson.data.assets;
console.log('OiiOii live assets count:', liveAssets.length);
if (liveAssets.length !== 26) fail(`Expected 26 live assets, got ${liveAssets.length}`);

const protectedIds = [
  'ae408524-bf06-50d1-8e6b-42bccc6c6c32',
  'dc2d7ce8-01ab-5d02-ae31-aa9ab08300a3',
  '78c31087-e130-5c6f-8126-40b0419836ba',
  '7c32f944-6278-5558-aea7-ba7a20c41af4',
  '939e2ef0-3968-5e27-bf66-2ab4f5e6c988',
  '5f972b0a-f840-532d-833c-ce6c2f34d74c'
];
for (const pid of protectedIds) {
  const a = liveAssets.find(x => x.assetId === pid);
  if (!a || !a.uri || !a.uri.startsWith('hogi://video/')) fail(`Protected node altered/missing: ${pid}`);
}
const emptyLive = liveAssets.filter(x => !x.uri || !x.uri.startsWith('hogi://video/'));
console.log('Protected GENERATED untouched: 6/6, Live empty count:', emptyLive.length);
if (emptyLive.length !== 20) fail(`Expected 20 empty live assets, got ${emptyLive.length}`);

// Check composition.json against live
const comp = JSON.parse(fs.readFileSync(path.join(OIIOII_DIR, 'oiioii_composition.json'), 'utf8'));
for (const a of liveAssets) {
  const cid = a.metadata && a.metadata['openApi.compositionClientId'];
  if (!cid || !comp.nodes.some(n => n.client_id === cid)) fail(`Live asset ${a.assetId} client_id ${cid} missing in oiioii_composition.json`);
}
const ep5s2Comp = comp.nodes.find(n => n.client_id === 'ep5_seg02');
if (ep5s2Comp.references.some(r => r.uri === 'hogi://image/mwtv13z8_79154c999cd8e6a1.jpg')) {
  fail('ep5_seg02 still references 083 in oiioii_composition.json');
}

// 2. Toonflow Canvases 42-45 audit
function checkVg(fn, vgId) {
  const c = JSON.parse(fs.readFileSync(path.join(BASE, fn), 'utf8'));
  const vg = c.nodes.find(n => n.id === vgId);
  if (!vg) return fail(`Missing vg ${vgId} in ${fn}`);
  if (vg.data.generateAudio !== false) fail(`${fn} ${vgId} generateAudio !== false`);
  const edges = c.edges.filter(e => e.target === vgId);
  const edgeIds = new Set(edges.map(e => e.source));
  let customPills = 0, rawInWrite = 0;
  const recon = [];
  for (const para of vg.data.promptModel) {
    let line = '';
    for (const tok of para) {
      if (tok.type === 'Write') {
        if (/\{\{ref \d+\}\}/.test(tok.text)) rawInWrite++;
        line += tok.text;
      } else if (tok.type === 'Custom') {
        customPills++;
        const mVal = tok.html.match(/data-value="(\{\{ref \d+\}\})"/);
        const mRef = tok.html.match(/data-reference-id="([^"]+)"/);
        if (!mVal || !mRef) fail(`Malformed Custom pill in ${vgId}`);
        const decoded = JSON.parse(decodeURIComponent(mRef[1]));
        if (!edgeIds.has(decoded[0])) fail(`Custom pill ref ${decoded[0]} has no incoming edge in ${vgId}`);
        line += mVal[1];
      }
    }
    recon.push(line);
  }
  const exact = recon.join('\n') === vg.data.prompt;
  if (!exact) fail(`${vgId} promptModel !== prompt`);
  if (customPills === 0 || rawInWrite > 0) fail(`${vgId} customPills=${customPills} rawInWrite=${rawInWrite}`);

  let imgMax = 0, imgTotal = 0, audioSum = 0;
  for (const e of edges) {
    const src = c.nodes.find(x => x.id === e.source);
    if (!src) { fail(`Dangling edge ${e.source}`); continue; }
    const u = (src.data.outputs?.image?.value?.url) || (src.data.outputs?.audio?.value?.url);
    const abs = path.join(BASE, u);
    if (!fs.existsSync(abs)) { fail(`Missing media file ${abs}`); continue; }
    const sz = fs.statSync(abs).size;
    if (src.type === 'remote-imageNode') {
      imgTotal += sz;
      if (sz > imgMax) imgMax = sz;
    } else if (src.type === 'remote-audioNode') {
      const d = parseFloat(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', abs], { encoding: 'utf8' }).trim());
      audioSum += d;
    }
  }
  if (imgMax > 10 * 1024 * 1024) fail(`${vgId} imgMax > 10MiB: ${imgMax}`);
  if (imgTotal > 50 * 1024 * 1024) fail(`${vgId} imgTotal > 50MiB: ${imgTotal}`);
  if (audioSum > 15.0) fail(`${vgId} audioSum > 15s: ${audioSum}`);
  console.log(`Toonflow ${fn.slice(0,2)} ${vgId.slice(0,8)}: OK | edges=${edges.length} customPills=${customPills} rawInWrite=${rawInWrite} exactMatch=${exact} genAudio=${vg.data.generateAudio} imgMax=${(imgMax/1048576).toFixed(2)}MiB imgTotal=${(imgTotal/1048576).toFixed(2)}MiB audioSum=${audioSum.toFixed(2)}s`);
}

checkVg('42 制作｜正剧第2集(2.0.0)_丢掉果肉的人.json', '4f4a7ba6-1ee6-4c8f-b0d6-dc15064fd822');
checkVg('45 制作｜正剧第5集(2.0.0)_代价与八十万倍.json', '477ae123-21ca-449b-9790-de3709cd0eb7');

for (const fn of ['42 制作｜正剧第2集(2.0.0)_丢掉果肉的人.json','43 制作｜正剧第3集(2.0.0)_仓库有粮他挨冻.json','44 制作｜正剧第4集(2.0.0)_黄果与旧洞.json','45 制作｜正剧第5集(2.0.0)_代价与八十万倍.json']) {
  const c = JSON.parse(fs.readFileSync(path.join(BASE, fn), 'utf8'));
  const epNum = fn.slice(0,2);
  for (const n of c.nodes) {
    const u = n.data?.outputs?.image?.value?.url || n.data?.outputs?.audio?.value?.url || n.data?.textPath;
    if (u && !u.startsWith('http') && !fs.existsSync(path.join(BASE, u))) fail(`Missing file in canvas ${epNum}: ${u}`);
    if (['43','44','45'].includes(epNum) && u && u.includes('UI_M01')) fail(`Stale UI_M01 node in canvas ${epNum}: ${n.id}`);
    if (epNum === '45' && u && (u.includes('S02-B') || u.includes('102秒_旧巴熊洞取火净底'))) fail(`Stale S02-B or 083 in canvas 45: ${n.id}`);
  }
}

// 3. Forbidden & Rich UI check across ALL 20 OiiOii empty prompts + 2 Toonflow VGs + 58 net .txt
const FORBIDDEN_CHECK = /(?:严禁|绝不(?:生成|出现|提前|带出|借用|混帧|切|让|泄露|遮挡|变|触碰|早于|凭空|先出|僵挂|把|给|向|做|混入|可凭空)|绝无|绝非|无任何|禁用|不生成|不另生成|不另添|交后期|废除|皮袄|大袄|紧拧|烧得|UI05|LIVE角标|弹幕|直播框|供裁取|H01|果皮能炼|069|背果兜|双眸骤然猛亮)/;

let forbiddenHits = 0;
for (const { client_id, prompt } of comp.nodes.filter(n => !protectedIds.some(pid => liveAssets.find(a => a.assetId === pid)?.metadata?.['openApi.compositionClientId'] === n.client_id))) {
  const m = prompt.match(FORBIDDEN_CHECK);
  if (m) { fail(`Forbidden in OiiOii ${client_id}: ${m[0]}`); forbiddenHits++; }
}
for (const [fn, vgId] of [['42 制作｜正剧第2集(2.0.0)_丢掉果肉的人.json','4f4a7ba6-1ee6-4c8f-b0d6-dc15064fd822'],['45 制作｜正剧第5集(2.0.0)_代价与八十万倍.json','477ae123-21ca-449b-9790-de3709cd0eb7']]) {
  const c = JSON.parse(fs.readFileSync(path.join(BASE, fn), 'utf8'));
  const m = c.nodes.find(n => n.id === vgId).data.prompt.match(FORBIDDEN_CHECK);
  if (m) { fail(`Forbidden in Toonflow ${vgId}: ${m[0]}`); forbiddenHits++; }
}

const hudTxtFiles = ['PR05_', 'RF01_', 'RF04_', 'ZC06_', 'FR01_', 'FR03_', 'CV02_', 'HT07_', 'HT08_'];
let txtCount = 0, richHudCount = 0;
for (const ep of ['第2集','第3集','第4集','第5集','第6集']) {
  const dir = path.join(EP_BASE, ep, '实送净稿_2.0.0');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.txt')).sort()) {
    txtCount++;
    const content = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = content.match(FORBIDDEN_CHECK);
    if (m) { fail(`Forbidden in ${ep}/${f}: ${m[0]}`); forbiddenHits++; }
    if (hudTxtFiles.some(p => f.startsWith(p))) {
      const ok = /磨砂/.test(content) && /描边光丝/.test(content) && /PBR/.test(content) && /(光尘|退净)/.test(content);
      if (!ok) fail(`Rich HUD check failed in ${ep}/${f}`);
      else richHudCount++;
    }
  }
}

// Check rich UI in OiiOii & Toonflow HUD nodes too
for (const cid of ['ep3_n1','ep4_n1','ep4_n1b','ep4_n5','ep5_n2']) {
  const p = comp.nodes.find(x => x.client_id === cid).prompt;
  const ok = /磨砂/.test(p) && /描边光丝/.test(p) && /PBR/.test(p) && /(光尘|退净)/.test(p);
  if (!ok) fail(`Rich HUD check failed in OiiOii ${cid}`);
}

console.log(`Scanned 58 txt files (${txtCount}), rich HUD txt (${richHudCount}/9), forbiddenHits=${forbiddenHits}, totalFailures=${failures}`);
if (failures > 0) process.exit(1);
console.log('ALL FINAL CHECKS PASSED SUCCESSFULLY!');
