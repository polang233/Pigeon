import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('只导入 common 不加载 connect，需要本机位置证据时才同步加载', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-common-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const common = new URL('../../plugin/scripts/lib/common.mjs', import.meta.url);
  const code = `
    import { registerHooks } from 'node:module';
    import assert from 'node:assert/strict';
    const url = ${JSON.stringify(common.href)};
    const connect = new URL('connect.mjs', url).href;
    let loads = 0;
    registerHooks({ load(id, context, next) {
      if (id === connect) loads++;
      return next(id, context);
    } });
    const { claudeSenderAvailable, getSelfMoveBypass } = await import(url);
    assert.equal(loads, 0);
    assert.equal(getSelfMoveBypass(), null);
    const added = { by: 'migrated', places: ['plugin'] };
    assert.equal(claudeSenderAvailable(added, 'plugin', { installed: true }), true);
    assert.equal(claudeSenderAvailable(added, 'desktop'), false);
    assert.equal(loads, 0);
    assert.equal(claudeSenderAvailable(added, 'plugin'), false);
    assert.equal(loads, 1);
    assert.equal(claudeSenderAvailable(added, 'plugin'), false);
    assert.equal(loads, 1);
    console.log('ok');
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: root, timeout: 10000, encoding: 'utf8',
    env: { HOME: root, USERPROFILE: root, APPDATA: root, TMPDIR: root, TEMP: root, TMP: root,
      PIGEON_HOME: path.join(root, 'data'), PIGEON_SETTINGS_FILE: path.join(root, 'settings.json'),
      PIGEON_BIN_DIRS: root, PIGEON_APPS_DIRS: root, PIGEON_PORT: '59321', PIGEON_SYSTEM_LANGS: 'zh-Hans' },
  });
  assert.equal(stdout.trim(), 'ok');
});
