#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { basename, dirname, join, resolve } from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSlotMappings } from '../源码/分集派生与核验.mjs';
import { parseScreenplayMarkdown } from '../源码/剧本解析.mjs';
import { auditScreenplayQuality, draftScreenplayHandoff } from '../源码/剧本体检.mjs';
import { auditBoundImageRefs, auditKeyframeImageGenNodes, checkArtPrompt, checkArtBoard, imageReadiness, imageTooLarge } from '../源码/制作送模四视图.mjs';
import { imageHeader, mimeFromPath } from '../源码/同步检查.mjs';
import { analyzeShotDirectingRisks, auditSequenceDirecting, reconcileScriptWithStoryboard } from '../源码/导演体检.mjs';
import { REVIEW_PASSES } from '../源码/后期/剪辑交接.mjs';
import { mediaReviewContract, parseMediaAuditReply } from '../源码/盲审打包与回填.mjs';
import { handoffFields, handoffNotes, observation } from '../源码/审片交接核验.mjs';
import { auditTimelineFilterAndSpeedHazards, collectFakeMontageWarnings, collectSubtitleWarnings } from '../源码/OpenFilm体检.mjs';
import { auditDirectorSheet, draftDirectorSheet } from '../源码/导演表核验.mjs';
import { auditVoiceTable } from '../源码/声线核验.mjs';
import { auditProductionCost } from '../源码/制片成本核验.mjs';
import { auditCharacterCard } from '../源码/角色卡核验.mjs';
import { auditChapterIndex } from '../源码/索引卡核验.mjs';
import { auditWorldStages, auditPropLedger } from '../源码/台账核验.mjs';
import { auditReuseIndex } from '../源码/原片索引核验.mjs';

const cardChecks = { 角色卡:auditCharacterCard, 逐章索引:auditChapterIndex, 世界观:auditWorldStages, 道具台账:auditPropLedger, 原片索引:auditReuseIndex,
  导演表:auditDirectorSheet, 声线表:auditVoiceTable, 制片成本:auditProductionCost };
const requireInput = (ok, message) => { if (!ok) throw Error(message); };
const hasText = x => typeof x === 'string' && x.trim();
const nonempty = x => Array.isArray(x) && x.length;
const finiteTime = x => Number.isFinite(x) && x >= 0;

function checkHappyWanRefTags({ channel, seg, refs }, errors) {
  if (channel !== 'oiioii_happywan' || !refs?.length) return;
  const slots = buildSlotMappings(refs.map(({mediaType}) => ({
    mediaType: ['image','audio','video'].includes(mediaType) ? mediaType : 'text',
  })));
  const seen = new Map();
  for (const [i, { mediaType, tag }] of refs.entries()) {
    if (slots[i].perTypeIndex == null) continue;
    const expected = slots[i].oiioiiTag;
    const match = typeof tag === 'string' && tag.normalize('NFKC').trim().match(/^@(图片|音频|视频)\s*(\d+)$/u);
    if (!match) continue;
    const slot = '@' + match[1] + Number(match[2]);
    const where = '[参考实绑] ' + seg + ' 附件' + (i + 1);
    if (seen.has(slot)) errors.push(where + ' 重复声明 ' + slot + '（附件' + seen.get(slot) + ' 已声明）');
    else seen.set(slot, i + 1);
    if (slot !== expected) errors.push(where + ' 标签 ' + tag.trim() + ' 与 ' + mediaType + ' 实绑顺序不符，应为 ' + expected);
  }
}

function screenplayContract() {
  const block = [
    '# 末班船',
    '> 单集因果链：船要离岸 → 小汐得证明票是真的 → 否则弟弟会被留在岸上',
    '## 场 1｜渡口 · 黄昏', '> **戏眼**：跳板已抬起，小汐用票上缺口与船工的票根对上。',
    '跳板升起，弟弟被拦在岸上。', '**小汐〔开口〕**　等等！', '**小汐〔闭口 OS〕**　缺口还在。', '[动作默演 2 秒] 两截纸严丝合缝，船工放下跳板。',
    '> **后期公播弹幕层**：', '> - 有声：看客「对上了！」', '> - 无声滚动：行人「快上船！」',
    '## 集末状态', '- 船工收回两截船票，姐弟同船。', '## 原著逐段对照',
    '| 行号 | 原著要点 | 处理 | 补桥落点 | 理由 |', '| --- | --- | --- | --- | --- |', '| L1 | 票根合缝 | 保留 | — | 解释船工为何放行 |',
  ];
  return { 分场格式: block.join('\n') };
}

