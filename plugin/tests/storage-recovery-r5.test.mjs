// 第五轮数据目录搬家与恢复回归测试（全部在临时 HOME 中执行，不碰真实目录和端口 47321）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { PIGEON, makeEnv } from './helpers.mjs';

function makeTempHome(prefix = 'pigeon-r5-') {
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
const runUrl = new URL('../scripts/lib/run.mjs', import.meta.url).href;
const mcpUrl = new URL('../scripts/mcp.mjs', import.meta.url).href;

// 必须修 #1a：kill(pid, 0) 返回 EPERM（如沙箱拒绝发信号）时按进程存在处理，绝不触发恢复或删标记；pid=1 / 启动时间不对仍判死
test('R5-必须修 #1a：kill(pid, 0) 返回 EPERM 时按活处理绝不恢复，pid=1 与启动时间不符仍判死', async () => {
  const h = makeTempHome('pigeon-r5-1a-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirB, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000011', state: 'home' }] }));

    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: process.pid, host: os.hostname(), token: 'tok-eperm',
      startedAt: Date.now(), updatedAt: Date.now(),
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 1, moved: ['journal.json'], current: '',
    }));

    // 模拟沙箱 (deny signal)：process.kill(pid, 0) 抛 EPERM
    const res = await runInline(`
      import { pidAlive, readMovingMarker, recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      const origKill = process.kill;
      process.kill = (pid, sig) => {
        if (sig === 0) {
          const e = new Error('operation not permitted');
          e.code = 'EPERM';
          throw e;
        }
        return origKill.call(process, pid, sig);
      };
      const alivePid = pidAlive(${process.pid});
      const pid1Alive = pidAlive(1);
      const m = readMovingMarker();
      const rec = recoverInterruptedMoveSync({ quiet: true });
      console.log(JSON.stringify({ alivePid, pid1Alive, markerAlive: m?.alive, rec }));
    `, h.env);
    assert.equal(res.code, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.alivePid, true, 'EPERM 时 pidAlive 必须判进程存在');
    assert.equal(out.pid1Alive, false, 'pid=1 仍必须判死');
    assert.equal(out.markerAlive, true, 'EPERM 时活搬家标记必须判活');
    assert.equal(out.rec.recovered, false, 'EPERM 时绝不能误触发恢复');
    assert.equal(fs.existsSync(markerPath), true, '标记绝不能被误删');
    assert.equal(fs.existsSync(path.join(dirB, 'journal.json')), true, '新目录文件绝不能被误搬回');

    // 启动时间不匹配（即使 kill 返回 EPERM，比如系统进程复用 PID）时仍应判死
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: process.pid, pidStartAt: Date.now() - 3600_000, host: os.hostname(), token: 'tok-eperm-mismatch',
      startedAt: Date.now() - 1000, updatedAt: Date.now() - 1000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 1, moved: ['journal.json'], current: '',
    }));
    const res2 = await runInline(`
      import { readMovingMarker } from ${JSON.stringify(commonUrl)};
      const origKill = process.kill;
      process.kill = (pid, sig) => {
        if (sig === 0) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; }
        return origKill.call(process, pid, sig);
      };
      console.log(JSON.stringify({ markerAlive: readMovingMarker()?.alive }));
    `, h.env);
    assert.equal(res2.code, 0, res2.stderr);
    assert.equal(JSON.parse(res2.stdout.trim()).markerAlive, false, 'EPERM 但 pidStartAt 与实际启动时间相差甚远时必须判死');

    // 真实 sandbox-exec (deny signal) 复现：子进程无法发信号时跑 pigeon log，绝不能把活着的搬家进程判死并触发“恢复”
    if (fs.existsSync('/usr/bin/sandbox-exec')) {
      fs.writeFileSync(markerPath, JSON.stringify({
        version: 1, pid: process.pid, host: os.hostname(), token: 'tok-sandbox-live',
        startedAt: Date.now(), updatedAt: Date.now(),
        from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
        total: 1, done: 1, moved: ['journal.json'], current: '',
      }));
      const sb = spawnSync('/usr/bin/sandbox-exec', [
        '-p', '(version 1)(allow default)(deny signal)',
        process.execPath, PIGEON, 'log',
      ], { encoding: 'utf8', env: h.env });
      // 在外层本身未禁嵌套 sandbox 的环境里验证真实 (deny signal)
      if (!/sandbox_apply/i.test(sb.stderr || '')) {
        assert.doesNotMatch(sb.stderr || '', /已自动搬回/, 'sandbox-exec (deny signal) 下绝不能误判活进程已死并搬回文件');
        assert.equal(fs.existsSync(markerPath), true, 'sandbox-exec (deny signal) 下绝不能删掉活着的搬家标记');
        assert.equal(fs.existsSync(path.join(dirB, 'journal.json')), true, 'sandbox-exec (deny signal) 下绝不能误搬回新目录文件');
      }
    }
  } finally { h.cleanup(); }
});

