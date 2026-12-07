// 数据目录换目录/恢复/边界情况的回归测试（全部在临时 HOME 中执行，不碰真实目录和端口 47321）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { PIGEON } from './helpers.mjs';

function makeTempHome(prefix = 'pigeon-stor-') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const setFile = path.join(home, 'Library/Application Support/Pigeon/settings.json');
  fs.mkdirSync(path.dirname(setFile), { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    PIGEON_PORT: '1',
    PIGEON_HOME: '',
    PIGEON_SETTINGS_FILE: setFile,
  };
  return {
    home,
    defaultDir: path.join(home, '.config', 'pigeon'),
    setFile,
    env,
    cleanup: () => {
      // 还原测试中可能改过权限的目录以便清理
      try {
        const walk = d => {
          let st;
          try { st = fs.lstatSync(d); } catch { return; }
          if (st.isDirectory() && !st.isSymbolicLink()) {
            try { fs.chmodSync(d, 0o700); } catch {}
            for (const n of fs.readdirSync(d)) walk(path.join(d, n));
          }
        };
        walk(home);
      } catch {}
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function runInline(code, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('error', reject);
    p.on('close', code => resolve({ code, stdout, stderr }));
  });
}

const commonUrl = new URL('../scripts/lib/common.mjs', import.meta.url).href;
const storageUrl = new URL('../scripts/lib/storage.mjs', import.meta.url).href;
const journalUrl = new URL('../scripts/lib/journal.mjs', import.meta.url).href;
const postUrl = new URL('../scripts/lib/post.mjs', import.meta.url).href;
const trailUrl = new URL('../scripts/lib/trail.mjs', import.meta.url).href;
const runUrl = new URL('../scripts/lib/run.mjs', import.meta.url).href;

// 必须修 #1：默认→A→B 后改回默认（use-default 与 patchSettings 空串）立即生效且清掉 ~/.pigeon/.pigeon-moved
test('#1 改回默认目录：默认→A→B 后 use-default 与 patchSettings 空串都生效且不再跳回 B', async () => {
  const h = makeTempHome('pigeon-fix1-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(h.defaultDir, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000001', state: 'home' }] }));

    // 默认 -> A -> B
    let r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', dirA, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', dirB, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.existsSync(path.join(h.defaultDir, '.pigeon-moved')), true, '搬出默认目录后留有跳转标记');

    // use-default 改回默认目录
    r = spawnSync(process.execPath, [PIGEON, 'data', 'use-default', '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.existsSync(path.join(h.defaultDir, '.pigeon-moved')), false, 'use-default 应清掉默认目录里的跳转标记');

    // data storage 解析结果必须是默认目录，绝不能再跳回 B
    const snap = JSON.parse(spawnSync(process.execPath, [PIGEON, 'data', 'storage', '--json'], { encoding: 'utf8', env: h.env }).stdout);
    assert.equal(snap.dataDir, path.resolve(h.defaultDir), '改回默认后实际数据目录应为默认目录 ~/.config/pigeon');

    // 即使设置直接改成空串（经 patchSettings），哪怕默认目录里留着跳转标记也应清掉且不跳走
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirB } }));
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moved'), JSON.stringify({ version: 1, to: dirA, at: Date.now() }));
    const res = await runInline(`
      import { patchSettings, dataDirState, ensureDataDir } from ${JSON.stringify(commonUrl)};
      const p = await patchSettings(s => { s.storage = { ...(s.storage || {}), dataDir: '' }; });
      const st = dataDirState();
      const ensured = ensureDataDir(st.dir);
      console.log(JSON.stringify({ p, st, ensured }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.p.ok, true);
    assert.equal(out.st.dir, path.resolve(h.defaultDir), 'patchSettings 设为空串后 dataDirState 应是默认目录');
    assert.equal(out.ensured, path.resolve(h.defaultDir), 'ensureDataDir 也不应被默认目录旧标记带走');
    assert.equal(fs.existsSync(path.join(h.defaultDir, '.pigeon-moved')), false, 'patchSettings 改回默认应清掉默认目录跳转标记');

    // 即使手工改 settings.json 为空串而没删 .pigeon-moved，设置明确指向默认目录也不该被带走
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moved'), JSON.stringify({ version: 1, to: dirA, at: Date.now() }));
    const res2 = await runInline(`
      import { dataDirState, ensureDataDir } from ${JSON.stringify(commonUrl)};
      const st = dataDirState();
      console.log(JSON.stringify({ dir: st.dir, ensured: ensureDataDir(st.dir) }));
    `, h.env);
    assert.equal(res2.code, 0, res2.stderr);
    const out2 = JSON.parse(res2.stdout.trim());
    assert.equal(out2.dir, path.resolve(h.defaultDir));
    assert.equal(out2.ensured, path.resolve(h.defaultDir));
  } finally { h.cleanup(); }
});

// 必须修 #2：搬家死在“rename 完成、标记还没更新”之间，current 项应按已搬处理一并搬回
test('#2 恢复时 current 在目标、源不在：按已搬处理一并搬回，不留孤儿文件', async () => {
  const h = makeTempHome('pigeon-fix2-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    // 模拟：renameSync 已把 journal.json 搬到 dirB，但进程在更新 moved 清单前就死了
    const payload = JSON.stringify({ version: 1, notes: [{ band: 'b-0000000002', state: 'home' }] });
    fs.writeFileSync(path.join(dirB, 'journal.json'), payload);
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok-cur',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 0, moved: [], current: 'journal.json', createdTarget: true,
    }));

    const res = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const rec = JSON.parse(res.stdout.trim());
    assert.equal(rec.recovered, true);
    assert.equal(rec.rolledBack, 1, 'current 项应被算作已搬并搬回');
    assert.equal(fs.existsSync(path.join(dirA, 'journal.json')), true, 'journal.json 必须搬回旧目录');
    assert.equal(fs.readFileSync(path.join(dirA, 'journal.json'), 'utf8'), payload);
    assert.equal(fs.existsSync(path.join(dirB, 'journal.json')), false, '新目录不能再留着 journal.json');
    assert.equal(fs.existsSync(path.join(h.defaultDir, '.pigeon-moving.json')), false, '恢复完成后删标记');
  } finally { h.cleanup(); }
});

// 必须修 #3a：目标目录够不着时（盘没接 / 目录不存在或不可访问）保留标记、什么都不动、waitIfStorageMoving 抛 StorageMovingError
test('#3a 恢复前目标目录够不着：保留标记、不删不改、waitIfStorageMoving 拒绝放行写入', async () => {
  const h = makeTempHome('pigeon-fix3a-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const unmountedTo = '/Volumes/PigeonMissingDisk-RecoveryTest/pigeon-data';
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok-unmounted',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: unmountedTo, settingValue: unmountedTo, phase: 'moving',
      total: 1, done: 1, moved: ['journal.json'], current: '', createdTarget: true,
    }));

    const res = await runInline(`
      import { recoverInterruptedMoveSync, waitIfStorageMoving, StorageMovingError } from ${JSON.stringify(commonUrl)};
      const rec = recoverInterruptedMoveSync({ quiet: false });
      let threw = false, errName = '', errMsg = '';
      try {
        await waitIfStorageMoving({ maxWaitMs: 300 });
      } catch (e) {
        threw = e instanceof StorageMovingError;
        errName = e.name;
        errMsg = e.message;
      }
      console.log(JSON.stringify({ rec, threw, errName, errMsg }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.rec.recovered, false, '目标盘够不着时绝不能算恢复成功');
    assert.ok(out.rec.errors.length > 0, '必须报清楚错误');
    assert.equal(fs.existsSync(markerPath), true, '够不着时绝不能删搬家标记');
    assert.equal(out.threw, true, 'waitIfStorageMoving 必须抛 StorageMovingError 阻止写入');
  } finally { h.cleanup(); }
});