// 逐条只读预检，不载入真实项目、发送附件、签发通过或替代付费门禁。
export function inspectDraft(r, imageDir = null) {
  const errors = [], warnings = [];
  let metrics;
  switch (r.专项) {
    case '编剧': {
      requireInput(hasText(r.script), '缺少 script 分场正文');
      const report = auditScreenplayQuality(r.script, {
        targetSec:r.targetSec, syncPolicy:r.syncPolicy, finalDraft:r.finalDraft, adaptations:r.adaptations, cast:r.cast,
      });
      errors.push(...report.错误);
      warnings.push(...report.警告);
      if (r.targetSec == null && !r.finalDraft) warnings.push('未指定 targetSec，未核目标时长');
      metrics = report.指标;
      break;
    }
    case '美术': {
      let images = r.images;
      if (images === undefined && imageDir && basename(imageDir) === '画风基准') {
        requireInput(!fs.lstatSync(imageDir).isSymbolicLink() && fs.realpathSync(imageDir) === resolve(imageDir), '画风基准目录不可经链接遍历');
        // 显式传入画风基准目录且未指定单图时才查全目录，不递归、不读取链接。
        const entries = fs.readdirSync(imageDir, { withFileTypes:true });
        if (entries.some(e => e.isFile() && /\.(?:webp|avif|gif|bmp|tiff?|heic)$/iu.test(e.name))) {
          warnings.push('画风基准另有未核格式，数量和尺寸只统计 PNG/JPEG。');
        }
        images = entries
          .filter(entry => entry.isFile() && /\.(?:png|jpe?g)$/iu.test(entry.name))
          .map(({ name }) => ({ name }));
        requireInput(images.length >= 1 && images.length <= 3, '画风基准目录需 1–3 张 PNG/JPEG，实有 ' + images.length + ' 张');
        warnings.push('画风基准请目检无字、无黑框及本剧画风。');
      }
      if (imageDir) imageDir = fs.realpathSync(imageDir);
      requireInput(nonempty(images) || (Array.isArray(images) && r.role === '立项首图' && hasText(r.prompt)
        && typeof r.ownerTag === 'string' && /^[A-Z][A-Z0-9_-]{1,39}-(?:CHAR|GRP)-\d+(?:@\d+(?:\.\d+){0,2})?$/u.test(r.ownerTag)), '缺少 images 送模图片');
      if (r.prompt !== undefined) requireInput(hasText(r.prompt), '生图 prompt 需非空文本');
      checkArtPrompt({ ...r, images }, errors, warnings);
      metrics = images.map(image => {
        const { name, base64, mime } = image;
        requireInput(hasText(name), '图片缺少 name');
        let bytes;
        if (imageDir && base64 === undefined) {
          requireInput(name === basename(name) && !/[\\/:]/u.test(name) && /\.(?:png|jpe?g)$/iu.test(name), '需图片目录内的单一文件名');
          const abs = fs.realpathSync(join(imageDir, name));
          requireInput(dirname(abs) === imageDir, '图片不在指定目录内');
          const stat = fs.statSync(abs);
          requireInput(stat.isFile() && !imageTooLarge(stat.size), '需要小于 10 MiB 的图片文件');
          bytes = fs.readFileSync(abs);
        } else {
          requireInput(hasText(base64), '图片需 base64 原始字节或显式 --图片目录');
          bytes = Buffer.from(base64, 'base64');
          requireInput(bytes.toString('base64') === base64, name + ' 图片编码无效');
        }
        const header = imageHeader(bytes);
        if (!header || mimeFromPath(name) !== header.type || (mime && mime !== header.type)) {
          errors.push(name + ' 仅支持扩展名和内容一致的 PNG/JPEG');
          return { name, bytes: bytes.length };
        }
        const status = imageReadiness(header.width, header.height, bytes.length);
        if (imageTooLarge(bytes.length)) errors.push(name + ' 须小于 10 MiB');
        if (status.belowMinDim300) errors.push(name + ' 短边不足 300px');
        else if (status.belowPreferred768) warnings.push(name + ' 短边小于推荐的 768px');
        if (!status.belowMinDim300) checkArtBoard(image, bytes, header, warnings);
        return { name, bytes: bytes.length, ...header, ...status };
      });
      break;
    }
    case '导演': {
      requireInput(nonempty(r.items), '缺少 items 分镜');
      for (const item of r.items) {
        requireInput(hasText(item.seg) && hasText(item.prompt) && Number.isFinite(item.duration) && item.duration > 0, '分镜需 seg、prompt、duration');
        requireInput(item.refs == null || (Array.isArray(item.refs) && item.refs.every(ref => ref && typeof ref === 'object' && !('absPath' in ref))), 'refs 只接收引用元数据，文件请用正式分镜工程核验');
        checkHappyWanRefTags(item, errors);
      }
      const shots = r.items.map(item => analyzeShotDirectingRisks(item, {
        syncPolicy: r.syncPolicy, explicitEmptyRefs: Array.isArray(item.refs) && item.refs.length === 0,
      }));
      const seq = auditSequenceDirecting(shots, r.items, { syncPolicy: r.syncPolicy });
      for (const result of [...shots, seq, auditBoundImageRefs(r.items)]) {
        errors.push(...result.errors);
        warnings.push(...result.warnings);
      }
      metrics = { shots: shots.length, ...seq.metrics };
      if (hasText(r.script)) {
        const parsed = parseScreenplayMarkdown(r.script, { syncPolicy: r.syncPolicy });
        if (!parsed.scenes.length) errors.push('无有效场次，无法核验台词');
        for (const d of parsed.danmakuIntrusionLines) errors.push('L' + d.lineNo + ' 弹幕混入正场');
        if (!parsed.scenes.length || parsed.danmakuIntrusionLines.length) break;
        const match = reconcileScriptWithStoryboard(r.script, r.items, r.syncPolicy, parsed);
        metrics.coveragePct = match.coveragePct;
        metrics.hasScriptDialogues = match.hasScriptDialogues;
        metrics.coverageSummary = match.coverageSummary;
        metrics.coverageScope = '只计正场台词，默演、触发与动作另看 actionReview';
        metrics.actionReview = match.actionReview;
        warnings.push(...match.actionReview.warnings);
        metrics.missingLines = match.missingDialogues.map(d => d.lineNo);
        errors.push(...match.secrecyErrors, ...match.voiceBindingErrors);
        warnings.push(...match.voiceBindingWarnings, ...match.modeSwitchWarnings);
        for (const v of match.speakerMismatchHints) errors.push('L' + v.lineNo + ' ' + v.seg + ' 说话人应为 ' + v.expectedSpeaker);
        if (match.missingCount) warnings.push('待核销台词 ' + match.missingCount + ' 句，行号 ' + metrics.missingLines.join('、'));
      } else warnings.push('未提供 script，未核台词覆盖');
      break;
    }
    case '剪辑': {
      const tl = r.timeline;
      requireInput(nonempty(tl?.shots) && tl.shots.every(sh => hasText(sh?.id) && hasText(sh.video?.src)), '缺少 timeline.shots 的镜号或视频来源');
      const cuts = r.videoTimeline ?? [];
      const validCuts = Array.isArray(cuts) && cuts.every(s => hasText(s?.id) && finiteTime(s.start));
      const cueById = validCuts ? new Map(cuts.map(c => [c.id, c])) : null;
      const uniqueCuts = validCuts && cueById.size === cuts.length;
      if (!uniqueCuts) warnings.push('切点无效或重复，未核成片锚点秒数');
      warnings.push(...auditTimelineFilterAndSpeedHazards(tl, { cueById: uniqueCuts ? cueById : undefined }));
      const shotDurById = new Map();
      const shotMetaById = new Map();
      for (const sh of tl.shots) {
        const vin = Number(sh.video?.in);
        const vout = Number(sh.video?.out);
        const vspd = Number(sh.video?.speed ?? 1);
        const calcDur = Number.isFinite(vin) && Number.isFinite(vout) && vout > vin
          ? (vout - vin) / (Number.isFinite(vspd) && vspd > 0 ? vspd : 1)
          : (Number.isFinite(Number(sh.duration)) && Number(sh.duration) > 0 ? Number(sh.duration) : 0);
        shotDurById.set(sh.id, calcDur);
        shotMetaById.set(sh.id, {
          pictureDomain: String(sh.pictureDomain || '').trim().toLowerCase(),
          montageSplitOk: Boolean(sh.montageSplitOk),
          videoMuted: Boolean(sh.video?.muted),
          silentOk: sh.silentOk === true || sh.silentOk === 1 || sh.silentOk === 'true',
          ambientOnly: Boolean(sh.video?.ambientOnly || sh.danmakuOverlapOk),
          transitionIn: sh.transitionIn || null,
          audioLeadSec: Math.max(0, Number(sh.video?.audioLeadSec || 0)),
          audioTailSec: Math.max(0, Number(sh.video?.audioTailSec || 0)),
        });
      }
      const voiceItems = (Array.isArray(r.voiceItems) ? r.voiceItems : [])
        .map(v => {
          const start = Number(v?.start ?? v?.at);
          const end = Number.isFinite(Number(v?.end)) ? Number(v.end) : start + Number(v?.duration);
          return { start, end, jlSource: v?.jlSource ?? null };
        })
        .filter(v => Number.isFinite(v.start) && Number.isFinite(v.end) && v.end > v.start);
      const subs = tl.subtitles ?? [];
      requireInput(Array.isArray(subs), 'subtitles 须为数组');
      if (subs.length) {
        requireInput(Number.isFinite(tl.fps) && tl.fps > 0, '字幕检查需要有效 fps');
        requireInput(subs.every((s, i) => finiteTime(s.start) && Number.isFinite(s.end) && s.end > s.start
          && hasText(s.text) && (!i || s.start >= subs[i - 1].start)), '字幕起止时间、顺序或内容无效');
        requireInput(validCuts, 'videoTimeline 切点无效');
        warnings.push(...collectSubtitleWarnings(subs, {
          videoTimeline: cuts,
          transitionShotIds: new Set(r.transitionShotIds),
          shotMetaById,
          voiceItems,
          fps: tl.fps,
        }));
        if (!cuts.length && tl.shots.length > 1) warnings.push('未提供 videoTimeline，未核跨镜字幕');
      }
      if (uniqueCuts && cuts.length >= 2) {
        const sortedCuts = [...cuts].sort((a, b) => a.start - b.start);
        const enrichedCuts = sortedCuts.map((c, idx) => {
          const explicitDur = Number.isFinite(Number(c.dur)) && Number(c.dur) > 0
            ? Number(c.dur)
            : (Number.isFinite(Number(c.end)) && Number(c.end) > c.start ? Number(c.end) - c.start : null);
          const nextStart = idx + 1 < sortedCuts.length ? sortedCuts[idx + 1].start : null;
          const dur = explicitDur ?? (nextStart !== null && nextStart > c.start ? nextStart - c.start : (shotDurById.get(c.id) ?? 0));
          return { ...c, dur, end: c.start + dur };
        });
        warnings.push(...collectFakeMontageWarnings({ videoTimeline: enrichedCuts, shotMetaById, projectSubs: subs, voiceItems }));
      }
      metrics = { shots: tl.shots.length, subtitles: subs.length };
      break;
    }
    case '审片': {
      requireInput(hasText(r.reply) && nonempty(r.clips) && typeof r.sha256 === 'string' && /^[a-f0-9]{64}$/iu.test(r.sha256), '需要 reply、clips 和完整 sha256');
      const ids = r.clips.map(c => c.clipId);
      requireInput(new Set(ids).size === ids.length && r.clips.every(c => hasText(c.clipId)
        && Number.isFinite(c.videoDurationSec) && c.videoDurationSec > 0), '片段标识重复或画面时长无效');
      const parsed = parseMediaAuditReply(r.reply, {
        requireChecks: true, expectedClipIds: ids, expectedBaseSha256: r.sha256, expectedBaseVersion: r.baseVersion,
        inspectedCapabilities: r.inspectedCapabilities,
        clipDurationSecMap: Object.fromEntries(r.clips.map(c => [c.clipId, c.videoDurationSec])),
      });
      if (parsed.skipped) errors.push('缺少有效回执，转人工复核');
      if (r.materialSha256 !== undefined) requireInput(/^[a-f0-9]{64}$/u.test(r.materialSha256) && parsed.materialSha256===r.materialSha256, '回执未绑定本批材料 material_sha256');
      if (!r.materialSha256 || !observation(parsed.firstLook)) warnings.push('只核格式，缺材料摘要或独立首看，不可作剪辑候选');
      for (const item of parsed.items) {
        for (const note of handoffNotes(item).warnings) warnings.push(item.clip_id + ' ' + note);
      }
      metrics = { clips: parsed.items.length, verdict: parsed.verdict, tiers: parsed.items.map(v => v.tier) };
      if (parsed.verdict === 'REVISE' || parsed.verdict === 'REJECT') warnings.push('原回执要求返修或退回');
      break;
    }
    case '关键帧': {
      requireInput(
        nonempty(r.items) || hasText(r.markdown) || (r.canvas && typeof r.canvas === 'object'),
        '关键帧专项需要 items、markdown 或 canvas',
      );
      const rep = auditKeyframeImageGenNodes({
        items: Array.isArray(r.items) ? r.items : null,
        text: hasText(r.markdown) ? r.markdown : null,
        canvasObj: r.canvas && typeof r.canvas === 'object' ? r.canvas : null,
        catalog: r.catalog || null,
        onlyPending: Boolean(r.onlyPending),
      });
      errors.push(...rep.errors);
      warnings.push(...rep.warnings);
      metrics = { keyframes: rep.auditedCount };
      break;
    }
    default: {
      requireInput(hasText(r.专项) && Object.hasOwn(cardChecks,r.专项), '专项须为编剧、美术、关键帧、导演、剪辑、审片或已登记卡片');
      requireInput(hasText(r.markdown), '缺少卡片 markdown 正文');
      const report = cardChecks[r.专项](r);
      errors.push(...report.errors);
      warnings.push(...report.warnings);
      metrics = report.metrics;
    }
  }
  const result = { 状态: errors.length ? 'blocked' : 'prechecked', 错误: errors, 警告: warnings, 指标: metrics };
  if (r.专项 === '编剧' && r.syncPolicy?.requireSourceMap === true
    && (!/\|\s*行号\s*\|\s*原著要点\s*\|\s*处理\s*\|(?:\s*补桥落点\s*\|)?\s*理由\s*\|/u.test(r.script)
      || [...warnings, ...errors].some(s => /原著对照|交接待补|默演未计时|弹幕混入|无有效场次|缺集末状态/u.test(s)))) {
    result.契约 = screenplayContract();
  }
  return result;
}

