import { isDeepStrictEqual } from 'node:util';

// 同一套角色供渲染、签发、封存和本地工作台使用。白名单构造，不枚举目录。
export const archiveRoles = Object.freeze({
  纯净母版: '纯净母版.mp4', 字幕版: '手机大字字幕版.mp4', ASS: '.ass', VTT: '.vtt',
});

// 正剧签发单须写清单集。工程展示名可以更自由。
export function releaseEpisode(input) {
  const m = /^(?:EP0*(\d+)|第0*(\d+)集|0*(\d+))$/iu.exec(String(input));
  const n = Number(m?.[1] ?? m?.[2] ?? m?.[3]);
  if (!['string','number'].includes(typeof input) || !Number.isSafeInteger(n) || n < 1) throw Error('请指定正剧集号，如 EP11。');
  return n;
}

// 发布、封存、取签发依据共用同一套签发单路径与摘要大小写口径。
export const signedFilesOf = files=>Array.isArray(files) ? files.map(row=>({...row,
  file:String(row?.file??'').replaceAll('\\','/'),sha256:String(row?.sha256??'').trim().toLowerCase()})) : [];
export const wrongProject=(doc,id)=>['project_id','projectId'].some(k=>doc?.[k]!==undefined && doc[k]!==id);

export function deliveryList(outputs) {
  const materials = [outputs?.cleanMaster, outputs?.subMaster, outputs?.subtitles?.ass, outputs?.subtitles?.vtt];
  const used = new Set();
  const [clean, ...external] = Object.entries(archiveRoles).map(([role, suffix], i) => {
    const { file, sha256 } = materials[i] ?? {};
    if (typeof file !== 'string' || !file.endsWith(suffix) || /[:\\\x00-\x1f]/u.test(file)
        || file.split('/').some(p => !p || p === '.' || p === '..')
        || !/^[a-f0-9]{64}$/u.test(sha256) || used.has(sha256)) {
      throw Error(`交付清单缺件、错版或实物重复，核对 ${role} 的路径和 SHA-256`);
    }
    used.add(sha256);
    return { role, file, sha256 };
  });
  return { internalOnly: [clean], external, authorized: false };
}

export function archiveDelivery(files) {
  const by = role => {
    const hit = files.filter(entry => entry.role === role);
    if (hit.length !== 1) throw Error('归档交付角色缺失或重复 ' + role);
    return { file: hit[0].path, sha256: hit[0].sha256 };
  };
  return deliveryList({ cleanMaster: by('纯净母版'), subMaster: by('字幕版'),
    subtitles: { ass: by('ASS'), vtt: by('VTT') } });
}

export function verifyDelivery(outputs, ...receipts) {
  const current = deliveryList(outputs);
  if (receipts.some(receipt => !isDeepStrictEqual(receipt, current))) {
    throw Error('交付清单不一致，纯净母版限内部留存，对外仅硬字幕版、ASS 和 VTT');
  }
  return current;
}
