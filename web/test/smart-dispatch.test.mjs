import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { rankDispatch, smartReason } from '../src/core/smart-rank.js';
import { createMock } from '../src/data/mock.js';
import { createStore } from '../src/store.js';
import { t } from '../src/i18n.js';

const cases = JSON.parse(readFileSync(new URL('../../tests/fixtures/smart-dispatch-cases.json', import.meta.url)));
const now = 1790000000000;
for (const row of cases) test(row.name, () => {
  const history = (row.records || []).map(record => ({ ...record, types: row.types, at: now - record.days * 86400000 }));
  const result = rankDispatch(row.text, row.candidates, history, now);
  assert.deepEqual(result.types, row.types);
  assert.deepEqual(result.choices.map(choice => choice.agent), row.order);
  if (row.stats) assert.deepEqual(result.choices[0].stats, row.stats);
  else if (row.order.length) {
    assert.equal(result.choices[0].limited, true);
    assert.ok(smartReason(t, row.types, result.choices[0]).includes(t('smart.limited', { count: 0 })));
  }
});

test('演示只给建议，规则优先；关闭后即时生效', () => {
  const store = createStore(createMock(now), {}, { clock: () => now });
  const st = store.state;
  const text = '润色一封欢迎邮件';
  const before = st.T.length;
  assert.ok(store.smartSuggest(text)?.choices.length);
  assert.equal(st.T.length, before);
  st.RULES.push({ id: 'custom', kw: '邮件', to: 'codex@missing', on: true });
  assert.equal(store.smartSuggest(text), null);
  st.RULES.pop();
  store.setServer(['dispatch', 'smart'], false);
  assert.equal(store.smartSuggest(text), null);
});