// 必须修 #1b：搬家进程在进 saving_settings 之前和提交之前核对标记还在且令牌是自己的，不是就失败并如实报告
test('R5-必须修 #1b：搬家途中标记被删或令牌被换时，进 saving_settings 前和提交前都必须停下报失败', async () => {
  const h = makeTempHome('pigeon-r5-1b-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(path.join(dirA, 'bodies'), { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirA, 'journal.json'), JSON.stringify({ version: 1, notes: [] }));
    fs.writeFileSync(path.join(dirA, 'bodies/b-1.md'), 'hello');
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    // 场景 1：搬完文件前标记被外部删掉 -> 进 saving_settings 前必须停下，不能调用 saveSettings，不能报成功
    const res1 = await runInline(`
      import fs from 'node:fs';
      import path from 'node:path';
      import { moveStorageData } from ${JSON.stringify(storageUrl)};
      import { movingMarkerFile } from ${JSON.stringify(commonUrl)};
      let saveCalled = false;
      let count = 0;
      const mv = await moveStorageData(${JSON.stringify(dirB)}, {
        moveFile(src, dst) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.renameSync(src, dst);
          count++;
          if (count === 1) fs.rmSync(movingMarkerFile(), { force: true });
        },
        async saveSettings() {
          saveCalled = true;
          return { ok: true };
        },
      });
      console.log(JSON.stringify({ mv, saveCalled }));
    `, h.env);
    assert.equal(res1.code, 0, res1.stderr);
    const out1 = JSON.parse(res1.stdout.trim());
    assert.equal(out1.mv.ok, false, '标记丢失时绝不能报 ok:true');
    assert.equal(out1.saveCalled, false, '进 saving_settings 前发现标记丢失时绝不能保存设置');
    assert.equal(out1.mv.code, 'marker_lost');

    // 场景 2：saveSettings 执行期间标记令牌被换走 -> 提交（committed）前核对失败，绝不能报 ok:true 或写 .pigeon-moved
    const dirC = path.join(h.home, 'dir-c');
    const dirD = path.join(h.home, 'dir-d');
    fs.mkdirSync(dirC, { recursive: true });
    fs.writeFileSync(path.join(dirC, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirC, 'journal.json'), JSON.stringify({ version: 1, notes: [] }));
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirC } }));

    const res2 = await runInline(`
      import fs from 'node:fs';
      import { moveStorageData } from ${JSON.stringify(storageUrl)};
      import { movingMarkerFile } from ${JSON.stringify(commonUrl)};
      const mv = await moveStorageData(${JSON.stringify(dirD)}, {
        async saveSettings() {
          // 模拟保存设置期间外部把标记删掉或换成别的令牌
          fs.writeFileSync(movingMarkerFile(), JSON.stringify({ version: 1, pid: process.pid, token: 'other-token', phase: 'moving' }));
          return { ok: true };
        },
      });
      console.log(JSON.stringify({ mv }));
    `, h.env);
    assert.equal(res2.code, 0, res2.stderr);
    const out2 = JSON.parse(res2.stdout.trim());
    assert.equal(out2.mv.ok, false, '提交前令牌不符时绝不能报 ok:true');
    assert.equal(out2.mv.code, 'marker_lost');
    assert.equal(fs.existsSync(path.join(dirC, '.pigeon-moved')), false, '提交前核对失败时不能写跳转标记');
    // 别人的新标记不能被删掉
    const curMarker = JSON.parse(fs.readFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), 'utf8'));
    assert.equal(curMarker.token, 'other-token', '不能误删别人的标记');
  } finally { h.cleanup(); }
});