// 必须修 #3b：恢复失败时保留标记不放行写入；两边都有同名文件时永远不删，改名留底并报告
test('#3b 恢复失败不放行写入；两边都有同名文件时绝不删除，改名留底并报告', async () => {
  const h = makeTempHome('pigeon-fix3b-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');

    // 场景 1：两边都有 journal.json（源 0 条、目标 50 条）→ 绝不能删 50 条那份，改名留底并报告
    const zeroNotes = JSON.stringify({ version: 1, notes: [] });
    const fiftyNotes = JSON.stringify({ version: 1, notes: Array.from({ length: 50 }, (_, i) => ({ band: `b-${String(i).padStart(10, '0')}`, state: 'home' })) });
    fs.writeFileSync(path.join(dirA, 'journal.json'), zeroNotes);
    fs.writeFileSync(path.join(dirB, 'journal.json'), fiftyNotes);
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok-conflict',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 1, moved: ['journal.json'], current: '', createdTarget: false,
    }));

    const res = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: false })));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const rec = JSON.parse(res.stdout.trim());
    assert.equal(rec.recovered, true);
    assert.ok(Array.isArray(rec.conflicts) && rec.conflicts.length === 1, '应报告同名文件冲突');
    const backupFile = rec.conflicts[0].backup;
    assert.ok(backupFile && fs.existsSync(backupFile), '留底副本必须存在');
    assert.equal(JSON.parse(fs.readFileSync(backupFile, 'utf8')).notes.length, 50, '50 条那份必须完整保留在留底文件里');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dirA, 'journal.json'), 'utf8')).notes.length, 0, '源文件保留原样');
    assert.match(res.stderr, /留底|conflict/i, '应向 stderr 报告留底路径');

    // 场景 2：某个文件搬回失败（比如 dirA 只读）→ 保留标记、waitIfStorageMoving 抛 StorageMovingError
    const dirC = path.join(h.home, 'dir-c');
    const dirD = path.join(h.home, 'dir-d');
    fs.mkdirSync(path.join(dirC, 'bodies'), { recursive: true });
    fs.mkdirSync(path.join(dirD, 'bodies'), { recursive: true });
    fs.writeFileSync(path.join(dirD, 'bodies/b-1.md'), 'important-body');
    // 把 dirC/bodies 设为只读，使搬回 dirC/bodies/b-1.md 失败
    fs.chmodSync(path.join(dirC, 'bodies'), 0o500);
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok-ro',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirC, to: dirD, settingValue: dirD, phase: 'moving',
      total: 1, done: 1, moved: ['bodies/b-1.md'], current: '', createdTarget: false,
    }));
    const res2 = await runInline(`
      import { waitIfStorageMovingSync, StorageMovingError } from ${JSON.stringify(commonUrl)};
      let threw = false;
      try {
        waitIfStorageMovingSync({ maxWaitMs: 300 });
      } catch (e) {
        threw = e instanceof StorageMovingError;
      }
      console.log(JSON.stringify({ threw }));
    `, h.env);
    fs.chmodSync(path.join(dirC, 'bodies'), 0o700);
    assert.equal(res2.code, 0, res2.stderr);
    assert.equal(JSON.parse(res2.stdout.trim()).threw, true, '恢复失败时 waitIfStorageMovingSync 必须抛 StorageMovingError');
    assert.equal(fs.existsSync(markerPath), true, '恢复失败时标记必须留着');
    assert.equal(fs.existsSync(path.join(dirD, 'bodies/b-1.md')), true, '未搬回的文件不能丢');
  } finally { h.cleanup(); }
});

