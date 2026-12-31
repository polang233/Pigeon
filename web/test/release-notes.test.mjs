import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { releaseNotes } from '../src/core/release-notes.js';

test('v1.2.0 的真实发布说明只取三项功能和一项修复', () => {
  const body = readFileSync(new URL('./fixtures/v1.2.0.md', import.meta.url), 'utf8');
  const items = releaseNotes(body, 'en');
  assert.equal(items.length, 4);
  assert.match(items[0], /^给 Claude Code 桌面版换背景：15 个主题/);
  assert.match(items[1], /^看图挑扩展/);
  assert.match(items[2], /^推荐你喜欢的/);
  assert.equal(items[3], '带“撤回”的提示条没有底色，和下面的字叠在一起。');
});

test('预设块按当前语言、繁转简、英文、任意可用块回退，忽略空块', () => {
  const block = (lang, value) => '<!-- whatsnew:' + lang + ' -->\n- ' + value + '\n<!-- /whatsnew -->\n';
  const mixed = '```markdown\n' + block('en', 'Example') + '```\n- 普通列表\n' + block('fr', 'Bonjour') + block('en', 'Hello') + block('zh-Hans', '你好');
  assert.deepEqual(releaseNotes(mixed, 'zh-Hant'), ['你好']);
  assert.deepEqual(releaseNotes(mixed + block('zh-Hant', '您好'), 'zh-Hant'), ['您好']);
  assert.deepEqual(releaseNotes(mixed, 'en'), ['Hello']);
  assert.deepEqual(releaseNotes(mixed, 'de'), ['Hello']);
  assert.deepEqual(releaseNotes(block('fr', 'Test') + block('en', ''), 'en'), ['Test']);
});

test('普通列表跳过辅助章节、代码、图片、引用和表格，提取纯文字', () => {
  const text = [
    '## Release notes', '- 开头', '## Before you start', '- 注意', '### Notes', '- 不取', '## Things to know', '- 不取', '## Features',
    '![image](url)', '- ![image](url)', '| A | B |', '|---|---|', '> - skip', '~~~', '- skip', '~~~',
    '- **One** [link](https://example.org/)',
    '1. _Two_ ~~old~~', '**Installation and upgrade**', '- 不取', '## 校驗', '* 不取',
    '**修正**', '* 三', '**Checksums**', '- 不取', '## 安裝與升級', '### Windows', '- 不取',
  ].join('\r\n');
  assert.deepEqual(releaseNotes(text, 'zh-Hans'), ['开头', 'One link', 'Two old', '三']);
  for (const body of [null, {}, '', 'Plain paragraph', '# Heading\n> - quote']) assert.deepEqual(releaseNotes(body, 'en'), []);
});

test('最多五条，每条最多一百字，截断不拆开 emoji 码点', () => {
  const lines = releaseNotes(('- ' + '🐦'.repeat(120) + '\n').repeat(7), 'en');
  assert.equal(lines.length, 5);
  assert.equal(lines[0], '🐦'.repeat(99) + '…');
});