const samples = {
  导演表: () => ({markdown:draftDirectorSheet([{seg:'S01',directing:{subjectId:'小汐',change:'她伸掌护住票心',handoff:'右手停在票角'}}]).markdown}),
  声线表: () => ({markdown:'| 角色 / 声域 | 基底音色（需要时写辨认特征） | 默认出声策略 | 锁定母版 / voice_id | 推荐 cfg / temp |\n|---|---|---|---|---|\n| 小汐 | 清脆克制青年女声 | 视频原生直出 | 小汐.wav | 1.35 / 0.72 |',
    samples:[{file:'小汐.wav',durationSec:4,source:'frozen',integratedLufs:-16,group:false}]}),
  制片成本: () => ({markdown:'| 批次 / 集数 | 通道与计费口径 | 开工前余额 | 在途 + 本批预计上界 | 完工后实测余额 | 实耗积分 | 成片有效秒数 | 每有效秒成本 / 重抽率 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| EP01 | HappyWan 按秒 | 1000 | 50 + 120 | 900 | 100 | 20 | 5 pts/s · 重抽 10% |'}),
  角色卡: () => ({markdown:'---\nasset_id: PJ901-CHAR-001\nname: 小汐\naliases: []\nfirst_chapter: 1\n---\n| 字段 | 内容 |\n| --- | --- |\n| 身份定位 | 第1章 L1，渡口乘客 |\n| 可检查底线 | 场1，护住票心 |'}),
  逐章索引: () => ({
    markdown:'### 第1章 渡口（L2–L3）\n- **核心事件**：她回到渡口。\n- **原著必保金句与亮点反应**：『明天见。』(L3)',
    totalChapters:1, chapters:[{chapter:1,startLine:2,lines:['第一章 渡口','明天见。']}],
  }),
  世界观: () => ({markdown:'| 起始章 | 生效规则与限制 |\n| --- | --- |\n| 第1章 | 凭票登船。 |'}),
  道具台账: () => ({
    markdown:'| 编号 | 名称 | 首次出现章 | 视觉参考与资产号 | 材质 | 持有人 |\n| --- | --- | --- | --- | --- | --- |\n| PROP-001 | 蓝鲸船票 | 第1章 | PJ901-PROP-001 | 纸 | 小汐 |',
    items:[{seg:'S01',props:['PROP-001']},{seg:'S02',props:[{id:'PROP-001',core:true,inStartFrame:false}],
      refs:[{mediaType:'image',asset_id:'PJ901-PROP-001',version:'1.0.0',file:'蓝鲸船票.png'}]}],
  }),
  原片索引: () => ({markdown:'| 编号 / 文件名 | 画面内容与可用区间 #t=in,out |\n| --- | --- |\n| A.mov | #t=0.4,6.4 |',
    clips:[{clipId:'A.mov', videoDurationSec:6.4}]}),
  编剧: () => ({ script: screenplayContract().分场格式, targetSec: 8, syncPolicy: { requireSourceMap: true } }),
  美术: () => ({
    images: [{ name: '蓝鲸船票.png' }],
    argv: ['--图片目录', '工作室/示例/留一点海/参考/PJ901-PROP-001/1.0.0'],
  }),
  关键帧: () => ({
    catalog: { characters: ['小汐'], props: [{ key: 'PROP-001', label: 'PROP-001（蓝鲸船票）', patterns: ['蓝鲸船票'] }] },
    items: [{
      id: 'KF_E1_01',
      label: 'KF_E1_01 渡口接票首帧',
      prompt: '16:9 2K。中近景，身穿 @图片1 风衣的 @图片2 小汐露出专注眼神，右手稳稳接住 @图片3 蓝鲸船票。',
      refs: [
        { file: '小汐_正面全身_面部模糊.png', tag: '@图片1' },
        { file: '小汐_脸部特写.png', tag: '@图片2' },
        { file: 'PROP-001_蓝鲸船票.png', tag: '@图片3' },
      ],
    }],
  }),
  导演: () => ({
    script: '## 场 1\n**小汐〔开口〕**　等等。',
    items: [{ seg: 'S01', channel: 'oiioii_happywan', duration: 4, editSec: 3.5,
      directing: { scriptBeats: [{ line: 2, cues: ['接住船票', '抬头'] }] },
      prompt: '4 秒，16:9，1080p。\n固定中近景。参考 @图片1 小汐脸部五官与 @图片2 消权正面全身风衣体态，小汐右手接住船票。第1秒，画面左侧亮起 @图片3 登船卡，倒计时跳到零，第3秒熄灭。小汐抬头，以 @音频1 清脆克制青年女声微带急切 [画内开口]：“等等。”\nLocked-off tripod shot, no cuts.',
      hud: { fields: ['倒计时'], start: 1, end: 3 },
      refs: [
        { mediaType: 'image', tag: '@图片1', file: '小汐_脸部特写.png' },
        { mediaType: 'image', tag: '@图片2', file: '小汐_正面全身_面部模糊.png' },
        { mediaType: 'image', tag: '@图片3', file: 'UI01_登船卡.png' },
        { mediaType: 'audio', tag: '@音频1', file: '小汐.wav' },
      ] }],
  }),
  剪辑: () => ({ timeline: {
    fps: 24, shots: [{ id: 'S01', video: { src: 's01.mp4', in: 0.25, out: 4.25, speed: 1, muted: false } }],
    subtitles: [{ start: 3, end: 4, text: '等等。' }],
    audioMix: { silenceDrops: [{ anchorShotId: 'S01', offsetSec: 2.6, duration: 0.4, tracks: ['bgm'] }] },
  } }),
  审片: () => {
    const contract = mediaReviewContract({}, { repair:true, evidence:true });
    const sha256 = '0'.repeat(64);
    const clipId = 'S01';
    const checks = pendingChecks();
    const reply = { verdict: contract.verdict[0], base_sha256: sha256,
      items: [{ clip_id: clipId, tier: contract.tier[0], checks }] };
    return { sha256, optionalRepair:contract.optionalRepair, optionalEvidence:contract.optionalEvidence, clips: [{ clipId, videoDurationSec: 4 }],
      reply: '<<<MEDIA_AUDIT_JSON>>>' + JSON.stringify(reply) + '<<<END_MEDIA_AUDIT_JSON>>>' };
  },
};