// 必须修 #4：陈旧标记（pid=1 或 startedAt 早于开机时间）判死并自动恢复
test('#4 陈旧标记：pid=1 与早于开机时间的 startedAt 判死并触发自动恢复', async () => {
  const h = makeTempHome('pigeon-fix4-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirB, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000004', state: 'home' }] }));

    // 1) pid=1（系统 launchd，kill(1,0) 会 EPERM），即使时间戳很新也判死
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: 1, host: os.hostname(), token: 'tok-pid1',
      startedAt: Date.now() - 1000, updatedAt: Date.now() - 1000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 1, moved: ['journal.json'], current: '', createdTarget: true,
    }));
    let res = await runInline(`
      import { readMovingMarker, recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      const m = readMovingMarker();
      const rec = recoverInterruptedMoveSync({ quiet: true });
      console.log(JSON.stringify({ alive: m?.alive, rec }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    let out = JSON.parse(res.stdout.trim());
    assert.equal(out.alive, false, 'pid=1 必须判死');
    assert.equal(out.rec.recovered, true);
    assert.equal(fs.existsSync(path.join(dirA, 'journal.json')), true);

    // 2) startedAt 早于开机时间（即使 pid 是当前活进程，也判死：模拟重启后 PID 被复用）
    const beforeBoot = Date.now() - Math.floor(os.uptime() * 1000) - 60000;
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: process.pid, host: os.hostname(), token: 'tok-preboot',
      startedAt: beforeBoot, updatedAt: beforeBoot,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 0, done: 0, moved: [], current: '', createdTarget: false,
    }));
    res = await runInline(`
      import { readMovingMarker } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify({ alive: readMovingMarker()?.alive }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout.trim()).alive, false, 'startedAt 早于本次开机时间必须判死');
  } finally { h.cleanup(); }
});

