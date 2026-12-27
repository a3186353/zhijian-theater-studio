export function sourceRange(value) {
  const raw=String(value ?? '').normalize('NFKC').trim();
  const span=/^L?(\d+)\s*[-—–~至]\s*L?(\d+)(?:\s*\([^()\n]*\))?[\s。]*$/iu.exec(raw);
  return span ? span.slice(1).map(Number) : null;
}

export function headerRange(header) {
  const line=String(header).normalize('NFKC').match(/原著(?:章段|对应|范围|区间)?(?:起止)?行号?\s*[:=]\s*([^|;\n]+)/u);
  return sourceRange(line?.[1]);
}

export function restrictSource(chapters,range) {
  if (!range) return;
  const [a,b]=range;
  if (!(Number.isSafeInteger(a) && Number.isSafeInteger(b) && a>0 && a<=b) ||
      a<chapters[0].meta.start_line || b>chapters.at(-1).meta.end_line ||
      chapters.some((c,i)=>i>0 && c.chNo!==chapters[i-1].chNo+1)) throw Error('取材行号须在指定的连续章节内');
  for(const ch of chapters) {
    const {start_line:start,end_line:end}=ch.meta;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>b||end<a)throw Error('取材行号与章号不相交或缺原文行号');
    const from=Math.max(start,a),to=Math.min(end,b);
    ch.partial=from!==start || to!==end;
    ch.body=ch.body.split('\n').slice(from-start,to-start+1).join('\n');
    ch.meta={...ch.meta,start_line:from,end_line:to};
  }
}
