import fs from 'node:fs';
import path from 'node:path';
import { 分章原文 } from './小说分章.mjs';
import { 本地路径, 安全输出路径, SHA, JSON字节, 发布文件组 } from './存储.mjs';
import { 登记, 保存, 精确版本, 采用版本 } from './资产.mjs';
import { naturalCompare, parseZhOrArabicInt, ZH_OR_ARABIC_NUM_PATTERN } from './连戏与批处理门禁.mjs';

export function 导入(ctx, r, 预演) {
  const source = String(r.来源相对路径 ?? '').replaceAll('\\', '/');
  const file = 本地路径(ctx.dir, source);
  if (!/^(来源\/待接入\/|生产过程\/制作准备\/原文接入\/).+\.txt$/iu.test(source))
    throw Error('原文须位于本项目来源/待接入或生产过程/制作准备/原文接入内。');
  const opts = {};
  for (const k of ['模式', '编码', '章节起始行']) if (r[k] !== undefined) opts[k] = r[k];
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 128 * 1024 * 1024) throw Error('原文须为 128 MiB 以内的普通 TXT。');
  const bytes = fs.readFileSync(file);
  if (r.原文SHA256 !== undefined && SHA(bytes) !== r.原文SHA256) throw Error('待接入文件与指定原文 SHA256 不符。');
  const split = 分章原文(bytes, opts);
  const identity = [ctx.id, source, split.原文SHA256, opts];
  if (opts.模式 !== '手工') {
    // 旧自动规则将句末叹号章题留在正文；新边界单独编号，旧索引仍可按原编号取用。
    const 新增边界 = split.片段.filter(段 => 段.类型 === '章节' && /[！!]$/u.test(段.标题)).map(段 => 段.起始行);
    if (新增边界.length) identity.push(新增边界);
  }
  const id = 'NOVEL-' + SHA(JSON.stringify(identity));
  const dir = '来源/小说接入/' + id;
  const name = path.basename(file);
  const index = { 格式版本: 1, 项目编号: ctx.id, 导入编号: id, 原文相对路径: dir + '/原稿/' + name, 分章规则: opts, ...split };
  if (预演) return index;
  const serialized = JSON字节(index);
  发布文件组(ctx.dir, dir, [{ 名称: '原稿/' + name, 内容: bytes }, { 名称: '来源索引.json', 内容: serialized }], { 本次新目录: ctx.本次新目录 });
  ctx.db.prepare('INSERT OR IGNORE INTO 原文 VALUES(?,?,?)').run(id, dir + '/来源索引.json', SHA(serialized));
  return { 导入编号: id, 原文SHA256: split.原文SHA256, 章节数: split.章节数, 来源索引: dir + '/来源索引.json' };
}
function 核对(ctx, id) {
  const row = ctx.db.prepare('SELECT 文件,索引SHA256 FROM 原文 WHERE 导入编号=?').get(id);
  if (!row) throw Error('本项目未登记该原文。');
  const json = fs.readFileSync(本地路径(ctx.dir, row.文件));
  if (SHA(json) !== row.索引SHA256) throw Error('来源索引内容已变。');
  const index = JSON.parse(json);
  const bytes = fs.readFileSync(本地路径(ctx.dir, index.原文相对路径));
  if (index.项目编号 !== ctx.id || index.导入编号 !== id || SHA(bytes) !== index.原文SHA256)
    throw Error('正式原稿与登记的来源不一致。');
  return { index, bytes };
}
// 工作台只取核过的集内原文。多次导入时须有唯一来源，不能按数据库末行猜。
export function 只读取材行段(ctx,range,importId) {
  if (!range || !ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='原文'").get()) return [];
  const imports=ctx.db.prepare('SELECT 导入编号 FROM 原文').all();
  if (!imports.length) return [];
  const id=importId || (imports.length===1 && imports[0].导入编号);
  if (!id) throw Error('多份原著，当前集缺唯一来源编号');
  const {index,bytes}=核对(ctx,id);
  const [a,b]=range;
  const chapters=index.片段.filter(p=>p.类型==='章节');
  if (!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<1||a>b||a<chapters[0]?.起始行||b>chapters.at(-1)?.结束行)
    throw Error('取材行号超出登记原文');
  return chapters.flatMap((p,i)=>{
    if (p.起始行>b||p.结束行<a) return [];
    const from=Math.max(a,p.起始行),to=Math.min(b,p.结束行);
    const text=章节数据(index,bytes,p.序号).body.replace(/^\uFEFF/u,'').replaceAll('\r\n','\n')
      .split('\n').slice(from-p.起始行,to-p.起始行+1).join('\n');
    return [{chapter:i+1,from,to,text,title:p.标题}];
  });
}

export function 核验原文(ctx, r) {
  const { index } = 核对(ctx, r.导入编号);
  return { 导入编号: index.导入编号, 原文SHA256: index.原文SHA256, 章节数: index.章节数 };
}

// 在消费端复核原稿、索引、元数据和导出的正文。仅缓存本次请求，避免每章重读整本。
export function 分章复核器(ctx) {
  const imports=new Map();
  const registered=ctx?.db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='原文'").get()
    && ctx.db.prepare('SELECT 1 FROM 原文 LIMIT 1').get();
  return (chapterNo,meta,body)=>{
    if (!registered) {
      if(meta.import_id && ctx?.db) throw Error('分章来源未登记，无法核实第 '+chapterNo+' 章');
      return false;
    }
    if (!meta.import_id) throw Error('分章缺来源编号，请从已登记原稿重新导出第 '+chapterNo+' 章');
    if (imports.size && !imports.has(meta.import_id)) throw Error('同一取材包混入多个原文导入编号，请先锁定同一份原稿');
    if (!imports.has(meta.import_id)) imports.set(meta.import_id,核对(ctx,meta.import_id));
    const {index,bytes}=imports.get(meta.import_id);
    const part=index.片段.filter(p=>p.类型==='章节')[chapterNo-1];
    if (!part || meta.chapter_no!==chapterNo || meta.segment_index!==part.序号 || meta.sha256!==part.SHA256 ||
        meta.title!==part.标题 || meta.start_line!==part.起始行 || meta.end_line!==part.结束行 ||
        章节数据(index,bytes,part.序号).body.replace(/^\uFEFF/u,'').replaceAll('\r\n','\n')!==body.replaceAll('\r\n','\n'))
      throw Error('第 '+chapterNo+' 章正文、行号或指纹与登记原稿不符，拒绝取材');
    return true;
  };
}
function 章节数据(index, bytes, i) {
  const part = index.片段[i - 1];
  if (part?.类型 !== '章节') throw Error('所选片段不是已识别章节：' + i);
  const slice = bytes.subarray(part.起始字节, part.结束字节);
  if (SHA(slice) !== part.SHA256) throw Error('所选章节字节与索引不符。');
  return { body: new TextDecoder(index.编码, { fatal: true, ignoreBOM: true }).decode(slice),
    source_mapping: { 导入编号: index.导入编号, 原文SHA256: index.原文SHA256, 片段序号: i,
      起始字节: part.起始字节, 结束字节: part.结束字节, 片段SHA256: part.SHA256 } };
}
function 解析章节范围(spec, totalChapters) {
  if (typeof spec !== 'string' || !spec.trim()) throw Error('章节范围须为非空字符串（如 "1-20" 或 "全部"）。');
  const text = spec.trim();
  if (text === '全部') {
    if (!totalChapters) throw Error('当前原文未识别任何章节。');
    return Array.from({ length: totalChapters }, (_, i) => i + 1);
  }
  const set = new Set();
  for (const raw of text.split(/[,，]/u)) {
    const part = raw.trim();
    if (!part) throw Error('无效的章节范围：' + spec);
    const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/u);
    if (!m) throw Error('章节范围格式错误：' + part);
    const start = Number(m[1]);
    const end = m[2] !== undefined ? Number(m[2]) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > totalChapters) {
      throw Error(`章节范围越界：${part}（共 ${totalChapters} 章）。`);
    }
    for (let n = start; n <= end; n++) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}
