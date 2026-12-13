const clean = value => typeof value === 'string' ? value.trim() : '';
const fixedRoles = new Set(['固定母版', '固定资产母版', '角色母版', '清晰四视图', '怪物母版', '道具母版', '净底母版']);

// 兼容独立 version 及资产号自带 @版本。不要用文件名猜资产身份。
function parseRef(ref, label, art, errors) {
  const ids = new Set(), versions = new Set();
  for (const raw of [ref?.assetId, ref?.asset_id]) {
    const m = /^([A-Z][A-Z0-9_-]{1,39}-[A-Z]+-\d+)(?:@(\d+(?:\.\d+){0,2}))?$/u.exec(clean(raw));
    if (!m) continue;
    ids.add(m[1]);
    if (m[2]) versions.add(m[2]);
  }
  if (clean(ref?.version)) versions.add(clean(ref.version));
  if (ids.size > 1 || versions.size > 1) errors.push(label + ' 资产编号或版本声明冲突');
  return {
    id: [...ids][0], version: [...versions][0], role: clean(ref?.role),
    type: clean(ref?.mediaType) || (art ? 'image' : ''),
    isKeyFrame: ref?.isKeyFrame === true || ref?.is_key_frame === true,
  };
}

// requiredMasters / directing.requiredRefs 按同一送模请求逐项核对。未登记的槽只能记待核。
export function checkRequiredRefs(required, refs, label, errors, warnings, { masters = false } = {}) {
  if (required === undefined) return;
  if (!Array.isArray(required) || !required.length) {
    if (masters || !Array.isArray(required)) warnings.push(label + ' 清单无效或为空，待核');
    return;
  }
  const slots = Array.isArray(refs) ? refs.map((r, i) => parseRef(r, label + ' 附件' + (i + 1), masters, errors)) : null;
  for (const [i, entry] of required.entries()) {
    const at = label + ' 第' + (i + 1) + '项';
    const need = parseRef(entry, at, masters, errors);
    if (!need.id || !['image', 'audio', 'video'].includes(need.type)
      || (masters && (need.type !== 'image' || (need.role && !fixedRoles.has(need.role))))
      || (entry?.version != null && !clean(entry.version)) || (entry?.role != null && !need.role)) {
      warnings.push(at + ' 资产号、版本、用途或媒体类型无效，待核');
      continue;
    }
    const what = at + ' ' + need.id + (need.version ? '@' + need.version : '') + ' ' + (need.role || need.type);
    const candidates = slots?.filter(s => (!s.type || s.type === need.type)
      && (!s.id || s.id === need.id)
      && (!need.version || !s.version || s.version === need.version)
      && (!need.role || !s.role || s.role === need.role)
      && (!masters || (!s.isKeyFrame && (!s.role || fixedRoles.has(s.role)))));
    if (!candidates?.length && slots) errors.push(what + ' 缺少匹配的实绑参考');
    else if (!candidates?.some(s => s.id && s.type && (!(masters || need.role) || s.role) && (!need.version || s.version))) {
      warnings.push(what + ' 未提供完整参考槽元数据，待核');
    }
  }
}
