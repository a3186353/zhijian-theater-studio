import path from 'node:path';
import { 本地路径 } from './存储.mjs';

const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// 只链接项目内原件，不写素材、缩略图或工作台。独立首看仅交原图，复核时再打开此页。
export function 静帧对照页(dir, page, report, { title = '静帧实物对照', intro = [], notes = {} } = {}) {
  const rows = report.美术核对;
  const finals = rows.filter(r => !r.过程 && r.输出);
  const link = name => path.relative(path.dirname(page), 本地路径(dir, name)).split(path.sep).map(encodeURIComponent).join('/');
  const figures = pairs => {
    const seen = new Set();
    return pairs.map(([role, file]) => {
      if (!file || seen.has(file)) return '';
      seen.add(file);
      const href = link(file);
      return '<figure><a href="' + href + '"><img loading="lazy" src="' + href + '" alt="' + esc(role) +
        '"></a><figcaption>' + esc(role) + ' · ' + esc(path.basename(file)) + '</figcaption></figure>';
    }).join('');
  };
  const sections = finals.map((r, i) => {
    const record = notes[r.输出.sha256] || {};
    const issues = [...report.错误, ...report.警告].filter(e => e.includes(r.名称));
    const inputs = r.参考.map((ref, j) => ['输入 ' + (j + 1) + ' · ' + (ref?.取用身份 || '待核'), ref?.路径]);
    const anchors = Object.entries(r.对照图 || {}).map(([k, f]) => [(r.仅对照 || []).includes(k) ? '仅对照 ' + k : '母版 ' + k, f]);
    const related = record.images || [['一代底图', r.一代底图], ['原输入', r.参考[0]?.路径], ...anchors,
      ['单中前项', finals[i-1]?.输出.路径], ['单中后项', finals[i+1]?.输出.路径]];
    const src = r.上集实片;
    const tagList = Array.isArray(r.对稿) && r.对稿.length ? ' ' + r.对稿.map(([n, use]) => 'L' + n + ' ' + use).join(' · ') : '';
    const decision = record.decision || r.验收 || '待实看与复审';
    const why = record.why || r.独立审图?.note || '';
    return '<section><h2>' + esc(r.名称) + '</h2><small>' + esc(r.来源 || '静态出图') +
      esc(tagList) + '　' + r.输出.width + ' × ' + r.输出.height +
      '　' + esc(r.方式) + '</small><p><b>' + esc(decision) + '</b>　' + esc(why) +
      '</p><div class="grid">' + figures([['本次候选', r.输出.路径], ...related]) + '</div>' +
      (src ? '<p><a href="' + link(src.路径) + '">核上集签发片尾 · ' + esc(src.签发) + '</a></p>' : '') +
      '<details><summary>取用依据与本项检查 · ' + issues.length + ' 条</summary><p>' + issues.map(esc).join('<br>') +
      '</p><div class="grid">' + figures([...inputs, ...anchors]) + '</div><small>对照摘要 ' + esc(r.对照摘要) +
      '</small></details></section>';
  }).join('\n');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>
body{background:#f6f5ef;color:#192f35;margin:0;font:16px/1.75 system-ui,"Microsoft YaHei",sans-serif}
main{max-width:1360px;margin:auto;padding:3vw}header,section{padding:24px 0;border-bottom:1px solid #c7ceca}
h1,h2{line-height:1.35;margin:0 0 .4em}h2{font-size:21px}b,a,summary{color:#835026}summary{cursor:pointer}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,288px),1fr));gap:14px}
img{background:#141c26;object-fit:contain;width:100%;height:clamp(190px,18vw,300px);display:block}
figure{margin:0;min-width:0}figcaption,small{display:block;color:#49616a;font-size:13px;overflow-wrap:anywhere}details{margin-top:12px}
</style><main><header><h1>${esc(title)}</h1>
<small>${finals.length} 张候选　·　${rows.filter(x => x.过程).length} 张过程图　·　${esc(report.状态)}　·　点图查看原始像素</small>
${intro.map(s => '<p>' + esc(s) + '</p>').join('')}<details><summary>全部机检记录（含未出图项与过程图）</summary>
<p>${[...report.错误, ...report.警告].map(esc).join('<br>')}</p>
${rows.filter(x => x.过程).map(x => '<p>' + esc(x.名称) + '　' + esc(x.对照摘要) + '</p>').join('')}</details>
</header>${sections}</main></html>\n`;
}