export function 选章(ctx, r) {
  const { index, bytes } = 核对(ctx, r.导入编号);
  if (r.片段序号 !== undefined && r.章节范围 !== undefined) throw Error('片段序号与章节范围只能二选一。');
  if (r.自动采用 !== undefined && typeof r.自动采用 !== 'boolean') throw Error('自动采用须为布尔值。');
  let list = r.片段序号;
  if (r.章节范围 !== undefined) {
    const chapterParts = index.片段.filter(p => p.类型 === '章节');
    const chNos = 解析章节范围(r.章节范围, chapterParts.length);
    list = chNos.map(chNo => chapterParts[chNo - 1].序号);
  }
  if (!Array.isArray(list) || !list.length || list.some((n, i) => !Number.isSafeInteger(n) || n <= (list[i - 1] ?? 0) || index.片段[n-1]?.类型 !== '章节'))
    throw Error('片段序号须为非空、递增的章节片段编号。');
  const 章节 = list.map(i => {
    const old = ctx.db.prepare('SELECT 资产编号 FROM 选章 WHERE 导入编号=? AND 片段序号=?').get(index.导入编号, i);
    let item;
    if (old) {
      核对章节正文(ctx, old.资产编号, '1.0.0', 章节数据(index, bytes, i));
      item = { 资产编号: old.资产编号, 版本号: '1.0.0' };
    } else {
      const 标题 = index.片段[i - 1].标题;
      const { 资产编号 } = 登记(ctx, { 类型: 'CH', 标题 });
      const body = { schema_version: 1, project_id: ctx.id, asset_id: 资产编号, version: '1.0.0', type: 'CH',
        title: 标题, source_kind: '原文事实', refs: [], data: 章节数据(index, bytes, i) };
      const result = 保存(ctx, { 资产编号, 版本号: '1.0.0', 资产正文对象: body }, { 接入原文: true });
      ctx.db.prepare('INSERT INTO 选章 VALUES(?,?,?)').run(index.导入编号, i, 资产编号);
      item = result;
    }
    if (r.自动采用) {
      const adopted = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(item.资产编号);
      if (adopted?.版本号 !== '1.0.0') {
        采用版本(ctx, { 资产编号: item.资产编号, 版本号: '1.0.0', 依据: r.采用依据 ?? '正式原稿无损分章自动采用' });
      }
      item = { ...item, 已采用: true };
    }
    return item;
  });
  return { 章节 };
}
export function 校验章节(ctx, id, version) {
  const source = ctx.db.prepare('SELECT * FROM 选章 WHERE 资产编号=?').get(id);
  if (!source) throw Error('此资产没有原文绑定。');
  const { index, bytes } = 核对(ctx, source.导入编号);
  return 核对章节正文(ctx, id, version, 章节数据(index, bytes, source.片段序号));
}
function 核对章节正文(ctx, id, version, expected) {
  const { body } = 精确版本(ctx, id, version);
  if (JSON.stringify(body.data) !== JSON.stringify(expected)) throw Error('章节正文或来源映射与原稿不符。');
  return { 资产编号: id, 版本号: version, ...expected.source_mapping };
}

