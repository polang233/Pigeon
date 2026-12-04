#!/usr/bin/env node
// 词表的小工具（不依赖别的包）。词表：web/i18n/<语言>.json（网页和原生共用）、plugin/i18n/<语言>.json（命令行）。
//
//   node tools/i18n.mjs check            三份的键是否一样、占位是否一样、命令行和网页共有的键译法是否一样
//   node tools/i18n.mjs table [前缀]     三种语言并排的 Markdown 表，通读译文用（只看某一块就给键的前缀）
//   node tools/i18n.mjs add <文件.tsv>   一次往三份里加（或改）几句：每行 键<Tab>简体<Tab>繁體<Tab>English（Tab 也可以写成“ || ”），
//                                        加 --new-only 时已经有的键不动（只加新的，免得把别人译好的盖回占位）
//                                        英文要分单复数时写成 单数¦复数；\n 是换行，\s 是空格（行尾的空格会被编辑器吃掉时用）。加到 plugin/ 的词表用 --plugin
//
// 写回时按键排序，缩进两格，末尾一个换行，免得每次改动的差异乱成一片。
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LANGS = ['zh-Hans', 'zh-Hant', 'en'];
export const DIRS = { web: join(ROOT, 'web/i18n'), plugin: join(ROOT, 'plugin/i18n') };

export const readTables = dir => Object.fromEntries(LANGS.map(l => {
  const f = join(dir, `${l}.json`);
  return [l, existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}];
}));
const sorted = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
export const writeTables = (dir, T) => { for (const l of LANGS) writeFileSync(join(dir, `${l}.json`), JSON.stringify(sorted(T[l]), null, 2) + '\n'); };

// 一句话里的占位 {名字}（单复数两种写法合在一起算）
export const varsOf = v => {
  const s = typeof v === 'string' ? v : Object.values(v || {}).join('\n');
  return [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort();
};

// 查一套词表，返回问题列表（空数组就是没问题）
export function problems(T, name) {
  const out = [];
  const base = T[LANGS[0]];
  for (const l of LANGS.slice(1)) {
    for (const k of Object.keys(base)) if (!(k in T[l])) out.push(`${name} ${l} 缺 ${k}`);
    for (const k of Object.keys(T[l])) if (!(k in base)) out.push(`${name} ${l} 多出 ${k}（简体里没有）`);
  }
  for (const k of Object.keys(base)) {
    const want = varsOf(base[k]).join(',');
    for (const l of LANGS) {
      const v = T[l][k];
      if (v == null) continue;
      if (typeof v !== 'string' && !(v && typeof v === 'object' && typeof v.other === 'string')) { out.push(`${name} ${l} ${k} 不是字符串，也不是带 other 的单复数`); continue; }
      if (typeof v === 'string' ? !v.trim() : !v.other.trim()) out.push(`${name} ${l} ${k} 是空的`);
      const got = varsOf(v).join(',');
      if (got !== want) out.push(`${name} ${l} ${k} 的占位是 {${got}}，简体是 {${want}}`);
    }
  }
  return out;
}

// 命令行的词表里和网页同名的键，三种语言都要一字不差
export function sharedProblems(web, plugin) {
  const out = [];
  for (const l of LANGS) for (const k of Object.keys(plugin[l])) {
    if (k in web[l] && JSON.stringify(web[l][k]) !== JSON.stringify(plugin[l][k])) out.push(`${l} ${k}：命令行写的是“${JSON.stringify(plugin[l][k])}”，网页是“${JSON.stringify(web[l][k])}”`);
  }
  return out;
}

const cell = v => (v == null ? '—' : typeof v === 'string' ? v : Object.entries(v).map(([k, x]) => `${k}: ${x}`).join(' / ')).replace(/\|/g, '\\|').replace(/\n/g, '<br>');

function main([cmd, ...args]) {
  if (cmd === 'check') {
    const web = readTables(DIRS.web), plugin = readTables(DIRS.plugin);
    const all = [...problems(web, 'web'), ...problems(plugin, 'plugin'), ...sharedProblems(web, plugin)];
    all.forEach(p => console.log(p));
    console.log(all.length ? `${all.length} 处要改` : `没问题：网页 ${Object.keys(web['zh-Hans']).length} 句，命令行 ${Object.keys(plugin['zh-Hans']).length} 句`);
    process.exitCode = all.length ? 1 : 0;
    return;
  }
  if (cmd === 'table') {
    const pre = args.find(a => !a.startsWith('--')) || '';
    for (const [name, dir] of Object.entries(DIRS)) {
      const T = readTables(dir), keys = Object.keys(T['zh-Hans']).filter(k => k.startsWith(pre)).sort();
      if (!keys.length) continue;
      console.log(`\n## ${name === 'web' ? '网页和原生（web/i18n）' : '命令行（plugin/i18n）'}\n\n| 键 | 简体 | 繁體 | English |\n|---|---|---|---|`);
      for (const k of keys) console.log(`| \`${k}\` | ${LANGS.map(l => cell(T[l][k])).join(' | ')} |`);
    }
    return;
  }
  if (cmd === 'add') {
    const file = args.find(a => !a.startsWith('--'));
    const dir = args.includes('--plugin') ? DIRS.plugin : DIRS.web;
    // 几个人（或几个进程）同时加时排队：拿到锁才读、改、写
    const lock = join(dir, '.lock'), until = Date.now() + 20000;
    for (;;) { try { mkdirSync(lock); break; } catch { if (Date.now() > until) throw new Error(`等不到 ${lock}，没人在加的话把它删掉`); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } }
    try {
    const T = readTables(dir);
    const un = s => s.replace(/\\n/g, '\n').replace(/\\s/g, ' ');
    let n = 0;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [k, ...vals] = line.split(/\t| \|\| /);
      if (args.includes('--new-only') && k.trim() in T[LANGS[0]]) continue;
      if (vals.length !== 3) throw new Error(`这行不是 4 列：${line}`);
      LANGS.forEach((l, i) => {
        const v = un(vals[i]);
        T[l][k.trim()] = v.includes('¦') ? Object.fromEntries(v.split('¦').length === 2 ? [['one', v.split('¦')[0]], ['other', v.split('¦')[1]]] : [['other', v]]) : v;
      });
      n++;
    }
    writeTables(dir, T);
    console.log(`加了或改了 ${n} 句`);
    } finally { rmdirSync(lock); }
    return;
  }
  console.log('用法：node tools/i18n.mjs check | table [前缀] | add <文件.tsv> [--plugin]');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
