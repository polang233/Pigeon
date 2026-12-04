// pigeon agents …（添加、移除 agent）和 pigeon changes …（Pigeon 改过的文件：列出来、看对比、还原）。
// 应用的 /api/agents*、/api/changes* 调的也是这里，都带 --json。
import { list, plan, add, remove, probe, readSeen, migrate, syncAfterRestore } from './connect.mjs';
import { listChanges, showChange, restoreChange, lineDiff, hunks } from './ledger.mjs';
import { CATALOG, familyOf, canonId, isCustomId } from './catalog.mjs';
import { patchSettings } from './common.mjs';
import { mcpItems, legacyBackups } from './reset.mjs';
import { changesDir } from './ledger.mjs';
import fs from 'node:fs';

const out = (args, obj, text) => { if (args.json) console.log(JSON.stringify(obj)); else console.log(text()); return obj && obj.ok === false ? 1 : 0; };
const csv = v => (typeof v === 'string' && v.trim() ? v.split(',').map(s => s.trim()).filter(Boolean) : []);
const when = t => { const d = new Date(t); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const by = () => process.env.PIGEON_CHANGE_BY || 'cli';

function showDiff(before, after) {
  return hunks(lineDiff(before, after)).map(d => (d.t === '…' ? '  …' : `${d.t} ${d.s}`)).join('\n');
}

export async function agentsCmd(args) {
  const [sub, ...rest] = args._;
  const id = rest[0] || '';
  switch (sub) {
    case undefined: case 'list': {
      const r = await list();
      return out(args, r, () => {
        const lines = ['可以添加的 agent（* 已添加，· 本机检测到）：'];
        for (const a of r.agents) {
          const st = Object.entries(a.status).filter(([, s]) => s.kind !== 'manual').map(([p, s]) => `${p}:${s.error ? '读不了' : s.present ? '有 pigeon' : '没有'}`).join(' ');
          lines.push(`${a.added ? '*' : ' '}${a.detected ? '·' : ' '} ${a.id.padEnd(12)} ${a.name}${st ? '  ' + st : ''}${a.seen ? `  最近连上：${when(a.seen.at)}（${a.seen.clientName || '没报名字'}）` : ''}`);
        }
        for (const c of r.custom) lines.push(`*  ${c.id.padEnd(12)} ${c.name}（自己接的）`);
        lines.push('', '添加：pigeon agents add <id> [--places a,b] [--send ask|yes|no] [--read off|masked]   先看会改什么：pigeon agents plan <id>');
        return lines.join('\n');
      });
    }
    case 'plan': {
      if (!id) { console.error('用法：pigeon agents plan <id> [--places a,b] [--name 名字]'); return 64; }
      const r = plan(id, { places: csv(args.places), name: args.name });
      return out(args, r, () => {
        if (!r.ok) return r.error;
        const lines = [`添加 ${r.name || r.agent} 会做这些：`];
        for (const f of r.files) {
          if (f.error) { lines.push(`\n✗ ${f.file}：${f.error}`); continue; }
          lines.push(`\n${f.file}${f.exists ? '' : '（新建）'}${f.same ? '（已经是这样，不用改）' : ''}`);
          if (!f.same) lines.push(showDiff(f.before, f.after));
        }
        for (const m of r.manual) lines.push(`\n要你自己做：${m.label}${m.how ? '\n  ' + m.how : ''}${(m.commands || [m.command].filter(Boolean)).map(c => '\n  ' + c).join('')}${m.json ? '\n' + m.json : ''}`);
        return lines.join('\n');
      });
    }
    case 'add': {
      if (!id) { console.error('用法：pigeon agents add <id> [--places a,b] [--send ask|yes|no] [--read off|masked] [--name 名字]'); return 64; }
      const r = await add(id, { places: csv(args.places), name: args.name, send: args.send, read: args.read, by: by() });
      return out(args, r, () => (r.ok ? [`添加了 ${r.agent}。`, ...r.results.map(x => `${x.ok ? '✓' : '✗'} ${x.file}${x.ok ? (x.changed ? `（记在台账 ${x.change}）` : '（已经有了，没改）') : '：' + x.error}`), ...(r.manual || []).map(m => `还要你自己做：${m.label}`)].join('\n') : `没加上：${r.error}`));
    }
    case 'remove': {
      if (args.all) {
        // 设置 → 数据的清理：所有位置里 Pigeon 加的那一项都去掉（不管记没记成已添加）
        const rs = [];
        // --keep-added：不改设置（数据清理时设置随后整个删掉）；--drop-shell：去掉后只剩空壳的文件删掉
        for (const f of CATALOG) rs.push(await remove(f.id, { by: by(), keepAdded: !!args['keep-added'], dropShell: !!args['drop-shell'] }));
        const r = { ok: rs.every(x => x.ok), results: rs.flatMap(x => (x.results || []).map(y => ({ ...y, agent: x.agent }))) };
        return out(args, r, () => r.results.filter(x => x.changed || !x.ok).map(x => `${x.ok ? '✓ 去掉了' : '✗'} ${x.file}${x.ok ? '' : '：' + x.error}`).join('\n') || '哪里都没有 Pigeon 加的那一项');
      }
      if (!id) { console.error('用法：pigeon agents remove <id>|--all [--places a,b]'); return 64; }
      const r = await remove(id, { places: csv(args.places), by: by() });
      return out(args, r, () => [`移除了 ${r.agent}：只去掉了 Pigeon 加的那一项。`, ...(r.results || []).map(x => `${x.ok ? '✓' : '✗'} ${x.file}${x.ok ? (x.changed ? `（记在台账 ${x.change}）` : '（本来就没有）') : '：' + x.error}`)].join('\n'));
    }
    case 'test': {
      if (!id) { console.error('用法：pigeon agents test <id>'); return 64; }
      const cid = canonId(id) || (isCustomId(id) ? id : '');
      const r = await probe(cid || id), seen = readSeen()[cid] || null;
      const res = { ...r, agent: cid, seen };
      return out(args, res, () => [r.ok ? `✓ 入口脚本能用：${(r.tools || []).length} 个工具` : `✗ ${r.error}`,
        seen ? `最近一次 ${familyOf(cid)?.name || cid} 连上来：${when(seen.at)}，客户端是 ${seen.clientName || '没报名字'} ${seen.clientVersion || ''}` : '还没见它连上来过：在它里面新开一个对话，问一句“pigeon 有哪些工具”'].join('\n'));
    }
    case 'set': {
      // pigeon agents set <id> --send ask|yes|no --read off|masked
      const cid = canonId(id) || (isCustomId(id) ? id : '');
      if (!cid) { console.error('用法：pigeon agents set <id> [--send ask|yes|no] [--read off|masked]'); return 64; }
      const r = await patchSettings(s => { s.agents = s.agents || {}; const a = (s.agents[cid] = s.agents[cid] || {}); a.mcp = { ...(a.mcp || {}), ...(args.send ? { send: args.send } : {}), ...(args.read ? { read: args.read } : {}) }; });
      return out(args, r, () => (r.ok ? '改好了' : r.error));
    }
    case 'footprint': {
      // 设置 → 数据要的：别的应用的配置里 Pigeon 加的那一项、台账有几笔、旧备份在哪（不碰设置，应用可以同步调）
      let count = 0; try { count = fs.readdirSync(changesDir()).filter(n => n.endsWith('.json')).length; } catch {}
      const r = { ok: true, items: mcpItems(), changes: { dir: changesDir(), count }, backups: legacyBackups().filter(p => fs.existsSync(p)) };
      return out(args, r, () => JSON.stringify(r, null, 2));
    }
    case 'migrate': { const r = await migrate(); return out(args, r, () => (r.migrated ? `记成已添加：${r.added.join('、') || '（没有）'}` : '迁移过了')); }
    default:
      console.error('用法：pigeon agents [list|plan|add|remove|test|set] …'); return 64;
  }
}

export async function changesCmd(args) {
  const [sub, id] = args._;
  switch (sub) {
    case undefined: case 'list': {
      const r = listChanges({ limit: Number(args.n) || 200 });
      return out(args, { ok: true, changes: r }, () => (r.length ? r.map(e => `${e.id}  ${when(e.at)}  ${e.file}\n    ${e.why}${e.restoredBy ? '（已还原）' : e.now === 'changed' ? '（之后又改过）' : e.now === 'gone' ? '（文件没了）' : ''}`).join('\n') + '\n\n看对比：pigeon changes show <id>   还原：pigeon changes restore <id>' : 'Pigeon 还没改过别的应用的文件。'));
    }
    case 'show': {
      const e = showChange(id);
      if (!e) { console.error(`没有这一笔：${id || ''}`); return 1; }
      return out(args, { ok: true, ...e }, () => `${e.file}  ${when(e.at)}\n${e.why}\n\n改之前 → 改之后：\n${e.op === 'legacy' ? showDiff(e.beforeText, e.currentText) + '\n（旧备份：这里比的是备份和现在）' : showDiff(e.beforeText, e.afterText)}${e.now === 'changed' ? '\n\n这个文件在那之后又改过。还原时只撤 Pigeon 那一项。' : ''}`);
    }
    case 'restore': {
      const r = restoreChange(id, { force: !!args.force });
      if (r.ok) await syncAfterRestore(id);
      return out(args, r, () => (r.ok ? `✓ ${r.note}${r.entry ? `（这次还原也记了一笔：${r.entry.id}）` : ''}` : `✗ ${r.error}`));
    }
    default:
      console.error('用法：pigeon changes [list|show <id>|restore <id> [--force]]'); return 64;
  }
}
