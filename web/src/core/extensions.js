// 扩展页的纯逻辑：把目录（ext/catalog.json，应用里可能是联网取来的新版）收拾成能放心显示的样子，再挑出现在看的那一栏、那一件。
// 不碰 DOM（测试见 test/extensions.test.mjs）。目录的格式和怎么加见 docs/EXTENSIONS.md。

// 目录来自网上，字段会拼进样式和地址里：格式不对的那一件整个跳过，不认识的字段不理
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/, URL_OK = /^https:\/\/[^\s"'()<>\\]{1,500}$/, COLOR = /^#[0-9a-f]{6}$/i, FILE = /^art\/themes\/[a-z0-9-]+\.(svg|jpg)$/;
const fits = (re, v) => typeof v === 'string' && re.test(v);
const url = v => fits(URL_OK, v), isID = v => fits(ID, v);
const words = v => (typeof v === 'string' ? !!v && v.length <= 300 : !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).length > 0 && Object.values(v).every(x => typeof x === 'string' && x.length <= 300));
const list = v => (Array.isArray(v) ? v : []);
const file = v => fits(FILE, v?.file) && fits(/^[0-9a-f]{64}$/, v.sha256);
const moment = m => isID(m?.id) && words(m.name) && Number.isInteger(m.start) && m.start >= 0 && m.start < 24 && typeof m.dark === 'boolean' && fits(COLOR, m.tint) && typeof m.opacity === 'number' && m.opacity >= 0 && m.opacity <= 1 && file(m) && m.file.endsWith('.svg');
// 真有这一天才算，2026-13-01 这种显示时会出错
const day = v => (fits(/^\d{4}-\d\d-\d\d$/, v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : '');

function readItem(id, x) {
  if (!isID(id) || !x || !words(x.name) || !url(x.url)) return null;
  const base = { id, name: x.name, url: x.url, by: words(x.by) ? x.by : '', acts: list(x.acts).filter(a => typeof a === 'string') };
  if (x.type === 'scene') return file(x.thumb) && list(x.moments).length && x.moments.length <= 24 && x.moments.every(moment) ? { ...base, type: 'scene', thumb: x.thumb, moments: x.moments } : null;
  if (!url(x.img)) return null;
  if (x.type === 'pet') return { ...base, type: 'pet', img: x.img };
  // 以后的新类型，老版本按普通卡片显示
  return { ...base, type: 'item', about: words(x.about) ? x.about : '', img: x.img, fit: x.fit === 'contain' ? 'contain' : 'cover', stars: Number.isFinite(x.stars) ? x.stars : 0 };
}

export function readCatalog(raw) {
  if (raw?.version !== 1 || !Number.isInteger(raw.rev) || !raw.items || typeof raw.items !== 'object') return null;
  const items = {};
  for (const [id, x] of Object.entries(raw.items)) { const y = readItem(id, x); if (y) items[id] = y; }
  const agents = list(raw.agents).filter(a => isID(a?.id) && words(a.name)).map(a => ({
    id: a.id, name: a.name,
    shelves: list(a.shelves).filter(s => isID(s?.kind)).map(s => ({ kind: s.kind, name: words(s.name) ? s.name : '', items: list(s.items).filter(id => typeof id === 'string' && Object.hasOwn(items, id)) })).filter(s => s.items.length),
    sites: list(a.sites).filter(s => Array.isArray(s) && words(s[0]) && url(s[1])),
  })).filter(a => a.shelves.length);
  return agents.length ? { rev: raw.rev, date: day(raw.date), agents, items } : null;
}

// 目录里的名字和介绍：一种写法通用，或按语言分开写
export const say = (v, lang) => (typeof v === 'string' ? v : v?.[lang] || v?.en || Object.values(v || {})[0] || '');

/* ---------- 怎么用 ---------- */
// 多数只是图和地址，点了去它的主页。应用自己会做的写在目录的 acts 里，还要应用在 capabilities 里声明了对应的能力才算会。
// 给应用加新动作时在这里登记一行，见 docs/EXTENSIONS.md。
export const NATIVE = { 'claude-theme': 'claudeThemes' };
export const actOf = (x, caps = {}) => x.acts.find(a => Object.hasOwn(NATIVE, a) && caps[NATIVE[a]] === true) || 'open';

/* ---------- 现在看哪一件 ---------- */
export const agentOf = (cat, id) => cat.agents.find(a => a.id === id) || cat.agents[0];
export const shelfOf = (agent, kind) => agent.shelves.find(s => s.kind === kind) || agent.shelves[0];
export const itemsOf = (cat, shelf) => shelf.items.map(id => cat.items[id]);
// 选中的那件不在这一栏里时，看第一件
export const pickedOf = (items, id) => items.find(x => x.id === id) || items[0];

export function starText(n) {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 100000 ? 1 : 0).replace(/\.0$/, '')}k`;
}

// 几点该放哪个时段。比第一个时段还早的，算前一天最后一个
export function momentAt(theme, hour) {
  const all = theme.moments;
  return all.findLast(m => m.start <= hour) || all.at(-1);
}
// 手动选的时段这个主题没有时，退回跟着时钟
export const momentOf = (theme, pick, hour) => theme.moments.find(m => m.id === pick) || momentAt(theme, hour);
