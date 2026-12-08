import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractSegFromLabel, orderIncomingEdges, resolveSourceOutput } from './build_oiioii_workspace.mjs';
import { resolveMediaTools } from './制作送模四视图.mjs';
import {
  buildLeakedMetaRegex,
  DEFAULT_EPISODE_CANVAS_RE,
  DEFAULT_LEAKED_META_RE,
  discoverToonflowCanvasRelPaths,
  isEpisodeOrActiveVideoCanvas,
  MAX_REF_AUDIO_SECONDS,
  stripDialogueQuotes,
  validateModelResolution,
  wavDurationSeconds,
} from './verify_all_sync.mjs';
import { parseEpisodeNumber } from './连戏与批处理门禁.mjs';
import { isOiioiiRetiredStatus } from './分集派生与核验.mjs';

export { buildLeakedMetaRegex, DEFAULT_LEAKED_META_RE };

function discoverActiveEpisodeCanvases(workspaceDir, episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
  return discoverToonflowCanvasRelPaths(workspaceDir)
    .filter(relPath => {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(workspaceDir, relPath), 'utf8'));
        return isEpisodeOrActiveVideoCanvas(relPath, parsed, episodeCanvasRegex);
      } catch {
        return isEpisodeOrActiveVideoCanvas(relPath, null, episodeCanvasRegex);
      }
    })
    .sort();
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 90 * 1024 * 1024;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

export function mimeFromPath(p) {
  return MIME_BY_EXT[path.extname(p).toLowerCase()] || 'application/octet-stream';
}

/**
 * Built-in offline fallback provider replicating Toonflow `newApiVideo` multipart preflight rules
 * when external Toonflow app installation is not present (e.g., CI or unit tests).
 */
export function createOfflineMockProvider() {
  const models = [
    { id: 'seedance2.5-301010-face', name: 'Seedance 2.5 Face' },
    { id: 'seedance2.5-301010-full', name: 'Seedance 2.5 Full' },
    { id: 'seedance2.5-720p-promo', name: 'Seedance 2.5 Promo' },
  ];
  return {
    models,
    async generateVideo(input) {
      if (input.generateAudio) {
        throw new Error('此渠道未声明首尾帧或可选生成音轨');
      }
      const imgs = input.images || [];
      const auds = input.audios || [];
      const order = input.referenceOrder || [
        ...imgs.map((_, index) => ({ type: 'image', index })),
        ...auds.map((_, index) => ({ type: 'audio', index })),
      ];
      const compiledPrompt = String(input.prompt || '').replace(/\{\{\s*ref\s+(\d+)\s*\}\}/g, (_, n) => {
        const slot = order[Number(n) - 1];
        if (!slot) throw new Error(`Unresolved template ref {{ref ${n}}}`);
        if (slot.type === 'image') return `@图片${slot.index + 1}`;
        if (slot.type === 'audio') return `@音频${slot.index + 1}`;
        if (slot.type === 'video') return `@视频${slot.index + 1}`;
        return `@参考${n}`;
      });
      const form = new FormData();
      form.append('model', String(input.model || ''));
      form.append('seconds', String(input.duration ?? ''));
      form.append('ratio', String(input.ratio || '16:9'));
      form.append('resolution', String(input.resolution || '720p'));
      form.append('prompt', compiledPrompt);
      imgs.forEach((img, idx) => form.append('images', new Blob([img.data], { type: img.mimeType }), `image_${idx + 1}.png`));
      auds.forEach((aud, idx) => form.append('audio', new Blob([aud.data], { type: aud.mimeType }), `audio_${idx + 1}.wav`));
      await this.tool.fetch('https://offline.preflight.local/v1/videos', { method: 'POST', body: form });
    },
  };
}

/** Load external provider if explicitly specified/present; otherwise return null. */
export async function loadProviderFromFile(providerPath) {
  if (!providerPath || !fs.existsSync(providerPath)) return null;
  const mod = await import(pathToFileURL(providerPath).href);
  return mod.default;
}

/**
 * Run offline zero-network preflight against Toonflow `remote-videoGenerationNode` entries.
 * Intercepts global/tool fetch so no external HTTP request is ever sent.
 */