// 必须修 #2：回滚不完整时保留标记和日志，阻止下次写入建空 journal，盘回来后恢复搬回
test('R5-必须修 #2：回滚不完整时保留标记和日志，阻止写入建空 journal，可恢复后完整搬回', async () => {
  const h = makeTempHome('pigeon-r5-2-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(path.join(dirA, 'bodies'), { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    const origJournal = JSON.stringify({ version: 1, notes: [{ band: 'b-0000000022', state: 'home' }] });
    fs.writeFileSync(path.join(dirA, 'journal.json'), origJournal);
    fs.writeFileSync(path.join(dirA, 'bodies/b-1.md'), 'body-1');
    fs.writeFileSync(path.join(dirA, 'bodies/b-2.md'), 'body-2');
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    // 第 3 个文件搬失败，且回滚也失败（模拟盘被拔掉）
    const res = await runInline(`
      import fs from 'node:fs';
      import path from 'node:path';
      import { moveStorageData } from ${JSON.stringify(storageUrl)};
      let movedCount = 0;
      let unplugged = false;
      const mv = await moveStorageData(${JSON.stringify(dirB)}, {
        moveFile(src, dst) {
          if (unplugged) {
            const err = new Error('EIO: disk removed');
            err.code = 'EIO';
            throw err;
          }
          movedCount++;
          if (movedCount === 3) {
            unplugged = true;
            const err = new Error('EIO: disk removed');
            err.code = 'EIO';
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
    assert.equal(mv.ok, false);
    assert.equal(mv.partialRollback, true);

    // 标记和日志都必须留着！
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    assert.equal(fs.existsSync(markerPath), true, '回滚不完整时搬家标记必须保留');
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    assert.ok(marker.logFile && fs.existsSync(path.join(h.defaultDir, marker.logFile)), '回滚不完整时搬家日志必须保留');

    // 把 dirB 暂时改成不可访问（模拟盘还没接回来），此时 updateJournal 必须被拦住，不能在 dirA 建空的 journal.json
    fs.chmodSync(dirB, 0o000);
    const writeRes = await runInline(`
      import { updateJournal } from ${JSON.stringify(journalUrl)};
      let errMsg = '';
      let errCode = '';
      try {
        await updateJournal(j => { j.notes.push({ band: 'b-9999999999', state: 'home' }); });
      } catch (e) {
        errMsg = e.message;
        errCode = e.code || e.name;
      }
      console.log(JSON.stringify({ errMsg, errCode }));
    `, { ...h.env, PIGEON_MOVE_WAIT_MS: '200' });
    fs.chmodSync(dirB, 0o700);
    assert.equal(writeRes.code, 0, writeRes.stderr);
    const wOut = JSON.parse(writeRes.stdout.trim());
    assert.ok(wOut.errMsg, '盘未回来时 updateJournal 必须拒绝写入');
    assert.equal(fs.existsSync(path.join(dirA, 'journal.json')), false, '绝不能在旧目录新建空的 journal.json');

    // 盘接回来后（dirB 恢复 0o700），自动恢复把文件全部搬回 dirA，原 journal 完好无损
    const recRes = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `, h.env);
    assert.equal(recRes.code, 0, recRes.stderr);
    const rec = JSON.parse(recRes.stdout.trim());
    assert.equal(rec.recovered, true);
    assert.equal(rec.rolledBack, 2);
    assert.equal(fs.readFileSync(path.join(dirA, 'journal.json'), 'utf8'), origJournal, '原 journal.json 必须完好搬回');
    assert.equal(fs.existsSync(markerPath), false, '恢复完成后应清理标记');
  } finally { h.cleanup(); }
});

