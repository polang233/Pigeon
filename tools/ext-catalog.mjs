// 扩展页的目录 web/ext/catalog.json：核对，或在改过以后盖上新的校验值和版本。说明见 docs/EXTENSIONS.md。
//   node tools/ext-catalog.mjs check   格式、校验值和素材都对得上
//   node tools/ext-catalog.mjs stamp [--bump]   重算素材的校验值，素材变了版本加一。只改了文字或卡片时加 --bump
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readCatalog } from '../web/src/core/extensions.js';

const web = path.resolve(import.meta.dirname, '../web');
export const FILE = path.join(web, 'ext/catalog.json');
export const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(path.join(web, file))).digest('hex');
// 要从仓库下载的素材：主题的缩略图和每个时段的画面
export const filesOf = cat => Object.values(cat.items).flatMap(x => (x.type === 'scene' ? [x.thumb, ...x.moments] : []));

// 一件东西占一行，改动在 git 里好看清
export function format(cat) {
  const { items, agents, ...head } = cat;
  const row = v => JSON.stringify(v);
  return `{
${Object.entries(head).map(([k, v]) => ` ${row(k)}: ${row(v)},\n`).join('')} "agents": [
${agents.map(a => `  ${row(a)}`).join(',\n')}
 ],
 "items": {
${Object.entries(items).map(([k, v]) => `  ${row(k)}: ${row(v)}`).join(',\n')}
 }
}
`;
}

export function check(cat = load()) {
  const out = [], clean = readCatalog(cat);
  if (!clean) return ['格式不对，页面读不出来'];
  const used = new Set(cat.agents.flatMap(a => a.shelves.flatMap(s => s.items)));
  for (const id of Object.keys(cat.items)) {
    if (!clean.items[id]) out.push(`${id}：有字段不合规，页面会跳过它`);
    if (!used.has(id)) out.push(`${id}：没放进任何一栏`);
  }
  for (const id of used) if (!cat.items[id]) out.push(`${id}：栏目里有，但没有这一件`);
  for (const x of Object.values(cat.items)) for (const v of [x.name, x.about, ...(x.moments || []).map(m => m.name)])
    if (v && typeof v === 'object') for (const l of ['zh-Hans', 'zh-Hant', 'en']) if (!v[l]) out.push(`${JSON.stringify(v)}：缺 ${l}`);
  for (const f of filesOf(cat)) {
    if (!fs.existsSync(path.join(web, f.file))) out.push(`${f.file}：没有这个文件`);
    else if (sha(f.file) !== f.sha256) out.push(`${f.file}：校验值对不上，先运行 stamp`);
  }
  return out;
}

// 重算校验值。bump 时或素材变了，版本加一；应用只收版本更高的
export function stamp(cat, bump = false) {
  const before = JSON.stringify(cat);
  for (const f of filesOf(cat)) f.sha256 = sha(f.file);
  if (bump || JSON.stringify(cat) !== before) Object.assign(cat, { rev: (cat.rev || 0) + 1, date: new Date().toLocaleDateString('sv') });
  fs.writeFileSync(FILE, format(cat));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const cmd = process.argv[2];
  if (!['check', 'stamp'].includes(cmd)) { console.log('用法：node tools/ext-catalog.mjs check | stamp'); process.exit(1); }
  if (cmd === 'stamp') stamp(load(), process.argv[3] === '--bump');
  const bad = check();
  console.log(bad.length ? bad.join('\n') : `没问题：第 ${load().rev} 版，${Object.keys(load().items).length} 件`);
  process.exit(bad.length ? 1 : 0);
}
