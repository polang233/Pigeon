// 由 core/src/lib/agentscmd.mts 生成，请勿直接修改。
// pigeon agents …（添加、移除 agent）和 pigeon changes …（Pigeon 改过的文件：列出来、看对比、还原）。
// 应用的 /api/agents*、/api/changes* 调的也是这里，都带 --json。
import { acpReceiveOnly, GROK_ACP_PLACE } from './acp-agents.mjs';
import { list, plan, add, remove, probe, readSeen, migrate, syncAfterRestore, cleanPrefs } from './connect.mjs';
import { listChanges, showChange, restoreChange, lineDiff, hunks } from './ledger.mjs';
import { CATALOG, familyOf, canonId, isCustomId } from './catalog.mjs';
import { parseArgs, patchSettings, readSettingsFile, isEntryScript } from './common.mjs';
import { storageSnapshot, transportOf, fmtSize } from './storage.mjs';
import { mcpItems, legacyBackups } from './reset.mjs';
import { changesDir } from './ledger.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { claudeCodeError } from './claude.mjs';
import { catText, t } from './i18n.mjs';
const out = (args, obj, text) => { if (args.json)
    console.log(JSON.stringify(obj));
else
    console.log(text()); return obj && obj.ok === false ? 1 : 0; };
const csv = v => (typeof v === 'string' && v.trim() ? v.split(',').map(s => s.trim()).filter(Boolean) : []);
const when = at => { const d = new Date(at); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const by = () => process.env.PIGEON_CHANGE_BY || 'cli';
const loginLabel = a => a?.login ? t('agents.login.label') + ' ' + t(`agents.login.${a.login}`) : '';
const claudeLabel = status => claudeCodeError(status) || t('cli.claude.ok');
const configLabel = s => t(s.error ? 'cli.agents.list.unreadable' : s.configured ? 'cli.agents.list.present'
    : s.disabled ? 'cli.agents.list.disabled' : s.present ? 'cli.agents.list.invalid' : 'cli.agents.list.absent');
function showDiff(before, after) {
    return hunks(lineDiff(before, after)).map(d => (d.t === '…' ? '  …' : `${d.t} ${d.s}`)).join('\n');
}
function keepLabel(it) {
    // 派活产出的天数可以是 -1（永久）或 0（复制进项目后就删）
    if (it.keep === 'days' && it.keepDays < 0)
        return t('conn.storage.keep.forever');
    if (it.keep === 'days' && it.keepDays === 0)
        return t('cli.outputs.keepNone');
    if (it.keep === 'days')
        return t('conn.storage.keep.days', { n: it.keepDays });
    if (it.keep === 'entries')
        return t('conn.storage.keep.entries', { n: it.maxEntries });
    if (it.keep === 'forever')
        return t('conn.storage.keep.forever');
    return t('conn.storage.keep.tmp');
}
function formatStorageLines(st, { includeImages = true } = {}) {
    const lines = [t('cli.data.storageMeta', { dataDir: st.dataDirDisplay, keepDays: st.keepDays, tmpDir: st.tmpDirDisplay }) + (st.envOverride ? ' ' + t('cli.data.storageEnv') : '')];
    for (const it of st.items) {
        if (it.id === 'images' && !includeImages)
            continue;
        const title = t(`conn.storage.item.${it.id}`);
        const what = t(`conn.storage.item.${it.id}.what`);
        const sz = it.files ? fmtSize(it.size) : t('conn.storage.empty');
        lines.push(`  - ${title} (${it.display})  ${sz}  ${keepLabel(it)}  — ${what}`);
    }
    return lines;
}
async function showAgent(rawId, args) {
    const cid = canonId(rawId) || (isCustomId(rawId) ? rawId : '');
    if (!cid) {
        console.error(t('cli.agents.usage'));
        return 64;
    }
    const r = await list();
    const item = r.agents.find(a => a.id === cid) || r.custom.find(c => c.id === cid) || null;
    const raw = readSettingsFile().raw || {};
    const isLead = r.leads.some(l => l.agent === cid && l.loft === 'local');
    const tr = transportOf(cid, raw);
    const storage = storageSnapshot(raw);
    const name = item?.name || familyOf(cid)?.name || cid;
    const obj = { ok: true, agent: cid, name, added: !!item?.added, detected: !!item?.detected, isLead, transport: tr, storage,
        ...(item?.claudeCode ? { claudeCode: item.claudeCode } : {}),
        ...(item?.login ? { login: item.login } : {}), ...(item?.acp ? { acp: item.acp } : {}), status: item?.status || {}, seen: item?.seen || null };
    return out(args, obj, () => {
        const statusParts = [t(obj.added ? 'cli.agents.show.added' : 'cli.agents.show.notAdded')];
        if (isLead)
            statusParts.push(t('cli.agents.show.lead'));
        if (item?.claudeCode)
            statusParts.push(claudeLabel(item.claudeCode));
        if (item?.login)
            statusParts.push(loginLabel(item));
        if (item?.acp)
            statusParts.push(t(!item.acp.enabled ? 'cli.acp.disabled' : item.acp.available ? 'cli.acp.available' : 'cli.acp.missing', { command: item.acp.command }));
        for (const [p, s] of Object.entries(obj.status))
            if (s.kind !== 'manual')
                statusParts.push(`${p}: ${configLabel(s)}`);
        if (obj.seen)
            statusParts.push(t('cli.agents.list.seen', { when: when(obj.seen.at), client: obj.seen.clientName || t('cli.agents.noClientName') }));
        const lines = [
            t('cli.agents.show.header', { name, id: cid }),
            t('cli.agents.show.status', { status: statusParts.join(t('common.listSep')) }),
            '',
            `${t('conn.how.title')}：`,
            `  ${t('conn.how.outLabel')}：${tr.outbound}`,
            `  ${t('conn.how.inLabel')}：${tr.inbound}`,
        ];
        if (tr.configs.length)
            lines.push(`  ${t('cli.agents.show.configs', { list: tr.configs.join(t('common.listSep')) })}`);
        lines.push('', `${t('conn.storage.files')}：`, ...formatStorageLines(storage, { includeImages: cid === 'codex' }));
        return lines.join('\n');
    });
}
export async function agentsCmd(args) {
    const [sub, ...rest] = args._;
    const id = rest[0] || '';
    switch (sub) {
        case undefined:
        case 'list': {
            const r = await list();
            return out(args, r, () => {
                const lines = [t('cli.agents.list.header')];
                for (const a of r.agents) {
                    const st = loginLabel(a) || Object.entries(a.status).filter(([, s]) => s.kind !== 'manual').map(([p, s]) => `${p}:${configLabel(s)}`).join(' ');
                    const detail = [st, a.receiverError, a.claudeCode && claudeLabel(a.claudeCode)].filter(Boolean).join('  ');
                    lines.push(`${a.added ? '*' : ' '}${a.detected ? '·' : ' '} ${a.id.padEnd(12)} ${a.name}${detail ? '  ' + detail : ''}${a.seen ? '  ' + t('cli.agents.list.seen', { when: when(a.seen.at), client: a.seen.clientName || t('cli.agents.noClientName') }) : ''}`);
                }
                for (const c of r.custom)
                    lines.push(`*  ${c.id.padEnd(12)} ${t('cli.agents.list.custom', { name: c.name })}`);
                lines.push('', t('cli.agents.list.hint'));
                return lines.join('\n');
            });
        }
        case 'plan': {
            if (!id) {
                console.error(t('cli.agents.usage.plan'));
                return 64;
            }
            const r = plan(id, { places: csv(args.places), name: args.name });
            return out(args, r, () => {
                if (!r.ok)
                    return r.error;
                const lines = [t('cli.agents.plan.header', { name: r.name || r.agent })];
                if (r.agent === 'minimax')
                    lines.push(t('agents.minimax.blurb'));
                for (const f of r.files) {
                    if (f.error) {
                        lines.push(`\n✗ ${t('cli.agents.fileError', { file: f.file, error: f.error })}`);
                        continue;
                    }
                    lines.push(`\n${f.file}${f.exists ? '' : t('cli.agents.plan.new')}${f.same ? t('cli.agents.plan.same') : ''}`);
                    if (!f.same)
                        lines.push(showDiff(f.before, f.after));
                }
                for (const m of r.manual)
                    lines.push(m.id === 'cli' ? `\n${m.label}\n  ${m.how}` : `\n${t('cli.agents.plan.manual', { label: m.label })}${m.how ? '\n  ' + m.how : ''}${(m.commands || [m.command].filter(Boolean)).map(c => '\n  ' + c).join('')}${m.json ? '\n' + m.json : ''}`);
                return lines.join('\n');
            });
        }
        case 'add': {
            if (!id) {
                console.error(t('cli.agents.usage.add'));
                return 64;
            }
            const r = await add(id, { places: csv(args.places), name: args.name, send: args.send, read: args.read, by: by(), preview: args.preview });
            if (r.code === 'invalid_preview') {
                out(args, r, () => r.error);
                return 64;
            }
            return out(args, r, () => (r.ok ? [t('cli.agents.add.done', { name: r.agent }), ...r.results.map(x => (x.ok ? `✓ ${x.file}${x.changed ? t('cli.agents.logged', { id: x.change }) : t('cli.agents.add.already')}` : `✗ ${t('cli.agents.fileError', { file: x.file, error: x.error })}`)), ...(r.manual || []).map(m => m.id === 'cli' ? t('cli.claude.enabled') : t('cli.agents.add.manual', { label: m.label }))].join('\n') : t('cli.agents.add.failed', { error: r.error })));
        }
        case 'remove': {
            if (args.all) {
                // 设置 → 数据的清理：所有位置里 Pigeon 加的那一项都去掉（不管记没记成已添加）
                const rs = [];
                // --keep-added：不改设置（数据清理时设置随后整个删掉）；--drop-shell：去掉后只剩空壳的文件删掉
                for (const f of CATALOG)
                    rs.push(await remove(f.id, { by: by(), keepAdded: !!args['keep-added'], dropShell: !!args['drop-shell'] }));
                const r = { ok: rs.every(x => x.ok), results: rs.flatMap(x => (x.results || []).map(y => ({ ...y, agent: x.agent }))) };
                return out(args, r, () => r.results.filter(x => x.changed || !x.ok).map(x => (x.ok ? `✓ ${t('cli.agents.remove.stripped', { file: x.file })}` : `✗ ${t('cli.agents.fileError', { file: x.file, error: x.error })}`)).join('\n') || t('cli.agents.remove.nowhere'));
            }
            if (!id) {
                console.error(t('cli.agents.usage.remove'));
                return 64;
            }
            const r = await remove(id, { places: csv(args.places), by: by() });
            return out(args, r, () => (r.agent ? [t('cli.agents.remove.done', { name: r.agent }), ...(r.results || []).map(x => (x.ok ? `✓ ${x.file}${x.changed ? t('cli.agents.logged', { id: x.change }) : t('cli.agents.remove.absent')}` : `✗ ${t('cli.agents.fileError', { file: x.file, error: x.error })}`))].join('\n') : `✗ ${r.error}`));
        }
        case 'test': {
            if (!id) {
                console.error(t('cli.agents.usage.test'));
                return 64;
            }
            const cid = canonId(id) || (isCustomId(id) ? id : '');
            if (cid === 'minimax')
                return out(args, { ok: false, agent: cid, error: t('conn.how.minimax.out') }, () => t('conn.how.minimax.out'));
            const places = csv(args.places);
            if (args.place)
                places.push(args.place);
            const multiPlace = cid === 'copilot' || cid === 'cline';
            if (multiPlace && (places.length > 1 || places.some(key => !familyOf(cid).places.some(p => p.id === key))))
                return out(args, { ok: false, error: t('cli.agents.err.place') }, () => t('cli.agents.err.place'));
            if (cid === 'claude' && places.includes('cli')) {
                const r = await probe(cid, 'cli');
                return out(args, { ...r, agent: cid }, () => r.ok ? t('cli.claude.ok') : r.error);
            }
            const grok = places.includes(GROK_ACP_PLACE);
            if (grok && cid !== 'cursor')
                return out(args, { ok: false, error: t('cli.agents.err.place') }, () => t('cli.agents.err.place'));
            if (grok || acpReceiveOnly(cid) || places.includes('acp')) {
                const r = await probe(cid, grok ? GROK_ACP_PLACE : 'acp');
                return out(args, { ...r, agent: cid }, () => r.ok ? [
                    t(r.sessionReady ? 'agents.acp.sessionReady' : 'cli.acp.ok'),
                    r.agentCapabilities.loadSession === true
                        ? catText('agents.acp.loadDeclared', 'agent 声明支持加载会话（session/load）。')
                        : catText('agents.acp.loadAbsent', 'agent 未声明支持加载会话（session/load）。'),
                    catText('agents.acp.singleTurn', '未验证本机续聊。当前版本的 Pigeon 仅支持 ACP 单轮对话。'),
                ].join('\n') : r.error);
            }
            const place = multiPlace ? places[0] || '' : '';
            const r = await probe(cid || id, place), last = readSeen()[cid];
            const seen = last && (!place || last.place === place) ? last : null;
            const res = { ...r, agent: cid, seen };
            return out(args, res, () => [r.ok ? `✓ ${t('cli.agents.test.ok', { n: (r.tools || []).length })}` : `✗ ${r.error}`,
                seen ? t('cli.agents.test.seen', { name: familyOf(cid)?.name || cid, when: when(seen.at), client: `${seen.clientName || t('cli.agents.noClientName')} ${seen.clientVersion || ''}`.trim() }) : t('cli.agents.test.never')].join('\n'));
        }
        case 'set': {
            // pigeon agents set <id> --send ask|yes|no --read off|masked
            const cid = canonId(id) || (isCustomId(id) ? id : '');
            const prefs = cleanPrefs(args);
            if (!cid || (args.send !== undefined && prefs.send === undefined) || (args.read !== undefined && prefs.read === undefined)) {
                console.error(t('cli.agents.usage.set'));
                return 64;
            }
            if (cid === 'minimax')
                return out(args, { ok: false, agent: cid, error: t('conn.how.minimax.out') }, () => t('conn.how.minimax.out'));
            if (acpReceiveOnly(cid))
                return out(args, { ok: false, agent: cid, error: t('cli.acp.receiveOnly') }, () => t('cli.acp.receiveOnly'));
            const r = await patchSettings(s => {
                s.agents = s.agents || {};
                const a = s.agents[cid] ||= {};
                a.mcp = { ...a.mcp, ...prefs };
            });
            return out(args, r, () => (r.ok ? t('cli.agents.set.done') : r.error));
        }
        case 'footprint': {
            // 设置 → 数据要的：别的应用的配置里 Pigeon 加的那一项、台账有几笔、旧备份在哪（不碰设置，应用可以同步调）
            let count = 0;
            try {
                count = fs.readdirSync(changesDir()).filter(n => n.endsWith('.json')).length;
            }
            catch { }
            const r = { ok: true, items: mcpItems(), changes: { dir: changesDir(), count }, backups: legacyBackups().filter(p => fs.existsSync(p)) };
            return out(args, r, () => JSON.stringify(r, null, 2));
        }
        case 'show':
            return showAgent(id, args);
        case 'migrate': {
            const r = await migrate();
            return out(args, r, () => (r.migrated ? t('cli.agents.migrate.done', { list: r.added.join(t('common.listSep')) || t('cli.agents.migrate.none') }) : t('cli.agents.migrate.already')));
        }
        default:
            if (sub && (canonId(sub) || isCustomId(sub)))
                return showAgent(sub, args);
            console.error(t('cli.agents.usage'));
            return 64;
    }
}
export async function changesCmd(args) {
    const [sub, id] = args._;
    switch (sub) {
        case undefined:
        case 'list': {
            const r = listChanges({ limit: Number(args.n) || 200 });
            const tag = e => (e.restoredBy ? t('cli.changes.tag.restored') : e.now === 'changed' ? t('cli.changes.tag.changed') : e.now === 'gone' ? t('cli.changes.tag.gone') : '');
            return out(args, { ok: true, changes: r }, () => (r.length ? r.map(e => `${e.id}  ${when(e.at)}  ${e.file}\n    ${e.why}${tag(e)}`).join('\n') + '\n\n' + t('cli.changes.list.hint') : t('cli.changes.list.empty')));
        }
        case 'show': {
            const e = showChange(id);
            if (!e) {
                console.error(t('cli.changes.notFound', { id: id || '' }));
                return 1;
            }
            return out(args, { ok: true, ...e }, () => `${e.file}  ${when(e.at)}\n${e.why}\n\n${t('cli.changes.show.diff')}\n${e.op === 'legacy' ? showDiff(e.beforeText, e.currentText) + '\n' + t('cli.changes.show.legacy') : showDiff(e.beforeText, e.afterText)}${e.now === 'changed' ? '\n\n' + t('cli.changes.show.changed') : ''}`);
        }
        case 'restore': {
            const r = restoreChange(id, { force: !!args.force });
            if (r.ok)
                await syncAfterRestore(id);
            return out(args, r, () => (r.ok ? `✓ ${r.note}${r.entry ? t('cli.changes.restore.logged', { id: r.entry.id }) : ''}` : `✗ ${r.error}`));
        }
        default:
            console.error(t('cli.changes.usage'));
            return 64;
    }
}
// 应用的预览和携带预览的写入直接走这里，跳过 CLI 启动时可能改客户端配置的旧目录迁移。
if (path.basename(process.argv[1] || '') === 'agentscmd.mjs' && isEntryScript(import.meta.url)) {
    process.exitCode = await agentsCmd(parseArgs(process.argv.slice(2)));
}