// 必须修 #3a：新目录不存在而所在卷挂着时，直接清掉标记继续用旧目录
test('R5-必须修 #3a：新目录不存在但所在卷挂着时，恢复直接清标记并照旧目录继续', async () => {
  const h = makeTempHome('pigeon-r5-3a-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const deletedDirB = path.join(h.home, 'already-deleted-dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    const logFile = '.pigeon-moving-tok3a.log';
    fs.writeFileSync(path.join(h.defaultDir, logFile), JSON.stringify({ op: 'plan', files: ['journal.json'] }) + '\n');
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok3a', logFile,
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: deletedDirB, settingValue: deletedDirB, phase: 'moving',
      total: 1, done: 0,
    }));

    const recRes = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `, h.env);
    assert.equal(recRes.code, 0, recRes.stderr);
    const rec = JSON.parse(recRes.stdout.trim());
    assert.equal(rec.recovered, true, '新目录已不存在且卷挂着时应直接清理并恢复成功');
    assert.equal(fs.existsSync(markerPath), false, '标记应已清理');
    assert.equal(fs.existsSync(path.join(h.defaultDir, logFile)), false, '日志应已清理');
  } finally { h.cleanup(); }
});

// 必须修 #3b：恢复一直失败时：data storage 暴露 interruptedMove、data move/use-default 区分文案、--abandon 清标记不删数据并列出文件
test('R5-必须修 #3b：恢复失败时 storage 暴露 interruptedMove，文案区分进行中与中断，--abandon 仅清标记不删数据并列出文件', async () => {
  const h = makeTempHome('pigeon-r5-3b-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const unmountedTo = '/Volumes/PigeonMissingDisk-R5Test/pigeon';
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirA, 'journal.json'), JSON.stringify({ version: 1, notes: [{ band: 'b-0000000033', state: 'home' }] }));
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));
    const logFile = '.pigeon-moving-tok3b.log';
    fs.writeFileSync(path.join(h.defaultDir, logFile), [
      JSON.stringify({ op: 'plan', files: ['journal.json', 'bodies/b-1.md'] }),
      JSON.stringify({ op: 'done', rel: 'bodies/b-1.md' }),
    ].join('\n') + '\n');
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok3b', logFile,
      startedAt: Date.now() - 5000, updatedAt: Date.now() - 5000,
      from: dirA, to: unmountedTo, settingValue: unmountedTo, phase: 'moving',
      total: 2, done: 1,
    }));

    // 1) data storage --json 应包含 interruptedMove（含 from / to / reason）
    const stRes = spawnSync(process.execPath, [PIGEON, 'data', 'storage', '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(stRes.status, 0, stRes.stderr + stRes.stdout);
    const snap = JSON.parse(stRes.stdout);
    assert.ok(snap.interruptedMove, 'data storage --json 必须暴露 interruptedMove');
    assert.equal(snap.interruptedMove.from, path.resolve(dirA));
    assert.equal(snap.interruptedMove.to, path.resolve(unmountedTo));
    assert.ok(snap.interruptedMove.reason && snap.interruptedMove.reason.length > 0, 'interruptedMove 必须包含原因');
    assert.equal(snap.moving, undefined, '死进程不能标成 moving');

    // 2) data move 不能说“另一个搬家任务正在进行”，必须区分中断未恢复并指向 --abandon
    const mvRes = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', path.join(h.home, 'dir-c'), '--json'], { encoding: 'utf8', env: h.env });
    assert.notEqual(mvRes.status, 0);
    const mvOut = JSON.parse(mvRes.stdout);
    assert.equal(mvOut.code, 'move_interrupted', '死标记恢复失败时 code 应为 move_interrupted: ' + JSON.stringify(mvOut));
    assert.doesNotMatch(mvOut.error, /另一个搬家任务正在进行/);
    assert.match(mvOut.error, /--abandon/);

    // 3) data use-default 明确拒绝并指向 --abandon（不能悄悄返回成功却留着死标记）
    const udRes = spawnSync(process.execPath, [PIGEON, 'data', 'use-default', '--json'], { encoding: 'utf8', env: h.env });
    assert.notEqual(udRes.status, 0);
    const udOut = JSON.parse(udRes.stdout);
    assert.equal(udOut.code, 'move_interrupted');
    assert.match(udOut.error, /--abandon/);

    // 4) 活进程标记时 --abandon 必须拒绝
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: process.pid, host: os.hostname(), token: 'tok3b-alive', logFile,
      startedAt: Date.now(), updatedAt: Date.now(),
      from: dirA, to: unmountedTo, settingValue: unmountedTo, phase: 'moving',
      total: 2, done: 1,
    }));
    const abAlive = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--abandon', '--json'], { encoding: 'utf8', env: h.env });
    assert.notEqual(abAlive.status, 0, '搬家进程还活着时绝不允许 --abandon');
    assert.equal(JSON.parse(abAlive.stdout).code, 'move_in_progress');
    assert.equal(fs.existsSync(markerPath), true);

    // 5) 恢复为死进程标记后，--abandon 成功：只清标记和日志，不删任何数据文件，并列出新旧目录里的文件
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok3b', logFile,
      startedAt: Date.now() - 5000, updatedAt: Date.now() - 5000,
      from: dirA, to: unmountedTo, settingValue: unmountedTo, phase: 'moving',
      total: 2, done: 1,
    }));
    const abDead = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--abandon', '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(abDead.status, 0, abDead.stderr + abDead.stdout);
    const abOut = JSON.parse(abDead.stdout);
    assert.equal(abOut.ok, true);
    assert.equal(abOut.abandoned, true);
    assert.ok(Array.isArray(abOut.inOldDir) && abOut.inOldDir.includes('journal.json'), '应列出旧目录里现有的文件');
    assert.equal(abOut.toAccessible, false);
    assert.equal(fs.existsSync(markerPath), false, '--abandon 应删掉搬家标记');
    assert.equal(fs.existsSync(path.join(h.defaultDir, logFile)), false, '--abandon 应删掉搬家日志');
    assert.equal(fs.existsSync(path.join(dirA, 'journal.json')), true, '--abandon 绝不能删任何数据文件');

    // 放弃之后 use-default 即可正常使用
    const udAfter = spawnSync(process.execPath, [PIGEON, 'data', 'use-default', '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(udAfter.status, 0, udAfter.stderr + udAfter.stdout);
  } finally { h.cleanup(); }
});

// 必须修 #4：日志丢了或计划那一行坏了时不猜，照搬家清单扫描新目录把“目标在、源不在”的搬回；做不到就留标记报错
test('R5-必须修 #4：日志丢失或计划行损坏时按搬家清单搬回目标在源不在的文件，有冲突或失败则保留标记报错', async () => {
  const h = makeTempHome('pigeon-r5-4-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(path.join(dirB, 'bodies'), { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    // 场景 1：日志根本不存在，2 个文件已在新目录
    fs.writeFileSync(path.join(dirB, 'journal.json'), '{"version":1,"notes":[{"band":"b-0000000041"}]}');
    fs.writeFileSync(path.join(dirB, 'bodies/b-0000000041.md'), 'secret-body');
    const markerPath = path.join(h.defaultDir, '.pigeon-moving.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok4a', logFile: '.pigeon-moving-missing.log',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 2, done: 2,
    }));

    let recRes = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `, h.env);
    assert.equal(recRes.code, 0, recRes.stderr);
    let rec = JSON.parse(recRes.stdout.trim());
    assert.equal(rec.recovered, true);
    assert.equal(rec.rolledBack, 2, '日志缺失时应按清单搬回新目录里的 2 个文件，不能报 0 并留孤儿');
    assert.equal(fs.existsSync(path.join(dirA, 'journal.json')), true);
    assert.equal(fs.existsSync(path.join(dirA, 'bodies/b-0000000041.md')), true);
    assert.equal(fs.existsSync(path.join(dirB, 'journal.json')), false);
    assert.equal(fs.existsSync(markerPath), false);

    // 场景 2：计划那一行坏了，且新旧目录都有同名文件 -> 不能靠猜，保留标记报错
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirB, 'journal.json'), '{"version":1,"notes":[{"band":"b-0000000042"}]}');
    const badLog = '.pigeon-moving-tok4b.log';
    fs.writeFileSync(path.join(h.defaultDir, badLog), '{corrupt-plan-line\n');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok4b', logFile: badLog,
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 1,
    }));
    recRes = await runInline(`
      import { recoverInterruptedMoveSync } from ${JSON.stringify(commonUrl)};
      console.log(JSON.stringify(recoverInterruptedMoveSync({ quiet: true })));
    `, h.env);
    assert.equal(recRes.code, 0, recRes.stderr);
    rec = JSON.parse(recRes.stdout.trim());
    assert.equal(rec.recovered, false, '计划损坏且新旧目录都有同名文件时不能靠猜，应保留标记报错');
    assert.ok(rec.errors.length > 0);
    assert.equal(fs.existsSync(markerPath), true, '标记必须保留给人工/放弃处理');
  } finally { h.cleanup(); }
});

