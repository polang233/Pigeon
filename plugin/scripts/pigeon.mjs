#!/usr/bin/env node
// Pigeon（信鸽）：让 agent 互相发消息，跨工具，也跨电脑。这是唯一的命令入口。
// 送信的实现在 lib/post.mjs，Codex 派活（run）在 lib/run.mjs。
import { execFileSync } from 'node:child_process';
import { parseArgs } from './lib/common.mjs';
import { run, settingsCmd, doctor } from './lib/run.mjs';
import { sendCmd, newCmd, waitCmd, readCmd, fetchCmd, logCmd, loftsCmd, relayCmd, modelsCmd, trailCmd, watch, reapCmd } from './lib/post.mjs';
import { startStdioServer } from './mcp.mjs';
import { dataCmd } from './lib/reset.mjs';
import { agentsCmd, changesCmd } from './lib/agentscmd.mjs';

const HELP = `Pigeon（信鸽）：让 agent 互相发消息，跨工具，也跨电脑。

送信：
  pigeon lofts [--refresh] [-n 15]        列出能到达的设备和上面的对话（--refresh 经中继站重读远程，有 token 成本）
  pigeon send --to <对话> "<话>"          给已有对话发一条消息；远程对话写成 <对话>@<设备名或id>
       [--reply-to <编号>] [--wait] [--file <消息文件> | --stdin]
       [--reason "<为什么交给它>"] [--retry-of <编号>] [--ctx-files a,b] [--ctx-tokens 1200] [--json]
  pigeon new --loft <设备> [--project <项目>] --title "<标题>" "<话>"   新开一个对话
       [--model <模型>] [--effort <思考强度>]   指定新对话的模型和思考强度（比如 --model gpt-6-luna --effort high），
                                              不写就用对方的默认设置；已有对话换不了，只能新开
       以及 send 的 --reason --retry-of --ctx-* --stdin --json
  pigeon new --agent dsh|antigravity [--cwd <目录>] --title "<标题>" "<话>"   在这台 Mac 上新开 DeepSeek Harness 或 Antigravity 的对话
       DSH：用它自己配的模型；--sandbox read-only 只读（复审用），不写能改工作目录
       Antigravity：--model <模型> --effort <思考强度>（比如 gemini-4-neon、high；pigeon models 列出能用的）；
         装了 agy 命令行时在 --cwd 目录里后台跑，不用开应用；走应用时对话不绑目录，文件写完整路径且应用要开着
  pigeon models [antigravity] [--json]   Antigravity 能用的模型
       给它们已有的对话接着说，照样用 pigeon send --to <对话id或标题>
  pigeon wait <编号> [--timeout 分钟]     等到回信到了或没回音，打印回信
  pigeon read <编号>                      读回信
  pigeon fetch <编号> [--wait-min 分钟]   远程消息送到了但没回音（没等到回信）时，请中继站再等一次、补取回信（只读）
  pigeon log [-n 20] [--json]             最近的任务记录
  pigeon trail <编号> [--json]            接活的 agent 一步步做了什么（读了什么、跑了什么、改了哪些文件）
  pigeon relay [use <对话id|latest> [--host <主机>] | list | check]   查看、设置或检查中继站；--host 只给那台远程设备换
  pigeon relay archive|unarchive|delete <对话id>   归档、恢复、删除用过的中继站对话

把活交给 Codex：
  pigeon run --kind image|code|review|general --title "标题" [--cwd 目录] --brief-file 任务说明.md [--temp|--keep] [--reason "<为什么交给它>"]
  pigeon run --kind review -- 直接写任务说明
  pigeon mcp [--client <agent> --place <位置>]   以统一 MCP 服务（stdio JSON-RPC）运行；--client 是哪一家（codex、cursor、gemini……）

接入 agent（改别的应用的配置都记在台账里，能看对比、能还原）：
  pigeon agents [list]                    能添加的 agent、哪些已添加、最近一次连上来是什么时候
  pigeon agents plan <id> [--places a,b]  先看添加会改哪个文件、加哪几行（不写）
  pigeon agents add <id> [--places a,b] [--send ask|yes|no] [--read off|masked]   添加：只往它的配置里加 Pigeon 那一项
  pigeon agents remove <id> | --all       移除：只去掉 Pigeon 加的那一项
  pigeon agents test <id>                 试一下：入口脚本能不能用、它最近一次连上来的时间和客户端名
  pigeon agents set <id> [--send …] [--read …]   它能不能派活（先问我 / 直接派 / 不行）、能不能读别家的对话（关 / 打码后能读）
  pigeon changes [list]                   Pigeon 改过的文件，一笔一行
  pigeon changes show <id>                这一笔改之前和改之后的对比
  pigeon changes restore <id> [--force]   还原到改之前；文件后来又改过时只撤掉 Pigeon 那一项
  pigeon settings   看当前设置
  pigeon doctor     检查 Codex 能不能用
  pigeon data [--json]   列出 Pigeon 在这台 Mac 上留下的文件和改动
  pigeon data --reset --yes [--claude-plugin] [--dev-leftover]   清理（应用开着时交给应用清，清完它退出）
  pigeon open <对话id>   在 Codex 应用里打开对话`;

export async function main(argv) {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);
  switch (cmd) {
    case 'run': return run(args);
    case 'settings': return settingsCmd();
    case 'doctor': return doctor();
    case 'data': return dataCmd(args);
    case 'agents': return agentsCmd(args);
    case 'changes': return changesCmd(args);
    case 'open':
      if (!args._[0]) { console.error('用法：pigeon open <对话id>'); return 64; }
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
      console.log(HELP); return 0;
    default:
      console.log(HELP); return 64;
  }
}

// 先等标准输出、标准错误写完再退出：输出接到管道时是异步写的，直接 process.exit 会把 64 KB 以后的截掉（--json 变成半截）
const code = await main(process.argv.slice(2));
await Promise.all([process.stdout, process.stderr].map(s => new Promise(r => s.write('', r))));
process.exit(code);