// 必须修 #5：主机名比较不分大小写
test('#5 主机名比较不分大小写：大小写差异仍判同机，死进程立刻判死', async () => {
  const h = makeTempHome('pigeon-fix5-');
  try {
    fs.mkdirSync(h.defaultDir, { recursive: true });
    const host = os.hostname();
    const flipped = host === host.toLowerCase() ? host.toUpperCase() : host.toLowerCase();
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: 999999, host: flipped, token: 'tok-host',
      startedAt: Date.now() - 1000, updatedAt: Date.now() - 1000,
      from: h.defaultDir, to: path.join(h.home, 'dir-b'), phase: 'moving',
      total: 0, done: 0, moved: [], current: '',
    }));
    const res = await runInline(`
      import { readMovingMarker } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify({ alive: readMovingMarker()?.alive }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout.trim()).alive, false, '主机名大小写不同应按同机判，死进程不应误判为 5 分钟内活的异机');
  } finally { h.cleanup(); }
});

// 必须修 #6：搬不回以前用过的目录（A→B→A 仅剩 .pigeon-moved 与锁/临时文件；明确指定 ~/.pigeon 且只有入口脚本）
test('#6 搬回以前用过的目录：A→B→A 可行；明确写默认目录且只有入口脚本也通过', async () => {
  const h = makeTempHome('pigeon-fix6-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirA, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000006', state: 'home' }] }));
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    // A -> B
    let r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', dirB, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    // 在 A 里额外放一个残留死锁目录和临时文件（模拟真实场景）
    fs.mkdirSync(path.join(dirA, 'journal.json.lock'), { recursive: true });
    fs.writeFileSync(path.join(dirA, 'journal.json.lock/owner'), JSON.stringify({ pid: 999999, host: os.hostname(), token: 'dead', at: Date.now() - 5000 }));
    fs.writeFileSync(path.join(dirA, 'journal.json.12345.tmp'), 'tmp');

    // B -> A 必须成功
    r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', dirA, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, 'B→A 应允许搬回以前用过的目录: ' + r.stderr + r.stdout);
    assert.equal(JSON.parse(r.stdout).ok, true);
    assert.equal(fs.existsSync(path.join(dirA, 'journal.json')), true);

    // 明确指定默认目录（~/.config/pigeon），里面只有入口脚本（无 .pigeon-data，无 .pigeon-moved）也要能通过校验并搬过去
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.writeFileSync(path.join(h.defaultDir, 'pigeon-mcp'), '#!/bin/sh\n');
    fs.writeFileSync(path.join(h.defaultDir, 'codex-hook.sh'), '#!/bin/sh\n');
    r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', h.defaultDir, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, '明确指定默认目录且只有入口脚本应允许搬入: ' + r.stderr + r.stdout);
    assert.equal(JSON.parse(r.stdout).ok, true);
    assert.equal(fs.existsSync(path.join(h.defaultDir, 'journal.json')), true);
  } finally { h.cleanup(); }
});

// 必须修 #7：恢复互斥且删标记前核对令牌，不会误删别人新建的搬家标记
test('#7 恢复互斥与令牌校验：并发恢复不冲突，不会删掉令牌不同的新标记', async () => {
  const h = makeTempHome('pigeon-fix7-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(path.join(dirA, 'bodies'), { recursive: true });
    fs.mkdirSync(path.join(dirB, 'bodies'), { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    for (let i = 0; i < 15; i++) {
      fs.writeFileSync(path.join(dirB, `bodies/b-${i}.md`), `body-${i}`);
    }
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok-old-dead',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 15, done: 15, moved: Array.from({ length: 15 }, (_, i) => `bodies/b-${i}.md`), current: '', createdTarget: true,
    }));

    // 同时起 3 个恢复进程，应互斥执行，总共搬回 15 个且零报错、零冲突
    const code = `
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `;
    const results = await Promise.all([runInline(code, h.env), runInline(code, h.env), runInline(code, h.env)]);
    for (const r of results) assert.equal(r.code, 0, r.stderr);
    const parsed = results.map(r => JSON.parse(r.stdout.trim()));
    const totalRolled = parsed.reduce((s, x) => s + (x.rolledBack || 0), 0);
    assert.equal(totalRolled, 15, '并发恢复总共应恰好搬回 15 个文件');
    assert.equal(parsed.every(x => (x.errors || []).length === 0), true);
    assert.equal(parsed.every(x => (x.conflicts || []).length === 0), true);
    assert.equal(fs.existsSync(markerPath), false);

    // 令牌校验：如果恢复过程中标记被换成了新令牌（活进程的新搬家），绝不能删掉新标记
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirB, 'journal.json'), '{"version":1,"notes":[]}');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok-dead-1',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 1, moved: ['journal.json'], current: '', createdTarget: false,
    }));
    const tokenTest = await runInline(`
      import fs from 'node:fs';
      import { removeMovingMarkerIfToken } from ${JSON.stringify(commonUrl)};
      // 试图用旧令牌删一个不同令牌的标记
      const removedWrong = removeMovingMarkerIfToken(${JSON.stringify(markerPath)}, 'tok-wrong');
      const stillThere = fs.existsSync(${JSON.stringify(markerPath)});
      const removedRight = removeMovingMarkerIfToken(${JSON.stringify(markerPath)}, 'tok-dead-1');
      const gone = !fs.existsSync(${JSON.stringify(markerPath)});
      console.log(JSON.stringify({ removedWrong, stillThere, removedRight, gone }));
    `, h.env);
    assert.equal(tokenTest.code, 0, tokenTest.stderr);
    const tOut = JSON.parse(tokenTest.stdout.trim());
    assert.equal(tOut.removedWrong, false);
    assert.equal(tOut.stillThere, true);
    assert.equal(tOut.removedRight, true);
    assert.equal(tOut.gone, true);
  } finally { h.cleanup(); }
});

// 必须修 #9：PATCH /api/settings 超时但实际已经写进设置时，重读设置并向前提交而非回滚
test('#9 PATCH 超时但设置已写入：moveStorageData 重读设置并向前提交而非回滚', async () => {
  const h = makeTempHome('pigeon-fix9-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirA, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000009', state: 'home' }] }));
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    // 模拟 saveSettings 发出 PATCH 后超时（uncertain: true），但实际上 settings.json 已经被应用写成了 dirB
    const res = await runInline(`
      import fs from 'node:fs';
      import { moveStorageData } from ${JSON.stringify(storageUrl)};
      const mv = await moveStorageData(${JSON.stringify(dirB)}, {
        async saveSettings(mutate) {
          const cur = JSON.parse(fs.readFileSync(${JSON.stringify(h.setFile)}, 'utf8'));
          mutate(cur);
          fs.writeFileSync(${JSON.stringify(h.setFile)}, JSON.stringify(cur));
          // 模拟 PATCH 响应超时、调用方没拿到 200
          return { ok: false, uncertain: true, error: 'timeout' };
        },
      });
      console.log(JSON.stringify(mv));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const mv = JSON.parse(res.stdout.trim());
    assert.equal(mv.ok, true, '设置已写入时应向前提交而不是回滚: ' + JSON.stringify(mv));
    assert.equal(fs.existsSync(path.join(dirB, 'journal.json')), true, '数据应留在新目录');
    assert.equal(fs.existsSync(path.join(dirA, '.pigeon-moved')), true, '旧目录应写上跳转标记');
    assert.equal(fs.existsSync(path.join(h.defaultDir, '.pigeon-moving.json')), false, '提交收尾后应删全局标记');
  } finally { h.cleanup(); }
});