export async function runNewApiVideoPreflight({
  workspaceDir,
  canvases = null,
  provider = null,
  providerPath = null,
  maxAudioSeconds = MAX_REF_AUDIO_SECONDS,
  episodeCanvasRegex = DEFAULT_EPISODE_CANVAS_RE,
  leakedMetaRegex = DEFAULT_LEAKED_META_RE,
  extraLeakedMetaPatterns = [],
  durationReader = null,
  runNegativeCheck = true,
  enableOiioii = true,
} = {}) {
  if (!workspaceDir) throw new Error('runNewApiVideoPreflight requires workspaceDir');
  const readAudioSec = typeof durationReader === 'function'
    ? durationReader
    : (abs) => {
        if (path.extname(abs).toLowerCase() === '.wav') return wavDurationSeconds(abs);
        const { ffprobe } = resolveMediaTools();
        const out = execFileSync(ffprobe, [
          '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', abs,
        ], { encoding: 'utf8', timeout: 15000, windowsHide: true });
        const sec = Number(String(out).trim());
        return Number.isFinite(sec) ? sec : 0;
      };
  const effectiveMetaRegex = buildLeakedMetaRegex(leakedMetaRegex, extraLeakedMetaPatterns);
  const activeProvider = provider
    || (providerPath ? await loadProviderFromFile(providerPath) : null)
    || createOfflineMockProvider();

  const targetCanvases = canvases || discoverActiveEpisodeCanvases(workspaceDir, episodeCanvasRegex);
  const origGlobalFetch = globalThis.fetch;
  let currentCapturer = null;
  globalThis.fetch = async (url, init) => {
    if (!currentCapturer) throw new Error(`Unexpected global fetch: ${url}`);
    return currentCapturer(url, init);
  };

  const results = [];
  let totalNodes = 0;

  const siblingOiioiiScopedSegs = new Set();
  const siblingOiioiiUnscopedSegs = new Set();
  const siblingOiioiiNodeIds = new Set();
  if (enableOiioii !== false && fs.existsSync(workspaceDir)) {
    for (const ent of fs.readdirSync(workspaceDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || !/^(?:oiioii|magi)/iu.test(ent.name)) continue;
      if (/归档|历史|备份|淘汰|废弃/iu.test(ent.name)) continue;
      const subDir = path.join(workspaceDir, ent.name);
      const drPath = path.join(subDir, 'oiioii_drafts_result.json');
      const compPath = path.join(subDir, 'oiioii_composition.json');
      const cachePath = path.join(subDir, 'oiioii_upload_cache.json');
      const hasAnyManifest = fs.existsSync(drPath) || fs.existsSync(compPath) || fs.existsSync(cachePath);
      if (!hasAnyManifest) continue;

      let dr = null;
      let comp = null;
      if (fs.existsSync(drPath)) {
        try {
          dr = JSON.parse(fs.readFileSync(drPath, 'utf8'));
        } catch (err) {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}/oiioii_drafts_result.json: Invalid JSON (${err.message})`);
        }
      }
      if (fs.existsSync(compPath)) {
        try {
          comp = JSON.parse(fs.readFileSync(compPath, 'utf8'));
        } catch (err) {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}/oiioii_composition.json: Invalid JSON (${err.message})`);
        }
      }
      if (fs.existsSync(cachePath)) {
        try {
          JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        } catch (err) {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}/oiioii_upload_cache.json: Invalid JSON (${err.message})`);
        }
      }
      if (!dr || !Array.isArray(dr.mapping)) {
        throw new Error(`PREFLIGHT BLOCKED on ${ent.name}: Missing oiioii_drafts_result.json mapping.`);
      }
      const compByClient = comp && Array.isArray(comp.nodes)
        ? new Map(comp.nodes.map(n => [n?.client_id, n]))
        : null;
      const dirEp = parseEpisodeNumber(ent.name);
      for (let idx = 0; idx < dr.mapping.length; idx++) {
        const m = dr.mapping[idx];
        if (!m || typeof m !== 'object') {
          throw new Error(`PREFLIGHT BLOCKED on ${ent.name}: mapping[${idx}] is not an object.`);
        }
        const rawSeg = String(m.seg || '').trim();
        const isRetired = isOiioiiRetiredStatus(m.status);
        if (!rawSeg || !String(m.status || '').trim() || (!isRetired && !String(m.client_id || '').trim())) {
          throw new Error(
            `PREFLIGHT BLOCKED on ${ent.name} :: ${rawSeg || `mapping[${idx}]`}: incomplete OiiOii manifest entry (missing seg, status, or client_id).`,
          );
        }
        if (isRetired) continue;
        if (compByClient) {
          const compNode = compByClient.get(m.client_id);
          if (!compNode || !String(compNode.prompt || '').trim()) {
            throw new Error(
              `PREFLIGHT BLOCKED on ${ent.name} :: ${rawSeg}: missing or empty prompt in oiioii_composition.json for ${m.client_id}.`,
            );
          }
        }
        if (m.toonflowNodeId) siblingOiioiiNodeIds.add(m.toonflowNodeId);
        const mSeg = extractSegFromLabel(rawSeg || m.title || '');
        if (mSeg) {
          const ep = parseEpisodeNumber(mSeg) ?? parseEpisodeNumber(rawSeg) ?? dirEp;
          if (ep !== null) siblingOiioiiScopedSegs.add(`ep${ep}::${mSeg}`);
          else siblingOiioiiUnscopedSegs.add(mSeg);
        }
      }
    }
  }

  try {
    for (const canvasName of targetCanvases) {
      const canvasPath = path.join(workspaceDir, canvasName);
      if (!fs.existsSync(canvasPath)) continue;
      const canvas = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
      const nodeMap = new Map((canvas.nodes || []).map(n => [n.id, n]));
      const vgNodes = (canvas.nodes || []).filter(n => n.type === 'remote-videoGenerationNode');

      for (const vg of vgNodes) {
        totalNodes++;
        const hasGenerated = Boolean(vg.data?.outputs?.video?.value?.url || vg.data?.mediaTask?.state === 'succeeded');
        const short = extractSegFromLabel(vg.data?.label || vg.label || '');
        const dur = Number(vg.data?.duration);
        let modelTuple = vg.data?.model;
        if (typeof modelTuple === 'string') {
          try { modelTuple = JSON.parse(modelTuple); } catch { /* keep raw model string */ }
        }
        const modelId = Array.isArray(modelTuple) ? modelTuple[1] : modelTuple;

        const incomingEdges = orderIncomingEdges(vg, canvas.edges || []);
        const images = [];
        const audios = [];
        const videos = [];
        const refOrder = [];
        let textCount = 0;
        let skipHistoricalArchiveNode = false;

        for (const edge of incomingEdges) {
          const src = nodeMap.get(edge.source);
          if (!src) {
            if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
            throw new Error(`Broken edge ${edge.id} -> missing source ${edge.source} in ${canvasName}`);
          }
          let handle = edge.sourceHandle || (src.type?.includes('audio') ? 'audio' : src.type?.includes('video') ? 'video' : src.type?.includes('text') ? 'text' : 'image');
          let resolvedFromOut = null;
          if (handle === 'out' || !['audio', 'image', 'video', 'text'].includes(handle)) {
            try {
              resolvedFromOut = resolveSourceOutput(src, edge, vg.data?.label || vg.id);
              handle = resolvedFromOut.mediaType;
            } catch (e) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Unexpected handle ${edge.sourceHandle} on ${vg.data?.label || vg.id}: ${e.message}`);
            }
          }
          if (handle === 'audio') {
            const rel = resolvedFromOut?.rel || src.data?.outputs?.audio?.value?.url || src.data?.audio?.url;
            if (!rel) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Audio node ${src.id} (${src.data?.label || ''}) has no audio path`);
            }
            if (/^(?:https?|hogi):\/\//iu.test(rel)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: remote audio URL not readable offline (${rel}).`);
            }
            const abs = path.isAbsolute(rel) ? rel : path.join(workspaceDir, rel);
            if (!fs.existsSync(abs)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
            }
            const bytes = new Uint8Array(fs.readFileSync(abs));
            if (bytes.byteLength > MAX_AUDIO_BYTES) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: audio ${rel} exceeds 50 MiB (${bytes.byteLength} bytes).`);
            }
            const durSec = readAudioSec(abs);
            const idx = audios.length;
            audios.push({
              type: 'binary',
              data: bytes,
              mimeType: src.data?.outputs?.audio?.value?.mimeType || mimeFromPath(abs),
              duration: durSec,
            });
            refOrder.push({ type: 'audio', index: idx });
          } else if (handle === 'image') {
            const rel = resolvedFromOut?.rel || src.data?.outputs?.image?.value?.url || src.data?.image?.url;
            if (!rel) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Image node ${src.id} (${src.data?.label || ''}) has no image path`);
            }
            if (/^(?:https?|hogi):\/\//iu.test(rel)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: remote image URL not readable offline (${rel}).`);
            }
            const abs = path.isAbsolute(rel) ? rel : path.join(workspaceDir, rel);
            if (!fs.existsSync(abs) && hasGenerated) { skipHistoricalArchiveNode = true; break; }
            if (/\.webp$/i.test(abs)) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: .webp image forbidden (${rel}). Convert to PNG/JPG first.`);
            }
            const bytes = new Uint8Array(fs.readFileSync(abs));
            if (bytes.byteLength > MAX_IMAGE_BYTES) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: image ${rel} exceeds 10 MiB (${bytes.byteLength} bytes).`);
            }
            const idx = images.length;
            images.push({
              type: 'binary',
              data: bytes,
              mimeType: src.data?.outputs?.image?.value?.mimeType || mimeFromPath(abs),
            });
            refOrder.push({ type: 'image', index: idx });
          } else if (handle === 'video') {
            const rel = resolvedFromOut?.rel || src.data?.outputs?.video?.value?.url || src.data?.video?.url;
            if (!rel) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`Video node ${src.id} (${src.data?.label || ''}) has no video path`);
            }
            if (/^(?:https?|hogi):\/\//iu.test(rel)) {
              if (hasGenerated) { skipHistoricalArchiveNode = true; break; }
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: remote video URL not readable offline (${rel}).`);
            }
            const abs = path.isAbsolute(rel) ? rel : path.join(workspaceDir, rel);
            if (!fs.existsSync(abs) && hasGenerated) { skipHistoricalArchiveNode = true; break; }
            const bytes = new Uint8Array(fs.readFileSync(abs));
            if (bytes.byteLength > MAX_VIDEO_BYTES) {
              throw new Error(`PREFLIGHT BLOCKED on ${canvasName} :: ${vg.data?.label || vg.id}: video ${rel} exceeds 90 MiB (${bytes.byteLength} bytes).`);
            }
            const idx = videos.length;
            videos.push({
              type: 'binary',
              data: bytes,
              mimeType: src.data?.outputs?.video?.value?.mimeType || mimeFromPath(abs),
            });
            refOrder.push({ type: 'video', index: idx });
          } else if (handle === 'text') {
            const idx = textCount++;
            refOrder.push({ type: 'text', index: idx });
          } else {
            throw new Error(`Unexpected handle ${edge.sourceHandle} on ${vg.data?.label || vg.id}`);
          }
        }

        const vgEp = parseEpisodeNumber(short || '') ?? parseEpisodeNumber(vg.data?.label || '') ?? parseEpisodeNumber(canvasName);
        const dupSegHit = short && (
          siblingOiioiiUnscopedSegs.has(short)
          || (vgEp !== null && siblingOiioiiScopedSegs.has(`ep${vgEp}::${short}`))
        );
        if (siblingOiioiiNodeIds.has(vg.id) || dupSegHit) {
          throw new Error(
            `PREFLIGHT BLOCKED on ${canvasName} :: ${short} (${vg.id}): duplicate video generation node also exists in OiiOii manifest.`,
          );
        }
        if (skipHistoricalArchiveNode) {
          results.push({
            canvas: path.basename(canvasName).slice(0, 2),
            short,
            id: vg.id,
            duration: vg.data?.duration,
            genAudio: Boolean(vg.data?.generateAudio),
            mode: vg.data?.mode,
            imgs: images.length,
            auds: audios.length,
            audDurSum: 0,
            atImgCount: 0,
            atAudCount: 0,
            submittedModel: String(modelId || ''),
            submittedSeconds: String(vg.data?.duration ?? ''),
            status: 'PASS_GENERATED_ARCHIVED',
          });
          continue;
        }
        const rawResolution = String(vg.data?.resolution || '').trim();
        if (!hasGenerated) {
          const resErr = validateModelResolution(`${canvasName} :: ${short} (${vg.id})`, modelId, rawResolution);
          if (resErr) throw new Error(`PREFLIGHT BLOCKED on ${resErr}`);
          if (!Number.isFinite(dur) || dur < 4 || dur > 30) {
            throw new Error(
              `PREFLIGHT BLOCKED on ${canvasName} :: ${short} (${vg.id}): duration=${vg.data?.duration}s out of supported range [4, 30]s.`,
            );
          }
        }
        const audDurSum = audios.reduce((s, a) => s + a.duration, 0);
        if (audDurSum > maxAudioSeconds) {
          throw new Error(`${short} audio duration sum ${audDurSum.toFixed(3)}s > ${maxAudioSeconds}s`);
        }

        let captured = null;
        const mockFetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/v1/models/catalog/toonflow-video')) {
            return new Response(JSON.stringify({ data: activeProvider.models }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ data: { version: 'v1.0.0-rc.51+video.13' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (u.endsWith('/v1/videos') && (!init?.method || init.method === 'POST')) {
            const fd = init?.body;
            const summary = { bodyType: fd?.constructor?.name || typeof fd, fields: {}, files: {} };
            let form = null;
            if (fd && typeof fd.entries === 'function') form = fd;
            else if (fd instanceof Blob) form = await new Response(fd, { headers: init.headers }).formData();
            if (form) {
              for (const [k, v] of form.entries()) {
                if (typeof v === 'string') {
                  summary.fields[k] = k === 'prompt' ? `[len=${v.length}]` : v;
                  if (k === 'prompt') summary.promptFull = v;
                } else {
                  summary.files[k] = summary.files[k] || [];
                  summary.files[k].push({ name: v.name, type: v.type, size: v.size });
                }
              }
            }
            captured = summary;
            return new Response(JSON.stringify({ code: 'offline_preflight_intercepted' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          throw new Error(`Blocked unexpected network URL in offline preflight: ${u}`);
        };
        currentCapturer = mockFetch;

        const ctx = {
          models: activeProvider.models,
          config: { apiKey: 'REDACTED-OFFLINE-PREFLIGHT-DUMMY' },
          saveTaskData: async () => {},
          tool: { fetch: mockFetch },
        };

        let realErr = null;
        try {
          await activeProvider.generateVideo.call(ctx, {
            model: modelId,
            prompt: vg.data.prompt || '',
            ratio: vg.data.ratio || '16:9',
            duration: vg.data.duration,
            resolution: vg.data.resolution || '720p',
            images,
            audios,
            videos,
            generateAudio: Boolean(vg.data.generateAudio),
            other: {},
            referenceOrder: refOrder,
          });
        } catch (err) {
          realErr = err;
        }
        if (!captured) {
          throw new Error(`PREFLIGHT FAILED BEFORE SUBMIT on ${canvasName} :: ${short} (${vg.id}): ${realErr?.message}`);
        }

        const unresolvedRef = (captured.promptFull || '').match(/\{\{\s*ref\s+\d+\s*\}\}/g);
        if (unresolvedRef) {
          throw new Error(`${short} has unresolved template refs: ${unresolvedRef.join(', ')}`);
        }
        const atImg = (captured.promptFull || '').match(/@(?:图片|image)\d+/giu) || [];
        const atAud = (captured.promptFull || '').match(/@(?:音频|audio)\d+/giu) || [];
        const fileAuds = (captured.files?.audio || captured.files?.audios || []).length;
        const fileImgs = (captured.files?.image || captured.files?.images || captured.files?.input_reference || []).length;
        if (fileAuds !== audios.length || fileImgs !== images.length) {
          throw new Error(`${short} multipart count mismatch: files=${JSON.stringify(Object.fromEntries(Object.entries(captured.files).map(([k, a]) => [k, a.length])))} != inputs(${images.length}img/${audios.length}aud)`);
        }
        if (audios.length > 0 && atAud.length === 0) {
          throw new Error(`${short} has ${audios.length} audio files but 0 @音频N/@audioN tags in compiled prompt!`);
        }
        const promptNoDlg = stripDialogueQuotes(captured.promptFull || '');
        if (effectiveMetaRegex && effectiveMetaRegex.test(promptNoDlg)) {
          const hits = promptNoDlg.match(new RegExp(effectiveMetaRegex.source, 'gu')) || [];
          throw new Error(
            `PREFLIGHT BLOCKED on ${canvasName} :: ${short} (${vg.id}): leaked meta/negative terms: ${hits.map(h => h.trim()).join(', ')}`,
          );
        }

        results.push({
          canvas: canvasName.slice(0, 2),
          short,
          id: vg.id,
          duration: vg.data.duration,
          genAudio: Boolean(vg.data.generateAudio),
          mode: vg.data.mode,
          imgs: fileImgs,
          auds: fileAuds,
          audDurSum: Number(audDurSum.toFixed(3)),
          atImgCount: atImg.length,
          atAudCount: atAud.length,
          submittedModel: captured.fields.model,
          submittedSeconds: captured.fields.seconds,
          status: 'PASS',
        });
      }
    }

    let negativeCheckResult = null;
    if (runNegativeCheck) {
      const sampleCtx = {
        models: activeProvider.models,
        config: { apiKey: 'REDACTED-OFFLINE-PREFLIGHT-DUMMY' },
        saveTaskData: async () => {},
        tool: { fetch: async () => { throw new Error('Should reject before fetch'); } },
      };
      let rejectedGenAudio = null;
      try {
        await activeProvider.generateVideo.call(sampleCtx, {
          model: 'seedance2.5-301010-face',
          prompt: 'test',
          ratio: '16:9',
          duration: 5,
          resolution: '720p',
          images: [{ type: 'binary', data: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' }],
          audios: [],
          videos: [],
          generateAudio: true,
          other: {},
        });
      } catch (e) {
        rejectedGenAudio = e.message;
      }
      if (!rejectedGenAudio || !rejectedGenAudio.includes('可选生成音轨')) {
        throw new Error(`Expected newApiVideo to reject generateAudio:true, got: ${rejectedGenAudio}`);
      }
      negativeCheckResult = { passed: true, message: rejectedGenAudio };
    }

    return { ok: true, totalNodes, results, negativeCheck: negativeCheckResult };
  } finally {
    globalThis.fetch = origGlobalFetch;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      'workspace-dir': { type: 'string' },
      'provider-path': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values['workspace-dir']) {
    console.log('Usage: node 工作室/源码/verify_newapivideo_preflight.mjs --workspace-dir <dir> [--provider-path <file>] [--json]');
    process.exit(values.help ? 0 : 1);
  }
  const defaultLocalProvider = process.env.TOONFLOW_NEWAPI_PROVIDER || 'D:/stable/data/providers/newApiVideo.ts';
  const providerPath = values['provider-path'] || (fs.existsSync(defaultLocalProvider) ? defaultLocalProvider : null);
  const out = await runNewApiVideoPreflight({
    workspaceDir: path.resolve(values['workspace-dir']),
    providerPath,
  });
  if (values.json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`=== OFFLINE PREFLIGHT (${out.results.length}/${out.totalNodes} PASS, $0 / 0 NETWORK) ===`);
    for (const r of out.results) {
      console.log(`${r.canvas} | ${r.short.padEnd(10)} | ${String(r.duration).padStart(2)}s | img=${r.imgs} (@图片=${r.atImgCount}) | aud=${r.auds} (@音频=${r.atAudCount}, ${r.audDurSum}s<=15s) | genAudio=${r.genAudio} | model=${r.submittedModel} | ${r.status}`);
    }
    if (out.negativeCheck) {
      console.log(`=== NEGATIVE CHECK PASS: "${out.negativeCheck.message}" ===`);
    }
  }
}