const validClipName = id => hasText(id) && id === id.trim() && !/[\\/:<>"|?*\x00-\x1f]/u.test(id) && !/^\.+$/u.test(id);

function draftReview(r) {
  const allowed = r.manifest ? ['manifest', 'batch'] : ['sha256', 'clips', 'baseVersion', 'materialSha256'];
  requireInput(Object.keys(r).every(k => ['id', '专项', ...allowed].includes(k)), '起草只接收空白批次，不覆盖回执或已有判断');
  let { clips, sha256, baseVersion, materialSha256 } = r;
  if (r.manifest) {
    const m = r.manifest;
    const keys = mediaReviewContract().requiredChecks;
    requireInput(Array.isArray(m.requiredChecks) && m.requiredChecks.length === keys.length
      && keys.every(k => m.requiredChecks.includes(k)), '送审清单检查项不匹配');
    requireInput(nonempty(m.batches), '清单没有发送批次');
    const selected = r.batch === undefined && m.batches.length === 1 ? m.batches[0].batch : r.batch;
    const diverted = m.localDivertedClips ?? [];
    requireInput(Array.isArray(diverted) && diverted.every(validClipName), '本机分流清单无效');
    const numbers = new Set(), all = [...diverted];
    for (const b of m.batches) {
      requireInput(Number.isSafeInteger(b.batch) && b.batch > 0 && !numbers.has(b.batch) && nonempty(b.clips), '批次重复或无效');
      numbers.add(b.batch);
      for (const id of b.clips) {
        requireInput(validClipName(id), '片段名称无效');
        all.push(id);
      }
    }
    requireInput(new Set(all.map(id => id.toLowerCase())).size === all.length, '片段重复或已分流');
    if (m.timelineOrder !== undefined) {
      const order = m.timelineOrder;
      const expected = new Set(Array.isArray(order) ? order : []);
      requireInput(expected.size === all.length && expected.size === order.length && all.every(id => expected.has(id)),
        '批次与本机分流清单未完整对应时间线');
    }
    const entry = m.batches.find(b => b.batch === selected);
    requireInput(entry, '需指定清单中唯一批号 batch');
    if (m.scopeVersion>=2) requireInput(/^[a-f0-9]{64}$/u.test(entry.materialSha256), '清单缺本批材料摘要');
    materialSha256=entry.materialSha256;
    sha256 = m.baseSha256;
    baseVersion = m.baseVersion;
    clips = entry.clips.map(clipId => ({ clipId, videoDurationSec: m.clipDurationSecMap?.[clipId] }));
  }
  requireInput(typeof sha256 === 'string' && /^[a-f0-9]{64}$/iu.test(sha256), '底稿需完整 sha256');
  requireInput(baseVersion == null || hasText(baseVersion), '底稿版本无效');
  requireInput(nonempty(clips), '需非空片段清单');
  const seen = new Set();
  const items = clips.map(c => {
    requireInput(Object.keys(c).every(k => ['clipId', 'videoDurationSec'].includes(k)), '片段仅需片名和画面时长');
    requireInput(validClipName(c.clipId) && !seen.has(c.clipId.toLowerCase())
      && Number.isFinite(c.videoDurationSec) && c.videoDurationSec > 0, '片段标识重复或画面时长无效');
    seen.add(c.clipId.toLowerCase());
    return { clip_id: c.clipId, tier: null, checks: pendingChecks() };
  });
  if (materialSha256!==undefined) requireInput(/^[a-f0-9]{64}$/u.test(materialSha256), '材料摘要无效');
  return { verdict: 'PROVISIONAL', base_sha256: sha256, ...(materialSha256?{material_sha256:materialSha256,first_look:''}:{}), ...(baseVersion ? { base_version: baseVersion.trim() } : {}), items };
}

function pendingChecks() {
  return Object.fromEntries(mediaReviewContract().requiredChecks.map(key => [key, 'unverified']));
}

function draftHandoff(r) {
  if (r.专项 === '导演表') return { 状态:'draft', ...draftDirectorSheet(r.items) };
  if (r.专项 === '审片') return {
    状态: 'draft', 草稿: draftReview(r),
    可选交接: { review_handoff: handoffFields },
    待终审: Object.entries(REVIEW_PASSES).map(([key, 核对]) => ({key, 核对, 结论:null})),
  };
  requireInput(r.专项 === '编剧' && hasText(r.script), '起草需编剧 script、导演表 items 或审片清单');
  return { 状态: 'draft', ...draftScreenplayHandoff(r.script, r.syncPolicy) };
}

async function run() {
  const args = process.argv.slice(2);
  if (args[0] === '--格式') {
    const role = args[1];
    if (args.length !== 2 || !Object.hasOwn(samples, role)) {
      console.log(JSON.stringify({ '--格式': Object.keys(samples) }));
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ id: '示例-' + role, 专项: role, ...samples[role]() }));
    return;
  }
  const imageDir = args.length === 2 && args[0] === '--图片目录' && args[1] ? resolve(args[1]) : null;
  const drafting = args.length === 1 && args[0] === '--起草';
  if ((args.length && !imageDir && !drafting) || process.stdin.isTTY) {
    const usage = { 输入: '标准输入，每行一个 JSON 对象',
      适用边界: '仅用于未落盘内存草稿与8类设定卡片快速预检；已落盘正式稿直跑 质检 剧本/分镜/OpenFilm工程，已入库分集直跑 sync --check，勿重复双跑',
      '--格式': Object.keys(samples),
      '--起草': { 编剧: ['script'], 导演表:['items[{seg,directing?}]'], 审片: [['sha256', 'clips[{clipId,videoDurationSec}]', 'baseVersion?', 'materialSha256?'], ['manifest', 'batch?']] },
      字段: { 导演表: ['markdown','script?','complex?','items[{seg,ep?}]?（同集整单）'], 声线表: ['markdown','samples[{file,durationSec,source?,integratedLufs?,group?}]?'], 制片成本: ['markdown'],
      角色卡: ['markdown'], 世界观: ['markdown','requiredChapters?:本集依赖规则的起始章号数组'], 道具台账: ['markdown','items[{seg,props,refs?}]?'],
      逐章索引: ['markdown','chapters[{chapter,startLine,lines}]?','currentChapter?','totalChapters?'], 原片索引: ['markdown','clips[{clipId,videoDurationSec,durationSec?}]?'],
      编剧: ['script', 'targetSec', 'syncPolicy.requireSourceMap?', 'finalDraft?:boolean', 'cast?{cards:[[主名,别名…]],required?,incidental?}', 'adaptations?[{行号,分级,方案?,确认记录?,复核依据?}]'],
      美术: ['images[{name,base64,mime?,role?,asset_id?}]', 'prompt?', 'ownerTag?',
        '人物制作按对象、用途与明确的定妆指令查本剧锚点。MEDIA 产物可用 subjectType=CHAR/GRP，role 可标立项首图、双参考换装',
        '图 role 可标常驻空景、清晰四视图、服装正背图或画风锚点纯图', '--图片目录 <本地目录> 时可省略 base64，指定画风基准目录时省略 images 核全目录'],
      关键帧: ['items[{id,label?,prompt,refs[{file,label?,tag?}],pending?}] | markdown | canvas', 'catalog?{characters,props}', 'onlyPending?:boolean'],
      导演: ['items[{seg,prompt,duration,ep?,editSec?,refs?,hud?,directing?}]', 'script?'], 剪辑: ['timeline', 'videoTimeline?', 'transitionShotIds?'],
      审片: ['reply', 'sha256', 'clips[{clipId,videoDurationSec}]', 'inspectedCapabilities?', 'baseVersion?', 'materialSha256?'] },
      示例: { id: 'EP01', 专项: '编剧', script: '## 场 1\n她接过船票。', targetSec: 5 } };
    console.log(JSON.stringify(usage, null, 2));
    if (args.length !== 1 || !['--help', '--帮助'].includes(args[0])) process.exitCode = 1;
    return;
  }
  let line = 0, count = 0;
  for await (const source of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    line++;
    if (!source.trim()) continue;
    count++;
    let request, result;
    try {
      request = JSON.parse(source.trim());
      requireInput(hasText(request?.id), '需要非空 id');
      result = drafting ? draftHandoff(request) : inspectDraft(request, imageDir);
    } catch (e) {
      result = { 状态: 'blocked', 错误: [e.message], 警告: [] };
      if (request?.专项 === '审片') result.契约 = mediaReviewContract(request.inspectedCapabilities);
    }
    if (result.状态 === 'blocked') process.exitCode = 1;
    const record = { 行: line, id: hasText(request?.id) ? request.id : null, 专项: hasText(request?.专项) ? request.专项 : null, ...result };
    if (!process.stdout.write(JSON.stringify(record) + '\n')) await once(process.stdout, 'drain');
  }
  if (!count) { process.exitCode = 1; console.error('输入为空'); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run().catch(e => { console.error(e.message); process.exitCode = 1; });