// 必须修 #5：恢复锁被活进程拿着时，pigeon help 等命令启动不能卡 10 多秒
test('R5-必须修 #5：恢复锁被活进程拿着时，pigeon help 启动只试一次锁立即跳过不卡顿', async () => {
  const h = makeTempHome('pigeon-r5-5-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: 999999, host: os.hostname(), token: 'tok5',
      startedAt: Date.now() - 3000, updatedAt: Date.now() - 3000,
      from: dirA, to: dirB, settingValue: dirB, phase: 'moving',
      total: 1, done: 0,
    }));
    // 模拟活进程正拿着恢复锁
    const recLock = path.join(h.defaultDir, '.pigeon-moving.json.recover.lock');
    fs.mkdirSync(recLock, { recursive: true });
    fs.writeFileSync(path.join(recLock, 'owner'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'live-rec', at: Date.now() }));

    const t0 = Date.now();
    const r = spawnSync(process.execPath, [PIGEON, 'help'], { encoding: 'utf8', env: h.env });
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 0, r.stderr);
    assert.ok(elapsed < 2000, `恢复锁被拿着时 pigeon help 不应卡 10 秒（实际 ${elapsed}ms）`);
  } finally { h.cleanup(); }
});

// 小问题 1：旧目录 running/ 里留着死任务的槽位文件时，提交收尾清掉，之后能顺利搬回旧目录
test('R5-小问题 1：旧目录 running/ 有死任务槽位文件时提交收尾清掉，A→B→A 可正常搬回', async () => {
  const h = makeTempHome('pigeon-r5-m1-');
  try {
    const dirA = path.join(h.home, 'dir-a');
    const dirB = path.join(h.home, 'dir-b');
    fs.mkdirSync(path.join(dirA, 'running'), { recursive: true });
    fs.writeFileSync(path.join(dirA, '.pigeon-data'), '{"version":1}\n');
    fs.writeFileSync(path.join(dirA, 'journal.json'), JSON.stringify({ version: 1, notes: [] }));
    fs.writeFileSync(path.join(dirA, 'running/999999.dead-task'), String(Date.now()));
    fs.writeFileSync(h.setFile, JSON.stringify({ storage: { dataDir: dirA } }));

    let r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', dirB, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.existsSync(path.join(dirA, 'running')), false, '提交收尾应清理死任务槽位并删空 running/');

    r = spawnSync(process.execPath, [PIGEON, 'data', 'move', '--to', dirA, '--json'], { encoding: 'utf8', env: h.env });
    assert.equal(r.status, 0, '清理死槽位后 B→A 必须能顺利搬回: ' + r.stderr + r.stdout);
  } finally { h.cleanup(); }
});