function 扫描索引卡覆盖(indexDirAbs) {
  const covered = new Map();
  if (!fs.existsSync(indexDirAbs)) return covered;
  const headingRe = new RegExp(`^###\\s*第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章`, 'gmu');
  for (const name of fs.readdirSync(indexDirAbs).sort(naturalCompare)) {
    if (!name.endsWith('.md')) continue;
    const text = fs.readFileSync(path.join(indexDirAbs, name), 'utf8');
    for (const m of text.matchAll(headingRe)) {
      const chNo = parseZhOrArabicInt(m[1]);
      if (chNo !== null && chNo > 0) covered.set(chNo, `索引卡/${name}`);
    }
  }
  return covered;
}

export function 导出分章(ctx, r = {}) {
  let importId = r.导入编号;
  if (!importId) {
    const latest = ctx.db.prepare('SELECT 导入编号 FROM 原文 ORDER BY rowid DESC LIMIT 1').get();
    if (!latest) throw Error('本项目尚未导入原文。');
    importId = latest.导入编号;
  }
  const { index, bytes } = 核对(ctx, importId);
  const rawOutDir = String(r.输出目录 ?? '').trim();
  const outRel = (rawOutDir || '制作资料/原著分章').replaceAll('\\', '/').replace(/\/+$/u, '');
  const outAbs = 安全输出路径(ctx.dir, outRel);
  const bodyDirAbs = path.join(outAbs, '正文');
  const indexDirAbs = path.join(outAbs, '索引卡');
  fs.mkdirSync(outAbs, { recursive: true });
  fs.mkdirSync(bodyDirAbs, { recursive: true });
  fs.mkdirSync(indexDirAbs, { recursive: true });

  const chMap = new Map();
  for (const row of ctx.db.prepare('SELECT 片段序号, 资产编号 FROM 选章 WHERE 导入编号=?').all(importId)) {
    const adopted = ctx.db.prepare('SELECT 版本号 FROM 采用 WHERE 资产编号=?').get(row.资产编号);
    chMap.set(row.片段序号, { id: row.资产编号, adopted: Boolean(adopted) });
  }
  const cardCovered = 扫描索引卡覆盖(indexDirAbs);
  const decoder = new TextDecoder(index.编码, { fatal: true, ignoreBOM: true });
  const chapterParts = index.片段.filter(p => p.类型 === '章节');

  const rows = [];
  let chCount = 0;
  let adoptedCount = 0;
  let indexedCount = 0;

  for (let i = 0; i < chapterParts.length; i++) {
    const part = chapterParts[i];
    const chNo = i + 1;
    const slice = bytes.subarray(part.起始字节, part.结束字节);
    if (SHA(slice) !== part.SHA256) throw Error('导出分章时检测到字节校验失败：片段 ' + part.序号);
    const bodyText = decoder.decode(slice).replace(/^\uFEFF/u, '');
    const chInfo = chMap.get(part.序号) ?? null;
    if (chInfo) chCount++;
    if (chInfo?.adopted) adoptedCount++;
    const cardRel = cardCovered.get(chNo) ?? null;
    if (cardRel) indexedCount++;

    const fileName = `Ch${String(chNo).padStart(3, '0')}.md`;
    const header = [
      '---',
      `chapter_no: ${chNo}`,
      `title: ${JSON.stringify(part.标题)}`,
      `import_id: ${JSON.stringify(index.导入编号)}`,
      `segment_index: ${part.序号}`,
      `start_line: ${part.起始行}`,
      `end_line: ${part.结束行}`,
      `sha256: ${JSON.stringify(part.SHA256)}`,
      `ch_asset_id: ${chInfo ? JSON.stringify(chInfo.id) : 'null'}`,
      '---',
      '',
      '<!-- ORIGINAL_BODY_START -->',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(bodyDirAbs, fileName), header + bodyText, 'utf8');

    const safeTitle = part.标题.replaceAll('|', '\\|');
    const charLen = bodyText.replace(/\s+/gu, '').length;
    const chCol = chInfo ? (chInfo.adopted ? `${chInfo.id} (已采用)` : `${chInfo.id} (未采用)`) : '—';
    const cardCol = cardRel ? `[已建](${cardRel})` : '待补';
    rows.push(`| ${chNo} | ${safeTitle} | L${part.起始行}–L${part.结束行} | ${charLen} | ${chCol} | ${cardCol} | [Ch${String(chNo).padStart(3, '0')}](正文/${fileName}) |`);
  }

  const chapterNumAnomalies = [];
  let prevDocNum = null;
  const titleChRe = new RegExp(`^第\\s*(${ZH_OR_ARABIC_NUM_PATTERN})\\s*章`, 'u');
  for (let i = 0; i < chapterParts.length; i++) {
    const title = chapterParts[i].标题;
    const m = title.match(titleChRe);
    const docNum = m ? parseZhOrArabicInt(m[1]) : null;
    if (docNum !== null && prevDocNum !== null && docNum !== prevDocNum + 1) {
      chapterNumAnomalies.push(`章序 #${i + 1}（\`Ch${String(i + 1).padStart(3, '0')}.md\`）原著标题为「${title}」（紧接第 ${prevDocNum} 章之后，属原稿自身标号跳变/倒挂，非程序误切）`);
    }
    if (docNum !== null) prevDocNum = docNum;
  }

  const catalog = [
    `# ${ctx.id} 原著分章目录索引`,
    '',
    `- **导入编号**：\`${index.导入编号}\``,
    `- **原稿相对路径**：\`${index.原文相对路径}\``,
    `- **原文编码 / 字节**：\`${index.编码}\` / \`${index.字节数}\` B（SHA-256: \`${index.原文SHA256}\`）`,
    `- **总章数**：${chapterParts.length} 章｜**已建 CH 资产**：${chCount} 章（已采用 ${adoptedCount} 章）｜**已出索引卡**：${indexedCount} 章`,
    ...(chapterNumAnomalies.length ? [`- **原著章号异常提示**：${chapterNumAnomalies.join('；')}`] : []),
    '',
    '| 章号 | 章节标题 | 原著行号 | 字数 | CH 资产 | 索引卡 | 正文 |',
    '| ---: | --- | --- | ---: | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
  const catalogAbs = path.join(outAbs, '000_目录索引.md');
  const catalogRel = path.relative(ctx.dir, catalogAbs).replaceAll('\\', '/');
  fs.writeFileSync(catalogAbs, catalog, 'utf8');

  return {
    导入编号: index.导入编号,
    章节数: chapterParts.length,
    输出目录: outRel,
    目录文件: catalogRel,
    已导出文件数: chapterParts.length,
    已建CH数: chCount,
    已出索引卡数: indexedCount,
  };
}
