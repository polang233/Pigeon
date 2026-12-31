// 发布正文只提取列表文字。语言由调用方传入，切换语言时不必再访问 GitHub。
import { mdPreview } from './md.js';

// 仅识别小节名，正文里谈到安装、下载等功能的更新仍要保留。
const ancillary = /先知道|注意事[项項]|[须須]知|已知[问問][题題]|安[装裝]|升[级級]|下[载載]|校[验驗]|[验驗][证證]|[签簽]名|哈希|雜湊|^notes?[:：]?$|\b(?:before you|things to know|good to know|please note|important|known issues?|requirements?|installation|install|upgrad\w*|downloads?|checksums?|verification|verify|hashes|signatures?|sha[- ]?256)\b/i;
const changes = /新功能|更新[内內]容|改[进進]|修[复復]|修正|\b(?:what['’]s new|new features?|changes?|fixes|improvements?)\b/i;

function items(source, fallback) {
  const result = [];
  let skipLevel = 0;
  for (const line of source.split(/\r?\n/)) {
    const s = line.trim();
    // 发布说明常用 Markdown 标题或独占一行的粗体分节。忽略辅助小节及其子节。
    const heading = /^(#{1,6})\s+(.+)$/.exec(s) || /^(?:\*\*|__)(.+?)(?:\*\*|__)[:：]?$/.exec(s);
    if (fallback && heading) {
      const level = heading[2] ? heading[1].length : 7;
      const title = heading[2] || heading[1];
      if (!skipLevel || level <= skipLevel || changes.test(title)) skipLevel = ancillary.test(title) ? level : 0;
      continue;
    }
    const entry = /^ {0,3}(?:[-+*]|\d{1,3}[.)])\s+(.+)$/.exec(line)?.[1];
    if (skipLevel || !entry || /^(?:[>|#]|<!--)|!\[|<img\b/i.test(entry)) continue;
    const text = mdPreview(entry.replace(/<\/?[a-z][^<>]*>/gi, '').replace(/\[([^[\]]+)\]\[[^\]]*\]/g, '$1'), 100);
    if (text) result.push(text);
    if (result.length === 5) break;
  }
  return result;
}

export function releaseNotes(body, language = 'en') {
  if (typeof body !== 'string') return [];
  // 先跳过代码示例，避免把示例里的预设块当成真正的发布说明。
  let fence = '';
  const markdown = body.split(/\r?\n/).filter(line => {
    const start = line.trimStart().slice(0, 3);
    if (fence) {
      if (start === fence) fence = '';
      return false;
    }
    if (start === '```' || start === '~~~') fence = start;
    return !fence;
  }).join('\n');
  const blocks = new Map();
  const pattern = /<!--\s*whatsnew:([\w-]+)\s*-->([\s\S]*?)<!--\s*\/whatsnew\s*-->/gi;
  for (const [, code, source] of markdown.matchAll(pattern)) {
    const lines = items(source, false);
    if (lines.length && !blocks.has(code.toLowerCase())) blocks.set(code.toLowerCase(), lines);
  }
  if (!blocks.size) return items(markdown, true);
  const key = language.toLowerCase();
  return blocks.get(key) || (key === 'zh-hant' && blocks.get('zh-hans')) || blocks.get('en') || blocks.values().next().value;
}
