import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';

// 网页由操作者或浏览器助手只读核对。只接受本进程发起的现场回读，不从项目里加载旧结论。
const sessions = new WeakMap();
const windowMs = 5 * 60 * 1000;
const stop = why => { throw Error('[网页锁帧] ' + why); };

export async function readWebFrames(request) {
  if (!process.stdin.isTTY) stop('请用交互终端回读，不能重放报告文件');
  const input = createInterface({ input: process.stdin, terminal: false });
  let timer;
  try {
    process.stderr.write('请从新打开的画布逐镜回读，五分钟内提交一行 JSON。' + JSON.stringify(request) + '\n');
    return await new Promise((resolve, reject) => {
      input.once('line', resolve);
      input.once('close', () => reject(Error('网页回读已取消')));
      timer = setTimeout(() => reject(Error('网页回读超时')), windowMs);
    });
  } finally {
    clearTimeout(timer);
    input.close();
  }
}

export async function requestWebFrames(ep, locked, read) {
  if (!locked.size || typeof read !== 'function') stop('缺少锁帧镜头或现场回读入口');
  const start = Date.now();
  const nonce = randomUUID();
  const line = await read({ nonce, version: ep.ownerTag, shots: [...locked] });
  if (typeof line !== 'string' || line.length > 65536) stop('回读格式错误');
  const { nonce: answer, url, rows } = JSON.parse(line);
  if (answer !== nonce || Date.now() - start > windowMs) stop('不是本次回读或已超时');
  const workspace = typeof url === 'string' && /^https:\/\/(?:www\.)?oiioii\.(?:tv|ai)\/space\/([a-z0-9-]+)\/?$/iu.exec(url)?.[1];
  if (!workspace || !Array.isArray(rows) || rows.length !== locked.size) stop('工作区或回读镜数不符');
  const ticket = {};
  sessions.set(ticket, { start, workspace, version: ep.ownerTag, rows });
  return ticket;
}

export function verifyWebFrames(ticket, ep, locked, report) {
  const session = sessions.get(ticket);
  sessions.delete(ticket);
  if (!session || session.version !== ep.ownerTag || report?.模式 !== 'live'
    || Date.now() < session.start || Date.now() - session.start > windowMs) stop('需要当前采用版本的在线回读');
  const { workspace, rows, start } = session;
  const verified = new Map();
  const ids = new Set();
  for (const seg of locked) {
    const shot = ep.shots.find(s => s.seg === seg);
    const hits = report.OiiOii明细.filter(r => r.seg === ep.oiioiiDir + '/' + seg ||
      (r.seg === seg && r.sourceDir === ep.oiioiiDir));
    const live = hits[0], node = live?.frameNode;
    if (hits.length !== 1 || !live.matched || !live.assetId || ids.has(live.assetId)
      || live.status !== 'empty' || !live.remotePromptHash || live.remotePromptHash !== live.promptHash
      || live.remoteDuration !== shot.duration || !node || node.workspace !== workspace
      || node.version !== ep.ownerTag || node.mode !== shot.mode || node.model !== shot.model
      || node.ratio !== shot.ratio || node.resolution !== shot.resolution || node.status !== 'empty'
      || !isDeepStrictEqual(node.hashes, shot.refs.map(r => r.sha256))) stop(seg + ' 云端空节点与采用版不一致');
    const selected = rows.filter(r => r?.assetId === live.assetId);
    const row = selected[0];
    if (selected.length !== 1 || row.title !== node.title || !row.title?.startsWith(seg + '｜')
      || row.mode !== '首尾帧' || row.model !== 'HappyWan'
      || row.settings !== [shot.ratio, shot.duration + 's', shot.resolution].join(' · ')) {
      stop(seg + ' 选中节点、模式或参数不符');
    }
    const single = shot.mode === 'firstframe2Video';
    if ((!single && shot.mode !== 'frame2Video') || node.uris.length !== (single ? 1 : 2)
      || new Set(node.uris).size !== node.uris.length
      || new Set(node.hashes).size !== node.uris.length
      || !node.uris.every(u => /^hogi:\/\/image\/(?!pending_|dryrun_)[\w.-]+$/u.test(u))) stop(seg + ' 图槽数量或内容不符');
    const slots = node.uris.map((u, i) => [i ? '尾帧' : '首帧', u.slice('hogi://image/'.length)]);
    if (!isDeepStrictEqual(row.slots, slots) || !isDeepStrictEqual(row.empty, single ? ['尾帧'] : [])) {
      stop(seg + ' 首尾图、顺序或空尾槽不符');
    }
    ids.add(live.assetId);
    verified.set(seg, { seg, workspace, ...Object.fromEntries(['assetId','title','model','mode','settings','slots','empty'].map(k => [k,row[k]])),
      required: shot.mode, hashes: node.hashes, promptHash: live.remotePromptHash, startedAt: new Date(start).toISOString() });
  }
  if (!verified.size || verified.size !== rows.length) stop('锁帧范围不完整');
  return verified;
}