// 小问题 2：plugin/tests/helpers.mjs cleanup 发 SIGTERM 前核对命令行里有 _watch 和测试临时根目录，绝不误杀无关进程，但会清理本次测试自己的 _watch
test('R5-小问题 2：helpers.mjs cleanup 绝不给非本次测试 _watch 的进程发 SIGTERM，且能停掉本次测试的 _watch', async () => {
  const e = makeEnv();
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  // 模拟一个属于本次测试临时根目录的 _watch 进程（参数含 _watch，环境含本次测试的 HOME/PIGEON_HOME）
  const ownWatch = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '_watch', 'b-0000000098'], {
    stdio: 'ignore',
    env: e.env,
  });
  try {
    fs.mkdirSync(e.pigeonHome, { recursive: true });
    fs.writeFileSync(path.join(e.pigeonHome, 'journal.json'), JSON.stringify({
      version: 1,
      notes: [
        { band: 'b-0000000099', state: 'flying', track: { watcher: bystander.pid } },
        { band: 'b-0000000098', state: 'flying', track: { watcher: ownWatch.pid } },
      ],
    }));
    e.cleanup();
    await new Promise(r => setTimeout(r, 200));
    let bystanderAlive = false;
    try { process.kill(bystander.pid, 0); bystanderAlive = true; } catch {}
    let ownWatchAlive = false;
    try { process.kill(ownWatch.pid, 0); ownWatchAlive = true; } catch {}
    assert.equal(bystanderAlive, true, 'helpers.cleanup 绝不能误杀命令行不匹配的无关进程');
    assert.equal(ownWatchAlive, false, 'helpers.cleanup 应正常停掉属于本次测试根目录的 _watch 进程');
  } finally {
    try { bystander.kill('SIGKILL'); } catch {}
    try { ownWatch.kill('SIGKILL'); } catch {}
  }
});

