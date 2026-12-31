// 命令行给人看的话跟着界面语言走（doctor、data、帮助、报错）。给脚本用的 --json 输出不翻，总是简体。
// 词表在 plugin/i18n/<语言>.json，键和写法照网页的 web/src/i18n.js；和网页同名的键译法必须一字不差（tools/i18n.mjs check 查）。
// 给模型看的文字（中继指令、消息落款、派活建议、settings 的输出）不走这里。
//
// 用哪种语言：应用设置文件里的 language（system 或者三种之一）；是 system、没写或读不到时看系统的语言列表
// （macOS 的 AppleLanguages，再不行看 LANG 这类环境变量）；规矩和网页、原生一样，三处跑 tests/fixtures/lang-cases.json。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const LANGS = ['zh-Hans', 'zh-Hant', 'en'];
export const SOURCE = 'zh-Hans';
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../i18n');
const LOCALE = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', en: 'en-US' };

export type Language = keyof typeof LOCALE;
export type TranslationVars = Record<string, unknown>;
type Messages = Record<string, string | Record<string, string>>;
const tables: Partial<Record<Language, Messages>> = {};
const table: (l: Language) => Messages = l => (tables[l] ??= (() => { try { return JSON.parse(fs.readFileSync(path.join(DIR, `${l}.json`), 'utf8')); } catch { return {}; } })());

export function pickLang(setting: unknown, system: unknown = []): Language {
  if (LANGS.includes(setting as string)) return setting as Language;
  for (const raw of Array.isArray(system) ? system : [system]) {
    const tag = String(raw || '').replace(/_/g, '-').toLowerCase();
    if (tag === 'zh' || tag.startsWith('zh-')) return /^zh-(hant|tw|hk|mo)\b/.test(tag) ? 'zh-Hant' : 'zh-Hans';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return 'en';
}

// 设置文件里写的 language（和 common.mjs 的 settingsFiles 一样找：PIGEON_SETTINGS_FILE，或者 HOME 下应用的设置）
function settingLang(): unknown {
  const home = process.env.HOME || os.homedir();
  const f = process.env.PIGEON_SETTINGS_FILE || (process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'Pigeon/settings.json')
    : path.join(home, 'Library/Application Support/Pigeon/settings.json'));
  try { return (JSON.parse(fs.readFileSync(f, 'utf8')) as { language?: unknown } | null)?.language; } catch { return undefined; }
}

// 系统的语言列表：macOS 的 AppleLanguages（“( "zh-Hans-CN", en )” 这样的写法），读不到就看环境变量
export function systemLangs() {
  if (process.env.PIGEON_SYSTEM_LANGS) return process.env.PIGEON_SYSTEM_LANGS.split(',');
  try {
    if (process.platform === 'darwin') {
      const out = execFileSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
      const list = [...out.matchAll(/"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?\s*[,)]/g)].map(m => m[1]);
      if (list.length) return list;
    }
  } catch { /* 读不到就看环境变量 */ }
  return [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG].filter(Boolean).map(s => s!.split('.')[0]);
}

let cur: Language | null = null;
export const lang = () => (cur ??= pickLang(settingLang(), systemLangs()));
export const locale = () => LOCALE[lang()];
export const setLang: (l: string) => void = l => { cur = LANGS.includes(l) ? l as Language : SOURCE; };

// 一句话：和网页的 t() 一样，{名字} 是变量，单复数按 n 选
export function t(key: string, vars?: TranslationVars): string {
  const l = lang();
  let v = table(l)[key] ?? table(SOURCE)[key];
  if (v == null) return key;
  if (typeof v === 'object') v = v[vars && 'n' in vars ? new Intl.PluralRules(LOCALE[l]).select(Number(vars.n)) : 'other'] ?? v.other ?? '';
  return vars ? v.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : v;
}

// agent 描述（catalog.mjs）里给人看的那几句：词表里有 agents.<id>.… 就按语言取，没有就用 catalog 里的原文。
// catalog.mjs 的原文不动（MCP 服务也读它，那是给模型看的）
export function catText(key: string, raw: string): string {
  const l = lang();
  return (table(l)[key] ?? table(SOURCE)[key] ?? raw) as string;
}
