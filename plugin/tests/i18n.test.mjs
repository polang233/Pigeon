// 命令行跟着界面语言走：默认读应用的设置文件里的 language，没写或是 system 时看系统语言；给脚本用的 --json 不变（总是简体）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PIGEON, HERE } from './helpers.mjs';
import { pickLang } from '../scripts/lib/i18n.mjs';

function home(language) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-lang-'));
  if (language !== undefined) {
    fs.mkdirSync(path.join(h, 'Library/Application Support/Pigeon'), { recursive: true });
    fs.writeFileSync(path.join(h, 'Library/Application Support/Pigeon/settings.json'), JSON.stringify({ language }));
  }
  return h;
}
const run = (h, sys, ...args) => spawnSync(process.execPath, [PIGEON, ...args], {
  encoding: 'utf8',
  env: { ...process.env, HOME: h, PIGEON_PORT: '1', PIGEON_HOME: '', PIGEON_SETTINGS_FILE: '', CODEX_HOME: '', PIGEON_SYSTEM_LANGS: sys, PATH: '/usr/bin:/bin' },
});

test('选语言的共用用例（和网页、原生同一份）', () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(HERE, '../../tests/fixtures/lang-cases.json'), 'utf8'));
  for (const c of cases) assert.equal(pickLang(c.setting, c.system), c.want, JSON.stringify(c));
});

test('pigeon data：照设置里的语言说话；设置是 system 或没写时看系统语言', () => {
  const cases = [
    [home('en'), 'zh-Hans', /^What Pigeon left on this Mac/],
    [home('zh-Hant'), 'en', /^Pigeon 在這台 Mac 上留下的東西/],
    [home('system'), 'ja-JP,zh-Hant-TW', /^Pigeon 在這台 Mac 上留下的東西/],
    [home(undefined), 'en-GB', /^What Pigeon left on this Mac/],
    [home('zh-Hans'), 'en', /^Pigeon 在这台 Mac 上留下的东西/],
  ];
  for (const [h, sys, want] of cases) {
    try {
      const r = run(h, sys, 'data');
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, want, `${h} ${sys}`);
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
  }
});

test('pigeon data --json 不跟着语言走：清单里的字总是简体', () => {
  const h = home('en');
  try {
    const r = run(h, 'en', 'data', '--json');
    assert.equal(r.status, 0, r.stderr);
    const inv = JSON.parse(r.stdout);
    assert.equal(inv.items.find(i => i.id === 'settings').title, '应用设置');
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('帮助和用法也跟着语言走', () => {
  const h = home('en');
  try {
    assert.match(run(h, 'zh-Hans', 'help').stdout, /^Pigeon: agents send each other messages/);
    assert.match(run(h, 'zh-Hans', 'open').stderr, /^Usage: pigeon open/);
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});
