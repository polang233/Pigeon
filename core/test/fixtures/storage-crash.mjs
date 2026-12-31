// 父测试只给本进程一份临时 HOME。拦截标记的实际落盘点，业务函数不加测试开关。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [lib, action, scenario, targetPhase, side] = process.argv.slice(2);
const home = process.env.HOME;
assert.equal(process.cwd(), fs.realpathSync(home));
assert.match(path.basename(path.dirname(home)), /^pigeon-move-crash-/);
assert.equal(process.env.PIGEON_SETTINGS_FILE, path.join(home, 'settings.json'));
const load = name => import(pathToFileURL(path.join(lib, name + '.mjs')));
const common = await load('common');
const storage = await load('storage');
if (action === 'retry') {
  const result = await storage.autoMigrateDefaultDir({ quiet: true });
  assert.equal(result.status, 'migrated', JSON.stringify(result));
  process.exit(0);
}
if (action === 'recover') {
  const result = common.recoverInterruptedMoveSync({ quiet: true });
  assert.ok(result.recovered || (targetPhase === 'preparing' && side === 'before'), JSON.stringify(result));
  assert.equal(common.readMovingMarker(), null);
  console.log(result.action || 'none');
  process.exit(0);
}

assert.equal(action, 'move');
const marker = path.join(home, scenario.startsWith('default') ? '.pigeon' : '.config/pigeon', common.MOVING_MARKER_FILE);
const target = path.join(home, 'target');
function cut(phase, when) {
  if (phase === targetPhase && when === side) process.kill(process.pid, 'SIGKILL');
}

const { openSync, closeSync, renameSync } = fs;
let initial;
fs.openSync = (file, flags, ...rest) => {
  const first = file === marker && flags === 'wx';
  if (first) cut('preparing', 'before');
  const fd = openSync(file, flags, ...rest);
  if (first) initial = fd;
  return fd;
};
fs.closeSync = fd => {
  closeSync(fd);
  if (fd === initial) {
    initial = undefined;
    cut('preparing', 'after');
  }
};

const phaseOf = file => JSON.parse(fs.readFileSync(file, 'utf8')).phase;
fs.renameSync = (src, dst) => {
  if (scenario === 'default-entry-error' && dst === path.join(common.defaultDataDir(), 'codex-hook.sh'))
    throw new Error('模拟第二个入口写入失败');
  if (scenario.endsWith('move-error') && src === path.join(path.dirname(marker), 'lofts.json'))
    throw new Error('模拟第二个文件搬移失败');
  if (dst !== marker) return renameSync(src, dst);
  const next = phaseOf(src);
  if (next === phaseOf(dst)) return renameSync(src, dst);
  cut(next, 'before');
  renameSync(src, dst);
  cut(next, 'after');
};

const saveSettings = async (...args) => {
  if (scenario === 'rejected') return { ok: false, explicitRejection: true, error: '模拟明确拒绝' };
  if (scenario !== 'unsaved') {
    const saved = await common.patchSettings(...args);
    assert.ok(saved.ok, JSON.stringify(saved));
    if (scenario !== 'saved-no-ack') return saved;
  }
  return { ok: false, uncertain: true, error: '模拟设置回执丢失' };
};
const result = scenario.startsWith('default')
  ? await storage.autoMigrateDefaultDir({ quiet: true })
  : await storage.moveStorageData(target, { saveSettings });
assert.fail('没有到达指定的中断点 ' + JSON.stringify(result));
