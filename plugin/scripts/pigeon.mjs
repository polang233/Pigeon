#!/usr/bin/env node
// Pigeon（信鸽）：让 agent 互相发消息，跨工具，也跨电脑。这是唯一的命令入口。
// 送信的实现在 lib/post.mjs，Codex 派活（run）在 lib/run.mjs。
import { execFileSync } from 'node:child_process';
import { parseArgs, recoverInterruptedMoveSync, dataDirState } from './lib/common.mjs';
import { autoMigrateDefaultDir } from './lib/storage.mjs';
import { run, settingsCmd, doctor } from './lib/run.mjs';
import { outputsCmd } from './lib/outputs.mjs';
import { sendCmd, newCmd, waitCmd, readCmd, fetchCmd, logCmd, loftsCmd, relayCmd, modelsCmd, trailCmd, watch, reapCmd } from './lib/post.mjs';
import { startStdioServer } from './mcp.mjs';
import { dataCmd } from './lib/reset.mjs';
import { agentsCmd, changesCmd } from './lib/agentscmd.mjs';
import { t } from './lib/i18n.mjs';

// 帮助是给人看的，跟着界面语言走（lib/i18n.mjs）；原文在 plugin/i18n/zh-Hans.json 的 cli.help
const HELP = () => t('cli.help');
const NO_DATADIR_CMDS = new Set([undefined, 'help', '--help', '-h', 'data', 'open', 'settings']);

export async function main(argv) {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);
  // 开头先试一次把旧默认目录 ~/.pigeon 迁到 ~/.config/pigeon（lib/storage.mjs 的 autoMigrateDefaultDir：设了 PIGEON_HOME、有活在路上等情况不迁，
  // 迁不了也不让命令失败，照旧用 ~/.pigeon，在标准错误里说一句）。这几种不试：正在放弃上次的搬家；pigeon data migrate-default 自己会迁并报告；
  // pigeon data --reset 马上要把东西都清掉，不先去动别人的配置。
  // 再试一次恢复锁，拿不到就跳过，不让 pigeon help 等命令卡 10 多秒；等待留给真正写数据目录的路径。
  const isAbandonMove = cmd === 'data' && args._[0] === 'move' && !!args.abandon;
  const isMigrateDefault = cmd === 'data' && args._[0] === 'migrate-default';
  const isReset = cmd === 'data' && !!args.reset;
  if (!isAbandonMove && !isMigrateDefault && !isReset) {
    try { await autoMigrateDefaultDir(); } catch {}
  }
  if (!isAbandonMove) {
    recoverInterruptedMoveSync({ waitForLock: false });
  }
  if (!NO_DATADIR_CMDS.has(cmd)) {
    const st = dataDirState();
    if (st.unmounted) {
      if (args.json) console.log(JSON.stringify({ ok: false, code: 'volume_unmounted', volume: st.volume, dataDir: st.dir, error: st.error }));
      else console.error(st.error);
      return 1;
    }
  }
  switch (cmd) {
    case 'run': return run(args);
    case 'outputs': return outputsCmd(args);
    case 'settings': return settingsCmd();
    case 'doctor': return doctor();
    case 'data': return dataCmd(args);
    case 'agents': return agentsCmd(args);
    case 'changes': return changesCmd(args);
    case 'open':
      if (!args._[0]) { console.error(t('cli.usage.open')); return 64; }
      execFileSync('open', [`codex://threads/${args._[0]}`]);
      return 0;
    case 'lofts': return loftsCmd(args);
    case 'send': return sendCmd(args);
    case 'new': return newCmd(args);
    case 'wait': return waitCmd(args);
    case 'read': return readCmd(args);
    case 'fetch': return fetchCmd(args);
    case 'log': return logCmd(args);
    case 'trail': return trailCmd(args);
    case 'relay': return relayCmd(args);
    case 'models': return modelsCmd(args);
    case 'mcp': return startStdioServer(rest);
    case '_watch': return watch(args._[0]);
    case '_reap': return reapCmd();
    case undefined: case 'help': case '--help': case '-h':
      console.log(HELP()); return 0;
    default:
      console.log(HELP()); return 64;
  }
}

// 先等标准输出、标准错误写完再退出：输出接到管道时是异步写的，直接 process.exit 会把 64 KB 以后的截掉（--json 变成半截）
const code = await main(process.argv.slice(2));
await Promise.all([process.stdout, process.stderr].map(s => new Promise(r => s.write('', r))));
process.exit(code);