// 小问题 4：run.mjs 上报队列在 end 之前丢弃积压的 activity 并对总等待封顶
test('R5-小问题 4：run.mjs 上报队列在 end 前丢弃未发的 activity 且封顶总等待', async () => {
  const res = await runInline(`
    import { createReportQueue } from ${JSON.stringify(runUrl)};
    const sent = [];
    const slowSend = ev => new Promise(r => setTimeout(() => { sent.push(ev.phase + (ev.detail || '')); r(); }, 150));
    const q = createReportQueue(slowSend, { endTimeoutMs: 1200 });
    const t0 = Date.now();
    q.push({ phase: 'start' });
    for (let i = 0; i < 12; i++) q.push({ phase: 'activity', detail: String(i) });
    await q.push({ phase: 'end' });
    const elapsed = Date.now() - t0;

    // 场景 2：sendFn 彻底卡死时 end 等待必须被 endTimeoutMs 封顶
    const hungSend = () => new Promise(() => {});
    const q2 = createReportQueue(hungSend, { endTimeoutMs: 180 });
    const t1 = Date.now();
    q2.push({ phase: 'start' });
    await q2.push({ phase: 'end' });
    const hungElapsed = Date.now() - t1;
    console.log(JSON.stringify({ sent, elapsed, hungElapsed }));
  `, process.env);
  assert.equal(res.code, 0, res.stderr);
  const out = JSON.parse(res.stdout.trim());
  assert.equal(out.sent[0], 'start');
  assert.equal(out.sent.at(-1), 'end', 'end 必须发出');
  assert.ok(out.sent.length <= 3, `积压的 activity 应被丢弃而非全排在 end 前（实际发了 ${JSON.stringify(out.sent)}）`);
  assert.ok(out.elapsed < 800, `end 不应被 12 条积压 activity 拖成 2 秒（实际 ${out.elapsed}ms）`);
  assert.ok(out.hungElapsed < 500, `应用彻底卡住时 end 应按封顶超时退出（实际 ${out.hungElapsed}ms）`);
});

// 小问题 5：mcp.mjs recordSeen 在搬家期间不阻塞握手，记不上直接跳过
test('R5-小问题 5：mcp.mjs recordSeen 在搬家期间不等直接跳过，不阻塞 MCP 握手', async () => {
  const h = makeTempHome('pigeon-r5-m5-');
  try {
    fs.mkdirSync(h.defaultDir, { recursive: true });
    fs.writeFileSync(path.join(h.defaultDir, '.pigeon-moving.json'), JSON.stringify({
      version: 1, pid: process.pid, host: os.hostname(), token: 'tok-mcp',
      startedAt: Date.now(), updatedAt: Date.now(),
      from: h.defaultDir, to: path.join(h.home, 'dir-b'), phase: 'moving',
    }));
    const t0 = Date.now();
    const res = await runInline(`
      import { recordSeen } from ${JSON.stringify(mcpUrl)};
      recordSeen('codex', { at: Date.now(), name: 'Codex' });
      console.log('ok');
    `, { ...h.env, PIGEON_MOVE_WAIT_MS: '5000' });
    const elapsed = Date.now() - t0;
    assert.equal(res.code, 0, res.stderr);
    assert.ok(elapsed < 1000, `搬家期间 recordSeen 必须立刻跳过而非等 5 秒（实际 ${elapsed}ms）`);
    assert.equal(fs.existsSync(path.join(h.defaultDir, 'mcp-seen.json')), false, '搬家期间跳过写入');
  } finally { h.cleanup(); }
});

// 小问题 6：procStartTimeMs 使用 TZ=UTC 解析，进程运行期间系统/环境时区变化后结果仍完全一致
test('R5-小问题 6：procStartTimeMs 在进程启动后时区变化时解析结果仍与 UTC 完全一致', async () => {
  const res = await runInline(`
    import { procStartTimeMs } from ${JSON.stringify(commonUrl)};
    // 先在 America/Los_Angeles 下解析一次（缓存进程时区），再改 process.env.TZ 为 Asia/Tokyo
    const t1 = procStartTimeMs(${process.pid});
    process.env.TZ = 'Asia/Tokyo';
    const t2 = procStartTimeMs(${process.pid});
    console.log(JSON.stringify({ t1, t2 }));
  `, { ...process.env, TZ: 'America/Los_Angeles' });
  assert.equal(res.code, 0, res.stderr);
  const { t1, t2 } = JSON.parse(res.stdout.trim());
  assert.ok(t1 > 0, 'procStartTimeMs 应返回有效时间戳');
  assert.equal(t2, t1, `时区从 America/Los_Angeles 变为 Asia/Tokyo 后 procStartTimeMs 不应偏移（t1=${t1}, t2=${t2}）`);
});
