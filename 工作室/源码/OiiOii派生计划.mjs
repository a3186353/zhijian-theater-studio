import fs from 'node:fs';
import { 本地路径, SHA } from './存储.mjs';

export function collectDerivedOiioiiPlan({
  toonsDir,
  composition,
  result,
  cache = {},
  dryRun = false,
  cacheHasValidUri,
  dryRunPlaceholderUri,
  buildSlotMappings,
  convertPromptTags,
  isOiioiiPendingEntry,
  isOiioiiGeneratedEntry,
}) {
  if (!composition?.derivedFrom || composition.derivedFrom !== result?.derivedFrom
      || !Array.isArray(composition.nodes) || !Array.isArray(result.mapping)) {
    throw Error('派生推送需使用同一采用版本生成的 OiiOii composition 和 drafts_result。');
  }

  const sourceNodes = new Map(composition.nodes.map(node => [node.client_id, node]));
  if (sourceNodes.size !== composition.nodes.length) throw Error('派生 OiiOii composition 含重复的草稿节点编号。');
  const uniqueMedia = new Map();
  const checkedHashes = new Map();
  const selected = new Set();
  const nodes = [];
  const mapping = [];

  for (const entry of result.mapping) {
    if (!isOiioiiPendingEntry(entry) || isOiioiiGeneratedEntry(entry)) continue;
    const status = String(entry.status ?? '').trim().toLowerCase();
    if (status && status !== 'empty') continue;
    const cid = entry.client_id;
    const node = sourceNodes.get(cid);
    const label = entry.seg || cid;
    if (!cid || node?.type !== 'video' || selected.has(cid)) {
      throw Error(`派生分段 ${label} 缺少唯一对应的视频草稿节点。`);
    }
    selected.add(cid);

    const localPaths = entry.refLocalPaths ?? [];
    const sourceRefs = node.references ?? [];
    const config = node.generation_config;
    if (!config || typeof config !== 'object' || Array.isArray(config) || typeof node.prompt !== 'string' || !node.prompt.trim()) {
      throw Error(`派生分段 ${label} 缺少生成参数或提示词。`);
    }
    if (!Array.isArray(localPaths) || !Array.isArray(sourceRefs) || localPaths.length !== sourceRefs.length) {
      throw Error(`派生分段 ${label} 参考文件与草稿槽位数量不一致。`);
    }
    if (sourceRefs.length > 50) {
      throw Error(`派生分段 ${label} 有 ${sourceRefs.length} 个参考槽位，超过 OiiOii CLI 空草稿上限 50 个。`);
    }

    const media = sourceRefs.map((ref, index) => {
      const rel = String(localPaths[index] ?? '').trim().replace(/\\/g, '/');
      const mediaType = ref?.media_type;
      if (ref?.kind !== 'media' || !['image', 'audio', 'video'].includes(mediaType)) {
        throw Error(`派生分段 ${label} 的第 ${index + 1} 个参考槽位类型无效。`);
      }
      let item = uniqueMedia.get(rel);
      if (!item) {
        const abs = 本地路径(toonsDir, rel);
        const stat = fs.statSync(abs, { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.size === 0) throw Error(`派生分段 ${label} 的参考文件缺失或为空：${rel}`);
        item = { rel, abs, mediaType, bytes: stat.size, mb: (stat.size / (1024 * 1024)).toFixed(2) };
        uniqueMedia.set(rel, item);
      }
      if (item.mediaType !== mediaType) throw Error(`参考文件类型冲突：${rel}`);
      const expectedHash = entry.refSha256s?.[index];
      if (expectedHash) {
        if (!checkedHashes.has(rel)) checkedHashes.set(rel, SHA(fs.readFileSync(item.abs)));
        if (checkedHashes.get(rel) !== String(expectedHash).toLowerCase()) {
          throw Error(`派生分段 ${label} 的参考文件 SHA-256 漂移：${rel}`);
        }
      }
      const cached = cacheHasValidUri(cache, rel, mediaType);
      if (!cached && !dryRun) throw Error(`派生分段 ${label} 缺少参考文件的上传 URI：${rel}`);
      const uri = cached ? cache[rel] : dryRunPlaceholderUri(rel, mediaType);
      return { rel, mediaType, uri, cached };
    });

    const slotMappings = buildSlotMappings(media);
    const slotByTag = new Map(slotMappings.map(slot => [slot.oiioiiTag, slot.slotNumber]));
    const rawPrompt = node.prompt.replace(/@(?:图片|音频|视频)\d+/gu, tag => {
      const slot = slotByTag.get(tag);
      if (!slot) throw Error(`派生分段 ${label} 的提示词引用了未绑定的 ${tag}。`);
      return `{{ref ${slot}}}`;
    });
    const references = sourceRefs.map((ref, i) => ({ ...ref, uri: media[i].uri }));
    const { model_id: compositionModelId, ...generationConfig } = config;
    if (compositionModelId != null && entry.model_id != null && Number(compositionModelId) !== Number(entry.model_id)) {
      throw Error(`派生分段 ${label} 的 composition 和 drafts_result 模型编号不一致。`);
    }
    const modelId = entry.model_id ?? compositionModelId;
    nodes.push({
      ...node,
      generation_config: generationConfig,
      modelId,
      prompt: convertPromptTags(rawPrompt, slotMappings, label),
      rawPrompt,
      slotMappings,
      references,
    });
    mapping.push({
      ...entry,
      title: node.title,
      ...(modelId != null ? { model_id: modelId } : {}),
      refCount: references.length,
      imageRefCount: media.filter(ref => ref.mediaType === 'image').length,
      audioRefCount: media.filter(ref => ref.mediaType === 'audio').length,
      videoRefCount: media.filter(ref => ref.mediaType === 'video').length,
      refUris: media.map(ref => ref.uri),
      refLocalPaths: media.map(ref => ref.rel),
      slotTags: slotMappings.map(slot => ({
        ref: `{{ref ${slot.slotNumber}}}`,
        tag: slot.oiioiiTag,
        mediaType: slot.mediaType,
        rel: slot.rel,
      })),
    });
  }

  const groups = (composition.groups ?? []).map(group => ({
    ...group,
    members: (group.members ?? []).filter(member => selected.has(member.client_node_id)),
  })).filter(group => group.members.length > 0);
  const mediaList = [...uniqueMedia.values()];
  const pendingUploads = mediaList.filter(item => !cacheHasValidUri(cache, item.rel, item.mediaType));
  return { mediaList, pendingUploads, nodes, groups, mapping };
}
