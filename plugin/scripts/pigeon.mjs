#!/usr/bin/env node
// 由 core/src/pigeon.mts 生成，请勿直接修改。
// Pigeon（信鸽）：让 agent 互相发消息，跨工具，也跨电脑。这是唯一的命令入口。
// 送信的实现在 lib/post.mjs，Codex 派活（run）在 lib/run.mjs。
import { execFileSync } from 'node:child_process';
import { BOOL_FLAGS, parseArgs, recoverInterruptedMoveSync, dataDirState, sender, loadSettings, leadsFromSettings, dispatchPermission, delegationContext } from './lib/common.mjs';
import { familyOf } from './lib/catalog.mjs';
import { placeStatus, readSeen } from './lib/connect.mjs';
import { autoMigrateDefaultDir } from './lib/storage.mjs';
import { t } from './lib/i18n.mjs';
// 帮助是给人看的，跟着界面语言走（lib/i18n.mjs）；原文在 plugin/i18n/zh-Hans.json 的 cli.help
const HELP = () => t('cli.help');
const NO_DATADIR_CMDS = new Set([undefined, 'help', '--help', '-h', 'data', 'open', 'settings']);
// 在实际派活的终端里看署名和本机权限。只读，不尝试连接或替用户写配置。
async function whoami(args) {
    const { raw } = await loadSettings();
    const from = sender(), link = delegationContext(from), leads = leadsFromSettings(raw);
    const family = familyOf(from.agent);
    const places = (family?.places || []).filter(p => p.kind !== 'manual');
    const configured = places.filter(p => placeStatus(family, p).configured).map(p => p.id);
    const last = readSeen()[from.agent];
    const dispatch = dispatchPermission(from, raw);
    const info = {
        from, ...link, leads, dispatch,
        via: process.env.PIGEON_VIA_MCP === '1' ? 'mcp' : 'cli',
        mcp: { configured, lastHandshake: Number(last?.at) || null },
    };
    if (args.json)
        console.log(JSON.stringify(info));
    else {
        const name = id => familyOf(id)?.name || id;
        console.log(t('cli.whoami', { sender: name(from.agent), via: info.via.toUpperCase(),
            leads: leads.map(l => name(l.agent) + '@' + l.loft).join(', ') || '—',
            dispatch: t('cli.whoami.' + dispatch), places: configured.join(', ') || '—',
            seen: info.mcp.lastHandshake ? new Date(info.mcp.lastHandshake).toLocaleString() : '—' }));
    }
    return 0;
}
export async function main(argv) {
    const [cmd, ...rest] = argv;
    const args = parseArgs(rest, cmd === 'check' ? [...BOOL_FLAGS, 'ok'] : BOOL_FLAGS);
    // Windows 的 data 不能先自动搬家或恢复上一次搬家。
    if (cmd === 'data' && process.platform === 'win32')
        return (await import('./lib/reset.mjs')).dataCmd(args);
    if (cmd === 'whoami')
        return whoami(args);
    // 开头先试一次把旧默认目录 ~/.pigeon 迁到 ~/.config/pigeon（lib/storage.mjs 的 autoMigrateDefaultDir：设了 PIGEON_HOME、有活在路上等情况不迁，
    // 迁不了也不让命令失败，照旧用 ~/.pigeon，在标准错误里说一句）。这几种不试：正在放弃上次的搬家；pigeon data migrate-default 自己会迁并报告；
    // pigeon data --reset 马上要把东西都清掉，不先去动别人的配置。
    // 再试一次恢复锁，拿不到就跳过，不让 pigeon help 等命令卡 10 多秒；等待留给真正写数据目录的路径。
    const isAbandonMove = cmd === 'data' && args._[0] === 'move' && !!args.abandon;
    const isMigrateDefault = cmd === 'data' && args._[0] === 'migrate-default';
    const isReset = cmd === 'data' && !!args.reset;
    // 入口自测不触发目录迁移，也不恢复或重写上一次迁移记录。
    const selfTest = cmd === 'agents' && args._[0] === 'test';
    if (!selfTest && !isAbandonMove && !isMigrateDefault && !isReset) {
        try {
            await autoMigrateDefaultDir();
        }
        catch { }
    }
    if (!selfTest && !isAbandonMove) {
        recoverInterruptedMoveSync({ waitForLock: false });
    }
    if (!NO_DATADIR_CMDS.has(cmd)) {
        const st = dataDirState();
        if (st.unmounted) {
            if (args.json)
                console.log(JSON.stringify({ ok: false, code: 'volume_unmounted', volume: st.volume, dataDir: st.dir, error: st.error }));
            else
                console.error(st.error);
            return 1;
        }
    }
    // 首次列出接入时仅加载对应命令，避免先初始化派活、图片和 MCP 模块。
    switch (cmd) {
        case 'image-check': return (await import('./lib/image-trial.mjs')).imageTrial(args);
        case 'run': return (await import('./lib/run.mjs')).run(args);
        case 'outputs': return (await import('./lib/outputs.mjs')).outputsCmd(args);
        case 'settings': return (await import('./lib/run.mjs')).settingsCmd();
        case 'doctor': return (await import('./lib/run.mjs')).doctor();
        case 'data': return (await import('./lib/reset.mjs')).dataCmd(args);
        case 'agents': return (await import('./lib/agentscmd.mjs')).agentsCmd(args);
        case 'changes': return (await import('./lib/agentscmd.mjs')).changesCmd(args);
        case 'open':
            if (!args._[0]) {
                console.error(t('cli.usage.open'));
                return 64;
            }
            execFileSync('open', [`codex://threads/${args._[0]}`]);
            return 0;
        case 'lofts': return (await import('./lib/post.mjs')).loftsCmd(args);
        case 'send': return (await import('./lib/post.mjs')).sendCmd(args);
        case 'new': return (await import('./lib/post.mjs')).newCmd(args);
        case 'verify': return (await import('./lib/post.mjs')).verifyCmd(args);
        case 'wait': return (await import('./lib/post.mjs')).waitCmd(args);
        case 'read': return (await import('./lib/post.mjs')).readCmd(args);
        case 'check': return (await import('./lib/task-review.mjs')).checkCmd(args);
        case 'fetch': return (await import('./lib/post.mjs')).fetchCmd(args);
        case 'stop': return (await import('./lib/control.mjs')).stopCmd(args);
        case 'resend': return (await import('./lib/control.mjs')).resendCmd(args);
        case 'log': return (await import('./lib/post.mjs')).logCmd(args);
        case 'trail': return (await import('./lib/post.mjs')).trailCmd(args);
        case 'relay': return (await import('./lib/post.mjs')).relayCmd(args);
        case 'models': return (await import('./lib/post.mjs')).modelsCmd(args);
        case 'mcp': return (await import('./mcp.mjs')).startStdioServer(rest);
        case 'device': return (await import('./lib/devicecmd.mjs')).deviceCmd(args);
        case '_device': return (await import('./lib/devicecmd.mjs')).deviceAPI();
        case '_remote-send': return (await import('./lib/devicecmd.mjs')).remoteSendCmd();
        case '_remote-ready':
            console.log(JSON.stringify(await (await import('./lib/remote-serve.mjs')).describeReceiver()));
            return 0;
        case '_remote': return (await import('./lib/remote-serve.mjs')).serve();
        case '_remote-run': return (await import('./lib/remote-serve.mjs')).runInbound();
        case '_watch': return (await import('./lib/post.mjs')).watch(args._[0]);
        // 顺手收没人管了的 run：命令被 SIGKILL 之类来不及收拾的，停掉它起的 Codex 进程组、记成已停止
        case '_reap':
            try {
                (await import('./lib/run.mjs')).liveRuns();
            }
            catch { }
            return (await import('./lib/post.mjs')).reapCmd();
        case undefined:
        case 'help':
        case '--help':
        case '-h':
            console.log(HELP());
            return 0;
        default:
            console.log(HELP());
            return 64;
    }
}
// 先等标准输出、标准错误写完再退出：输出接到管道时是异步写的，直接 process.exit 会把 64 KB 以后的截掉（--json 变成半截）
const code = await main(process.argv.slice(2));
await Promise.all([process.stdout, process.stderr].map(s => new Promise(r => s.write('', r))));
process.exit(code);
