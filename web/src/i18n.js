// 多语言：取词函数 t()、现在用哪种语言、日期和数字的写法。不碰 DOM，没有依赖。
//
// 词表在 web/i18n/<语言>.json，一种语言一份，键是“哪一块.哪一句”这样的扁平字符串，值是这句话。
// 原生的刘海、菜单、通知读的也是这三份（mac/Notch 的 L10n.swift），所以同一个词两边只有一种译法。
// 简体中文是源语言：别的语言缺了哪句，退回简体，开发时在控制台说一声（测试里查三份的键和占位一致）。
//
// 句子里的变量写成 {名字}：t('task.count', { n: 3 })。要分单复数的句子，值写成 { "one": "…", "other": "…" }，
// 按变量 n 选（中文只有 other）。数字变量照当前语言的写法插进去。
// 怎么加一句话、加一种语言、术语表：docs/i18n.md。

export const LANGS = ['zh-Hans', 'zh-Hant', 'en'];
export const SOURCE = 'zh-Hans';
// 设置里的值：跟随系统，或者三种之一
export const LANG_SETTING = ['system', ...LANGS];
// 三种语言用自己的话写的名字（语言选单里总是这样写，方便看不懂当前语言的人找回去）
export const LANG_NAME = { 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文', en: 'English' };
// 交给 Intl 的地区：繁体按台湾的写法
const LOCALE = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', en: 'en-US' };

const tables = {};
let cur = SOURCE;

// 读三份词表：浏览器里经 HTTP，测试（Node）里读文件。哪份读不到就当空的，缺的句子退回简体
async function readTable(lang) {
  const url = new URL(`../i18n/${lang}.json`, import.meta.url);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return JSON.parse(await readFile(url, 'utf8'));
  }
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
await Promise.all(LANGS.map(l => readTable(l).then(x => { tables[l] = x && typeof x === 'object' ? x : {}; }, e => { tables[l] = {}; console.warn(`词表 ${l} 没读到`, e); })));

/* ---------- 现在用哪种 ---------- */
export const lang = () => cur;
export const locale = () => LOCALE[cur];
export function setLang(l) {
  const next = LANGS.includes(l) ? l : SOURCE;
  if (next === cur) return false;
  cur = next; nf = null; pr = null;
  return true;
}

// 设置里的值 + 系统的语言列表（最想要的在前）→ 用哪种。和原生（L10n.swift）、命令行（plugin/scripts/lib/i18n.mjs）同一套规矩，
// 三处跑同一份用例 tests/fixtures/lang-cases.json：
// 设置是三种之一就用它；否则按系统列表从前往后找第一个认得的：zh-Hant、zh-TW、zh-HK、zh-MO 是繁体，别的 zh 是简体，en 开头是英文；
// 一个都不认得用英文（系统是日文、德文这些的人，读英文的比读中文的多）。
export function pickLang(setting, system = []) {
  if (LANGS.includes(setting)) return setting;
  for (const raw of Array.isArray(system) ? system : [system]) {
    const tag = String(raw || '').replace(/_/g, '-').toLowerCase();
    if (tag === 'zh' || tag.startsWith('zh-')) return /^zh-(hant|tw|hk|mo)\b/.test(tag) ? 'zh-Hant' : 'zh-Hans';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return 'en';
}

/* ---------- 取词 ---------- */
// 缺了的键：只说一次。测试读 missing 看有没有漏
export const missing = new Set();
function miss(key, l) {
  const id = `${l}:${key}`;
  if (missing.has(id)) return;
  missing.add(id);
  if (typeof process === 'undefined') console.warn(`[i18n] ${l} 缺 “${key}”`);
}

let nf = null, pr = null;
const num = n => (nf ||= new Intl.NumberFormat(LOCALE[cur])).format(n);
const plural = n => (pr ||= new Intl.PluralRules(LOCALE[cur])).select(Number(n));

// 一句话：key 是词表里的键，vars 是句子里的变量
export function t(key, vars) {
  let v = tables[cur]?.[key];
  if (v == null) {
    if (cur !== SOURCE) miss(key, cur);
    v = tables[SOURCE]?.[key];
    if (v == null) { miss(key, SOURCE); return key; }
  }
  if (typeof v === 'object') v = v[vars && 'n' in vars ? plural(vars.n) : 'other'] ?? v.other ?? '';
  if (!vars) return v;
  return v.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? (typeof vars[k] === 'number' ? num(vars[k]) : String(vars[k])) : m));
}
// 有没有这个键（选择要不要换成预置文字时用）
export const has = key => tables[SOURCE]?.[key] != null;
// 测试和工具用：某种语言的整份词表
export const table = l => tables[l] || {};

/* ---------- 固定说法表：取值时才查词表 ---------- */
// labels.js 这类模块在加载时就建好表（[值, 名字] 这样的数组、{ 键: 名字 } 这样的对象），
// 名字写成 tk('键')，再用 lazy() 包一下：读到的时候才按当前语言取词，换了语言不用重建。
const MARK = Symbol('i18n-key');
export const tk = key => ({ [MARK]: key });
export function lazy(x) {
  if (!x || typeof x !== 'object') return x;
  for (const k of Object.keys(x)) {
    const v = x[k];
    if (v && typeof v === 'object' && MARK in v) { const key = v[MARK]; Object.defineProperty(x, k, { get: () => t(key), enumerable: true, configurable: true }); }
    else lazy(v);
  }
  return x;
}

/* ---------- 日期、时间、数字 ---------- */
// 几点几分：简体 10:42，繁体 上午10:42，英文 10:42 AM（各按当地的习惯）
export const fmtTime = ms => new Intl.DateTimeFormat(LOCALE[cur], { hour: 'numeric', minute: '2-digit', hourCycle: cur === 'zh-Hans' ? 'h23' : undefined }).format(new Date(ms));
// 几月几号：11/13、11/13、Nov 13
export const fmtDay = ms => new Intl.DateTimeFormat(LOCALE[cur], cur === 'en' ? { month: 'short', day: 'numeric' } : { month: 'numeric', day: 'numeric' }).format(new Date(ms));
// 星期几（短）：周四、週四、Thu
export const fmtWeekday = ms => new Intl.DateTimeFormat(LOCALE[cur], { weekday: 'short' }).format(new Date(ms));
// 年月日：2026/11/13、2026/11/13、Nov 13, 2026
export const fmtDate = ms => new Intl.DateTimeFormat(LOCALE[cur], { year: 'numeric', month: cur === 'en' ? 'short' : 'numeric', day: 'numeric' }).format(new Date(ms));
export const fmtNum = n => num(n);
// 列表：A、B 和 C / A、B 和 C / A, B, and C
export const fmtList = items => new Intl.ListFormat(LOCALE[cur], { type: 'conjunction' }).format(items.map(String));
