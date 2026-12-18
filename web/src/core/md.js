// 把 agent 发出去的正文、回信（多半是 Markdown）转成网页标记，在任务详情和频道里看全文。
// 只认常用的几样：标题、段落、列表（含一层嵌套和 [ ] 勾选）、引用、代码块、表格、分隔线，行内的代码、粗体、斜体、删除线、链接。
// 安全：正文、代码和链接地址分别转义；链接只留 http(s) 和 mailto，图片只当链接显示（不从外面加载东西）。
// 纯函数，不碰 DOM，node 里也能测（test/md.test.mjs）。mdToHtml 返回 raw() 包好的标记，mdPreview 返回纯文本。
import { esc, raw } from '../html.js';
import { t } from '../i18n.js';

// 代码和链接先占位。强调标记只处理普通文字，不能改写 href 或进入标签属性。
const tokens = /(`{1,2})([^`\n]+)\1|(!?)\[([^[\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\)|(^|[\s(（])(https?:\/\/[^\s<>"'`）)]+)/gi;
const codeOnly = /(`{1,2})([^`\n]+)\1/g;
function inline(text, plain = false, links = true) {
  const parts = [], literal = plain ? s => s : esc;
  const hold = s => `\0${parts.push(s) - 1}\0`;
  if (plain && text.endsWith('…')) text = text.replace(/!?\[([^[\]]*)\]\([^)]*…$/, '$1…');
  let s = text.replaceAll('\0', '').replace(links ? tokens : codeOnly, (match, ticks, code, image, label, url, pre, bare) => {
    if (ticks) return hold(plain ? code : `<code>${esc(code)}</code>`);
    const href = bare || url;
    const body = bare ? literal(bare) : inline(label || (image ? t('md.image') : ''), plain, false);
    if (plain || !/^(https?:\/\/|mailto:)/i.test(href)) return (pre || '') + hold(body);
    return (pre || '') + hold(`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${image ? '🖼 ' : ''}${body}</a>`);
  });
  const wrap = tag => plain ? '$1' : `<${tag}>$1</${tag}>`;
  s = literal(s).replace(/\*\*([^*\n]+)\*\*/g, wrap('strong')).replace(/__([^_\n]+)__/g, wrap('strong'))
    .replace(/(^|[^*])\*([^*\s][^*\n]*?)\*(?!\*)/g, plain ? '$1$2' : '$1<em>$2</em>')
    .replace(/(^|[^\w_])_([^_\s][^_\n]*?)_(?![\w_])/g, plain ? '$1$2' : '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, wrap('del'));
  // 到达预览字数上限时，只清掉未闭合的标记。已经配对的代码还在占位符里。
  if (plain && s.endsWith('…')) s = s.replace(/(?:\*\*|__|~~|`)([^*`~]*)…$/, '$1…');
  return s.replace(/\0(\d+)\0/g, (_, i) => parts[i]);
}

const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;

const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

// 只返回纯文本，供 html 模板转义。按行识别块标记，再合成一行，代码里的符号照原样保留。
export function mdPreview(src, limit = 160) {
  if (limit <= 0) return '';
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const parts = [];
  let fence = '', table = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line) { table = false; continue; }
    if (fence) {
      if (line.startsWith(fence)) fence = '';
      else parts.push(line);
      continue;
    }
    line = line.replace(/^(?:>\s*)+/, '');
    fence = FENCE.exec(line)?.[1] || '';
    if (fence || RULE.test(line)) continue;
    if (line.includes('|') && isTableSep(lines[i + 1] || '')) { table = true; i++; }
    else if (!line.includes('|')) table = false;
    if (table) line = cells(line).join(' · ');
    const item = LIST.exec(line);
    if (item) line = item[3].replace(/^\[[ xX]\]\s+/, '');
    line = line.replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, '');
    const value = inline(line, true).trim();
    if (value) parts.push(value);
  }
  const text = parts.join(' · ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit - 1).join('').trimEnd() + '…' : text;
}

// 没有另填任务名时，仅取首行首句。保留标识符中的小数点，完整请求仍由正文展示。
export function briefTitle(src) {
  const text = mdPreview(String(src || '').trim().slice(0, 512), 40);
  return text.split(/ · |[。！？]|[.!?]\s/, 1)[0].trim() || text;
}

export function mdToHtml(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(l => inline(l)).join('<br>')}</p>`); para.length = 0; } };
  while (i < lines.length) {
    const l = lines[i];
    // 代码块
    const fence = FENCE.exec(l);
    if (fence) {
      flush();
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code${fence[2] ? ` data-lang="${esc(fence[2])}"` : ''}>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (!l.trim()) { flush(); i++; continue; }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (h) { flush(); const n = Math.min(6, h[1].length + 2); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
    if (RULE.test(l)) { flush(); out.push('<hr>'); i++; continue; }
    // 表格：一行表头，下一行是 |---|---|
    if (l.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flush();
      const head = cells(l), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<div class="mdtable"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>/.test(l)) {
      flush();
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${mdToHtml(q.join('\n'))}</blockquote>`);
      continue;
    }
    if (LIST.test(l)) {
      flush();
      // 收齐这一串列表（含缩进的下一层和接着上一项写的续行），递归画
      const base = LIST.exec(l)[1].length, ordered = /\d/.test(LIST.exec(l)[2]);
      const items = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]);
        if (m && m[1].length <= base + 1) { items.push([m[3]]); i++; continue; }
        if (!lines[i].trim() || !items.length) break;
        if (m || /^\s{2,}/.test(lines[i])) { items.at(-1).push(lines[i].replace(new RegExp(`^\\s{0,${base + 4}}`), '')); i++; continue; }
        break;
      }
      const li = ([first, ...rest]) => {
        const box = /^\[([ xX])\]\s+(.*)$/.exec(first);
        const head = box ? `<input type="checkbox" disabled${box[1] !== ' ' ? ' checked' : ''}> ${inline(box[2])}` : inline(first);
        const sub = rest.length ? (LIST.test(rest[0]) ? mdToHtml(rest.join('\n')).s : `<br>${rest.map(l => inline(l)).join('<br>')}`) : '';
        return `<li${box ? ' class="task"' : ''}>${head}${sub}</li>`;
      };
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(li).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    para.push(l);
    i++;
  }
  flush();
  return raw(out.join(''));
}

// 单独一处斜体、删除线或裸链接也要走全文渲染。
export const looksMd = s => /(^|\n)[ \t]*(#{1,6}\s|[-*+]\s|\d+[.)]\s|```|~~~|>|\|.*\||[-*_]{3,})|\*[^*\n]+\*|__[^_\n]+__|(^|[^\w_])_[^_\s][^_\n]*_(?!\w)|~~[^~\n]+~~|\[[^[\]\n]*\]\([^)]+\)|`[^`\n]+`|https?:\/\//i.test(String(s || ''));