// 小问题 1：搬家进行中拒绝 pigeon data --reset、pruneArtifacts 不删、liveRuns 不清残留
test('小问题 1：搬家进行中拒绝 data --reset，pruneArtifacts 与 liveRuns 不删文件', async () => {
  const h = makeTempHome('pigeon-minor1-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(path.join(dirA, 'bodies'), { recursive: true });
    fs.mkdirSync(path.join(dirA, 'running'), { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    const oldBody = path.join(dirA, 'bodies/old.md');
    fs.writeFileSync(oldBody, 'old');
    const oldDate = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    fs.utimesSync(oldBody, oldDate, oldDate);
    const staleSlot = path.join(dirA, 'running/999999.pg-stale');
    fs.writeFileSync(staleSlot, '1');

    // 写一个活的搬家标记（用当前父进程 pid，活且 startedAt 是现在）
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: process.pid, host: os.hostname(), token: 'tok-live',
      startedAt: Date.now(), updatedAt: Date.now(),
      from: dirA, to: path.join(h.home, 'dir-b'), phase: 'moving',
      total: 5, done: 1, moved: [], current: '',
    }));

    // 1) pigeon data --reset --yes 必须拒绝，不删标记也不删数据
    const rReset = spawnSync(process.execPath, [PIGEON, 'data', '--reset', '--yes', '--json'], { encoding: 'utf8', env: h.env });
    assert.notEqual(rReset.status, 0, '搬家时 --reset 必须拒绝');
    assert.equal(fs.existsSync(markerPath), true, '搬家标记绝不能被 --reset 删掉');
    assert.equal(fs.existsSync(oldBody), true, '数据文件不能被 --reset 删掉');

    // 2) pruneArtifacts 在搬家时跳过不删
    // 3) liveRuns 在搬家时不删残留槽位
    const res = await runInline(`
      import { pruneArtifacts } from ${JSON.stringify(journalUrl)};
      import { liveRuns } from ${JSON.stringify(runUrl)};
      const removed = pruneArtifacts(${JSON.stringify(dirA)}, Date.now(), { force: true, ms: 1000 });
      const live = liveRuns(${JSON.stringify(path.join(dirA, 'running'))});
      console.log(JSON.stringify({ removed, live }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.removed, 0, '搬家时 pruneArtifacts 不能删文件');
    assert.equal(fs.existsSync(oldBody), true);
    assert.equal(fs.existsSync(staleSlot), true, '搬家时 liveRuns 不能删残留槽位');
  } finally { h.cleanup(); }
});

// 小问题 2：搬的过程中某个源文件恰好 ENOENT 时跳过，不让整次搬家回滚
test('小问题 2：搬家途中单个源文件 ENOENT 跳过，其余文件正常搬完', async () => {
  const h = makeTempHome('pigeon-minor2-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(path.join(dirA, 'bodies'), { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirA, 'journal.json'), JSON.stringify({ version: 1, notes: [] }));
    fs.writeFileSync(path.join(dirA, 'bodies/vanish.md'), 'bye');
    fs.writeFileSync(path.join(dirA, 'bodies/keep.md'), 'stay');
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    const res = await runInline(`
      import fs from 'node:fs';
      import path from 'node:path';
      import { moveStorageData } from ${JSON.stringify(storageUrl)};
      const mv = await moveStorageData(${JSON.stringify(dirB)}, {
        moveFile(src, dst) {
          if (src.endsWith('vanish.md')) {
            fs.rmSync(src, { force: true });
            const err = new Error('ENOENT: no such file');
            err.code = 'ENOENT';
            throw err;
          }
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.renameSync(src, dst);
        },
      });
      console.log(JSON.stringify(mv));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const mv = JSON.parse(res.stdout.trim());
    assert.equal(mv.ok, true, '单个源文件 ENOENT 不应导致整次搬家回滚: ' + JSON.stringify(mv));
    assert.equal(fs.existsSync(path.join(dirB, 'journal.json')), true);
    assert.equal(fs.existsSync(path.join(dirB, 'bodies/keep.md')), true);
    assert.equal(fs.existsSync(path.join(dirB, 'bodies/vanish.md')), false);
  } finally { h.cleanup(); }
});

