// 多语言：三份词表的键和占位一致、代码里写死的键都在词表里、选语言的共用用例、取词（变量、单复数、缺词退回简体）、换语言。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { t, setLang, lang, pickLang, LANGS, table, lazy, tk, missing, fmtTime } from '../src/i18n.js';
import { problems, sharedProblems, readTables, DIRS } from '../../tools/i18n.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

test('三份词表：键完全一样，每句的占位 {名字} 一样，没有空的', () => {
  assert.deepEqual(problems(readTables(DIRS.web), 'web'), []);
  assert.deepEqual(problems(readTables(DIRS.plugin), 'plugin'), []);
  assert.deepEqual(sharedProblems(readTables(DIRS.web), readTables(DIRS.plugin)), [], '命令行和网页同名的键要译得一样');
});

// 代码里写死的键（t('…')、tk('…')、tr("…")、data-i18n="…"）都要在简体词表里，拼错了这里就能发现
function* files(dir, ext) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (p === join(ROOT, 'web/art/local')) continue;
    if (statSync(p).isDirectory()) { if (!['.build', 'Tests', 'test', 'node_modules'].includes(f)) yield* files(p, ext); }
    else if (ext.some(e => f.endsWith(e))) yield p;
  }
}
test('代码里用到的键都在词表里', () => {
  const web = table('zh-Hans'), bad = [];
  const scan = (dir, ext, re) => { for (const f of files(join(ROOT, dir), ext)) for (const m of readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '').matchAll(re)) if (!(m[1] in web)) bad.push(`${f.slice(ROOT.length + 1)}: ${m[1]}`); };
  scan('web/src', ['.js'], /\b(?:t|tk)\(\s*'([\w.-]+)'/g);
  scan('web', ['.html'], /data-i18n(?:-attr)?="(?:[\w-]+:)?([\w.-]+)/g);
  scan('mac/Notch/Sources', ['.swift'], /\btr\("([\w.-]+)"/g);
  scan('mac/Sources', ['.swift'], /\btr\("([\w.-]+)"/g);
  assert.deepEqual(bad, []);
});

test('选语言：网页、原生、命令行同一份用例', () => {
  const { cases } = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/lang-cases.json'), 'utf8'));
  for (const c of cases) assert.equal(pickLang(c.setting, c.system), c.want, JSON.stringify(c));
});

test('取词：变量、英文单复数、缺的句子退回简体、连键都没有就原样返回键', () => {
  try {
    setLang('zh-Hans');
    assert.equal(t('ear.reply', { n: 3 }), '3 封回信');
    setLang('en');
    assert.equal(lang(), 'en');
    assert.equal(t('ear.reply', { n: 1 }), '1 reply');
    assert.equal(t('ear.reply', { n: 3 }), '3 replies');
    assert.equal(t('ear.working', { name: 'Codex' }), 'Codex is working');
    assert.equal(t('no.such.key'), 'no.such.key');
    assert.ok(missing.has('zh-Hans:no.such.key'));
    setLang('zh-Hant');
    assert.equal(t('set.title'), '設定');
    setLang('xx');
    assert.equal(lang(), 'zh-Hans', '不认识的语言退回简体');
  } finally { setLang('zh-Hans'); }
});

test('固定说法表（lazy + tk）读的时候才取词，换了语言不用重建', () => {
  const T = lazy({ a: [tk('state.run'), 1], b: { name: tk('stage.leader'), you: tk('agent.you') } });
  try {
    assert.equal(T.a[0], '在干活');
    assert.equal(T.b.name, '指挥');
    assert.equal(T.b.you, 'Pigeon');
    setLang('en');
    assert.equal(T.a[0], 'Working');
    assert.equal(T.b.name, 'Lead');
    assert.equal(T.b.you, 'Pigeon');
    const [label] = T.a; assert.equal(label, 'Working');
  } finally { setLang('zh-Hans'); }
});

test('时间跟着语言：简体 24 小时制，英文带 AM/PM', () => {
  const at = new Date(2026, 10, 12, 14, 5).getTime();
  try {
    assert.equal(fmtTime(at), '14:05');
    setLang('en'); assert.match(fmtTime(at), /^2:05\sPM$/);
    setLang('zh-Hant'); assert.match(fmtTime(at), /下午\s?2:05/);
  } finally { setLang('zh-Hans'); }
});

test('每种语言里用到的说法都有：LANGS 三种都读到了', () => {
  for (const l of LANGS) assert.ok(Object.keys(table(l)).length > 500, l);
});

test('写进指挥提示的原文不跟界面语言走：换成英文也还是简体', async () => {
  const { promptText } = await import('../src/core/route.js');
  const { freshState } = await import('./helpers.mjs');
  const st = freshState();
  const zh = promptText(st);
  try { setLang('en'); assert.equal(promptText(st), zh); } finally { setLang('zh-Hans'); }
  assert.match(zh, /派活建议/);
});

test('预置规则：还是预置那句话就按界面语言显示，改过的照用户写的', async () => {
  const { whenOf, SEED_WHEN } = await import('../src/core/route.js');
  try {
    setLang('en');
    assert.equal(whenOf({ id: 'seed-quick', when: SEED_WHEN['seed-quick'] }), t('rule.seed-quick'));
    assert.notEqual(whenOf({ id: 'seed-quick', when: SEED_WHEN['seed-quick'] }), SEED_WHEN['seed-quick']);
    assert.equal(whenOf({ id: 'seed-quick', when: '我改过的' }), '我改过的');
    assert.equal(whenOf({ id: 'r9', when: '用户写的' }), '用户写的');
  } finally { setLang('zh-Hans'); }
  // 和 backend/adapt.js 写进设置的几条一字不差
  const { seedRules } = await import('../src/backend/adapt.js');
  const s = {}; seedRules(s);
  for (const r of s.dispatch.rules) assert.equal(SEED_WHEN[r.id], r.when, r.id);
});
