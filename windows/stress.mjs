// 几个进程同时改、同时读同一份 JSON，数一数各种报错。windows/test.mjs 会跑一小段。
// 用法：node windows/stress.mjs [毫秒]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const self = fileURLToPath(import.meta.url);
const repo = path.join(path.dirname(self), '..');
const load = base => import(pathToFileURL(path.join(base, 'plugin/scripts/lib/common.mjs')));

export async function stress(ms, dir, base = repo) {
  const { writeJsonAtomic, readJson } = await load(base);
  const file = path.join(dir, 'stress.json');
  writeJsonAtomic(file, { n: 0 });
  const run = role => new Promise((resolve, reject) => {
    const child = fork(self, [role, file, String(ms), base]);
    let result;
    child.once('message', m => { result = m; });
    child.once('error', reject);
    child.once('exit', code => result ? resolve(result) : reject(new Error(`${role} 退出码 ${code}`)));
  });
  const got = await Promise.all(['write', 'write', 'write', 'read', 'read', 'read'].map(run));
  const errors = {};
  let writes = 0, reads = 0;
  for (const g of got) {
    writes += g.writes; reads += g.reads;
    for (const [k, v] of Object.entries(g.errors)) errors[k] = (errors[k] || 0) + v;
  }
  return { writes, reads, saved: readJson(file, {}).n, errors };
}

const [, , role, file, ms, from] = process.argv;
if (process.send && ['write', 'read'].includes(role)) {
  const { writeJsonAtomic, readJson, readJsonStrict, withLock } = await load(from);
  const errors = {}, end = Date.now() + Number(ms);
  const fail = (what, e) => { const k = `${what} ${e?.code || ''} ${e?.syscall || e?.message || ''}`.trim(); errors[k] = (errors[k] || 0) + 1; };
  let writes = 0, reads = 0;
  while (Date.now() < end) {
    if (role === 'write') {
      let wrote = false;
      try {
        await withLock(file, () => {
          const r = readJsonStrict(file);
          if (!r.ok) throw Object.assign(new Error('锁里读不到：' + r.error), {});
          writeJsonAtomic(file, { n: r.data.n + 1, pad: 'x'.repeat(20000) });
          wrote = true;
        });
      } catch (e) { fail(wrote ? '解锁' : '保存', e); }
      if (wrote) writes++;
      await new Promise(r => setTimeout(r, 1));
    } else {
      reads++;
      try { if (typeof JSON.parse(fs.readFileSync(file, 'utf8')).n !== 'number') throw new Error('内容不对'); } catch (e) { fail('直接读', e); }
      if (!readJson(file, null)) fail('readJson 读成空');
      await new Promise(r => setImmediate(r));
    }
  }
  process.send({ writes, reads, errors }, () => process.disconnect());
} else if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(self)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pigeon-stress-'));
  try { console.log(JSON.stringify(await stress(Number(role) || 3000, dir))); }
  finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }); }
}