// 小问题 3：进度标记改为追加写日志 + 节流元数据，避免平方级重写，同时保持 #2 崩溃恢复正确
test('小问题 3：进度标记使用追加写日志而非每文件重写整份 moved 清单，且崩溃能完整搬回', async () => {
  const h = makeTempHome('pigeon-minor3-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(path.join(dirA, 'bodies'), { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    for (let i = 0; i < 60; i++) {
      fs.writeFileSync(path.join(dirA, `bodies/f-${i}.md`), `content-${i}`);
    }
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    // 搬到第 40 个文件 rename 完之后立刻模拟崩溃（process.exit(99)），检查 .pigeon-moving.json 不包含完整 moved 数组且有 logFile，
    // 并且恢复能把全部 40 个文件（含刚 rename 完还没写 done 的第 40 个）都搬回 dirA
    const crashRes = await runInline(`
      import fs from 'node:fs';
      import path from 'node:path';
      import { moveStorageData } from ${JSON.stringify(storageUrl)};
      let n = 0;
      await moveStorageData(${JSON.stringify(dirB)}, {
        moveFile(src, dst) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.renameSync(src, dst);
          n++;
          if (n === 40) process.exit(99);
        },
      });
    `, h.env);
    assert.equal(crashRes.code, 99, crashRes.stderr);

    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    assert.ok(marker.logFile, '应记录追加写日志文件名 logFile');
    assert.ok(!Array.isArray(marker.moved) || marker.moved.length === 0, '标记 JSON 里不再每文件重写完整 moved 清单');
    const logPath = path.join(h.defaultDir, marker.logFile);
    assert.equal(fs.existsSync(logPath), true, '追加写日志文件应存在');

    // 恢复：全部 40 个文件必须回到 dirA，logFile 和 marker 都应清掉
    const recRes = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `, h.env);
    assert.equal(recRes.code, 0, recRes.stderr);
    const rec = JSON.parse(recRes.stdout.trim());
    assert.equal(rec.recovered, true);
    assert.equal(rec.rolledBack, 40, '包含刚改名完成但未写 done 的第 40 个文件，应全部搬回');
    for (let i = 0; i < 60; i++) {
      assert.equal(fs.existsSync(path.join(dirA, `bodies/f-${i}.md`)), true, `f-${i}.md 应在 dirA`);
    }
    assert.equal(fs.existsSync(markerPath), false);
    assert.equal(fs.existsSync(logPath), false, '恢复完成后应清理追加写日志');
  } finally { h.cleanup(); }
});

// 小问题 5：saveBody / saveAnswer / trailTee 在搬家等待超时后向 stderr 写一行错误而非静默吞掉
test('小问题 5：saveBody / saveAnswer / trailTee 等标记超时时向 stderr 报告错误', async () => {
  const h = makeTempHome('pigeon-minor5-');
  try {
    fs.mkdirSync(h.defaultDir, { recursive: true });
    // 放一个活的搬家标记，并把默认等待上限通过 env 或直接超时测（用较短超时 env：PIGEON_MOVE_WAIT_MS=150）
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: process.pid, host: os.hostname(), token: 'tok-wait',
      startedAt: Date.now(), updatedAt: Date.now(),
      from: h.defaultDir, to: path.join(h.home, 'dir-b'), phase: 'moving',
      total: 10, done: 1,
    }));
    const env = { ...h.env, PIGEON_MOVE_WAIT_MS: '120' };
    const res = await runInline(`
      import { saveBody, saveAnswer } from ${JSON.stringify(postUrl)};
      import { trailTee } from ${JSON.stringify(trailUrl)};
      saveBody('b-0000000001', 'body-text');
      saveAnswer('b-0000000001', 'answer-text');
      const tee = trailTee('b-0000000001');
      tee.line('{"type":"text","text":"hi"}');
      tee.close();
    `, env);
    assert.equal(res.code, 0);
    assert.match(res.stderr, /正文/, 'saveBody 失败应写 stderr');
    assert.match(res.stderr, /回信/, 'saveAnswer 失败应写 stderr');
    assert.match(res.stderr, /过程/, 'trailTee 失败应写 stderr');
  } finally { h.cleanup(); }
});

// 小问题 7（Node 侧）：父目录不可读时 validateStorageDir(checkContents: true) 返回 io
test('小问题 7（Node）：目录存在但上级不可读时 validateStorageDir 返回 code=io', async () => {
  const h = makeTempHome('pigeon-minor7-');
  try {
    const lockedParent = path.join(h.home, 'no-access');
    const inner = path.join(lockedParent, 'sub');
    fs.mkdirSync(inner, { recursive: true });
    fs.chmodSync(lockedParent, 0o000);
    const res = await runInline(`
      import { validateStorageDir } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(validateStorageDir(${JSON.stringify(inner)}, { home: ${JSON.stringify(h.home)}, checkContents: true })));
    `, h.env);
    fs.chmodSync(lockedParent, 0o700);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.ok, false);
    assert.equal(out.code, 'io');
  } finally { h.cleanup(); }
});
