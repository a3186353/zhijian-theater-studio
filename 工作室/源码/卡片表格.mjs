// 只识别有表头和分隔行的 Markdown 表格。表内转义竖线不占列。
export function rawTableCells(text) {
  const s = text.trim();
  const cells = [];
  let cell = '';
  let trailing = false;
  for (let i = s.startsWith('|') ? 1 : 0; i < s.length; i++) {
    trailing = s[i] === '|';
    if (trailing) {
      cells.push(cell.trim());
      cell = '';
    } else if (s[i] === '\\' && (s[i + 1] === '|' || s[i + 1] === '\\')) {
      cell += s[i] + s[++i];
    } else cell += s[i];
  }
  if (!trailing) cells.push(cell.trim());
  return cells;
}

function tableCells(text) {
  return rawTableCells(text).map(s => s.replace(/\\\|/gu, '|').replaceAll('\x60','').trim());
}

// 三个入口共读同一格。旧长表只读专列，避免把旁注的弃图当成实挂。
export function *directorReferenceRows(markdown) {
  for (const {headers, rows} of markdownTables(markdown)) {
    const names = headers.map(h=>h.replaceAll('**','').trim());
    const id = names.findIndex(h=>/^(段号|镜号|镜头编号)$/u.test(h));
    if (id < 0) continue;
    const old = names.findIndex(h=>h.includes('参考取舍'));
    const detail = names.includes('展开依据');
    const selected = old >= 0 ? [old] : names.flatMap((h,i) =>
      (detail ? /^(?:展开依据|空间或声画起落)$/u : /看谁|^(?:视觉)?主体$|可见变化|看见什么变化/u).test(h) ? [i] : []);
    if (!selected.length) continue;
    for (const {cells,line} of rows) {
      const seg = cells[id]?.replaceAll('**','').trim();
      if (!seg || /[<〈]/u.test(seg)) continue;
      yield {seg, line, detail, value:selected.map(i=>cells[i]).filter(Boolean).join('；')};
    }
  }
}

export function markdownTables(markdown) {
  const lines = markdown.replace(/^\uFEFF/u, '').split(/\r\n?|\n/u);
  const tables = [];
  let fence;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].trim();
    if (fence) {
      if (fence.test(text)) fence = undefined;
      continue;
    }
    const block = /^(\x60{3,}|~{3,})/u.exec(text)?.[1];
    if (block) {
      fence = new RegExp('^' + block[0] + '{' + block.length + ',}$', 'u');
      continue;
    }
    if (!text.includes('|') || !lines[i + 1]?.includes('|')) continue;
    const separators = tableCells(lines[i + 1]);
    if (!separators.length || !separators.every(s => /^:?-+:?$/u.test(s))) continue;
    const headers = tableCells(text).map(s => s.replaceAll('**', '').trim());
    const rows = [];
    tables.push({ line: i + 1, headers, rows });
    i++;
    while (lines[i + 1]?.includes('|') && !/^\s*(?:>|#|\x60{3,}|~{3,})/u.test(lines[i + 1])) {
      if (lines[i + 2]?.includes('|') && tableCells(lines[i + 2]).every(s => /^:?-+:?$/u.test(s))) break;
      const cells = tableCells(lines[++i]);
      rows.push({ line: i + 1, cells });
    }
  }
  return tables;
}

// 旧备稿器通过开头的竖线判断表格。只补真实表格缺失的外边，不碰散文。
export function ledgerLines(markdown) {
  const lines = markdown.split(/\r\n?|\n/u);
  const wrap = i => {
    if (!lines[i].trimStart().startsWith('|')) lines[i] = '| ' + lines[i];
  };
  for (const {line,rows} of markdownTables(markdown)) {
    wrap(line - 1);
    wrap(line);
    for (const row of rows) wrap(row.line - 1);
  }
  return lines;
}
