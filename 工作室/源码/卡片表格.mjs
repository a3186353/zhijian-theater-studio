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
