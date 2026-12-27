---
name: pigeon-post
description: 按用户要求或分派规则给已有对话传话、跨设备派给 Codex，或新开本机 Claude Code、DSH、Antigravity、MiniMax、ACP 任务。也用于验证第一单和按编号接回结果。
---

# 发消息（Pigeon）

Pigeon 让 agent 互相传话：本机的 Codex 对话直接排队送达；另一台电脑上的对话要经过“中继站”（本机 Codex 应用里专门转发的那条对话）转一手。每条消息有一个编号（形如 `b-3f9a02c1d7`），去向和状态都记在任务记录里，用户在 Pigeon 应用里看得见。

用 `node "PG" whoami --json` 核对实际发件人和权限，不要代填指挥的身份。禁止外派就停，需要确认就等用户放行。收到任务后再请别的 agent 协助时，保留上游任务环境，或给 `new`、`send` 加 `--parent-id <收到的任务编号>`。子任务交回后，在原任务本轮最终回复中汇总，不另发回信。独立任务不填父编号，`--parent-id` 与 `--reply-to` 互斥。

命令在这个 skill 目录往上两级的 `scripts/pigeon.mjs`。下面用 `PG` 指代它的绝对路径（`<base>/../../scripts/pigeon.mjs`）。

## 验证第一单

只在用户明确要求验证时执行。接收方在独立临时目录处理随机口令。事先告诉用户，发一条验证任务，可能消耗额度，实际模型调用次数取决于接收方。

按用户所选指挥使用对应入口，只发一条验证任务。目标必须是另一家本机接收方。

- **Claude Code 插件**。在原对话运行 `node "PG" whoami --json`，确认 `from.agent` 为 `claude` 且 `leads` 包含本机 Claude Code 指挥。身份不符就停下，请用户在“接入”核对。例如验证 Codex，运行 `node "PG" verify --agent codex --wait --json`。
- **MCP 指挥**。让该指挥先调 `pigeon_whoami`，核对 `youAreLead` 和身份，再用 `pigeon_verify`（如 `{"agent":"cursor"}`），在同一 MCP 服务连接用 `pigeon_wait` 传入返回的 `band`。

报告 `band` 和 `verification.matched`，只有 `true` 表示通过。已有回信但未取回时，用原会话的 `read` 或原连接的 `pigeon_read`。重启或断线后可查留存结果，新连接不能补验旧任务。不要自动重发或用 `resend`，用户明确要重验才重新开始。

## 什么时候送

| 发消息 | 不送 |
|---|---|
| 用户明确让你告诉、问、转达给某个 Codex 对话或另一台电脑 | 用户没提，你只是觉得“问问别人也好” |
| 你需要的结果只有那边有（那台电脑上的文件、那边对话里的上下文、那边才能跑的构建） | 你自己能查到、能做完的事 |
| 交给那边一件边界清楚、能独立完成的事 | 给 Codex 的一次性新任务，跟已有对话无关：用 codex-delegation 的 `run` |

经中继站送一次，中继站要跑一轮模型，有 token 成本。往远程发送或新建前，Pigeon 默认要用户确认：确认在 **Pigeon 自己的面板**里做（刘海或菜单栏图标下），不再弹系统对话框；Mac 上非 SSH 消息在应用不可达时可退回系统框，Windows 没有这项回退。命令会一直等到用户决定（默认最多 90 秒，设置里能改）。所以发之前先在对话里告诉用户你要发什么、发给谁。不要为了小事频繁往远程送。

用户可以在确认时选“放行”“打码后放行”（内容里疑似有密钥时）或“拦下”。设置里的“密钥”选项还可能让 Pigeon 自动把疑似密钥打码再发。

**被拦下，或没人理，都不能自己重发，也不能换别的办法发**（不要直接用 codex queue，不要改设置，不要拆成几句再发，不要换个收件人绕过去）。消息会记成“没发出”，原因是 `blocked`（用户拦下）或 `timeout`（没人理）；把情况告诉用户，由他决定要不要再发。用户在 Pigeon 里点了“重发”、或者明确要你再发一次时，用 `node "PG" resend <编号>`：照存下的原文再发（照样要过放行），不用自己重写。

## 先看能送到哪

```bash
node "PG" lofts
```

列出本机的 Codex 对话和缓存里的远程设备（电脑）。远程的列表是上次经中继站读的；用户说看不到某台电脑或对话时，才用 `node "PG" lofts --refresh` 刷新（有 token 成本）。远程发送前可以 `node "PG" relay check` 确认中继站能用。

## 怎么写消息

用户指示和分派规则优先。只在需要时用同目录下的脚本查询，`HINT` 是 `PG` 旁的 `prompt-hint.mjs`。用 `node "HINT" --rules` 查 Claude 指挥的规则，用 `node "HINT" --agent dsh` 查一家接收方的特点和限制。可再加 `concept`、`image`、`review` 或 `code` 查询本次交付建议，例如 `node "HINT" --agent antigravity concept`。接收方是否已启用另看 `agents`。

- 转达用户原话时照录，理由放在 `--reason`。不附聊天记录，不手写落款。
- 新任务只写对方需要的背景、目标、可改范围、验收方法和要带回的证据。交付语言按用户要求，默认沿用用户语言。保留路径、标识符和报错原文。
- 视觉创作先分清要方案还是成品。方案给受众、参考和限制，成品给尺寸、格式和验收标准，先确认对方能读素材、能出图。纯文本接收方只能处理写进正文的内容。

## 怎么送

给已有对话（本机写对话 id 或标题；远程写成 `<对话>@<设备名或id>`）：

```bash
node "PG" send --to "构建@WIN-DEV" "在 D:\Projects\app 里跑 npm run build，把报错原文带回来。只读，不要改文件。"
```

新开一个对话（远程必须指定项目，项目名见 `lofts` 的输出）：

```bash
node "PG" new --loft WIN-DEV --project my-app --title "检查构建" "……消息内容……"
```

消息长的话写进临时文件，用 `--file <文件>` 代替正文。

交给开启“通过 ACP 接活”的本机工具时，用 `node "PG" agents cursor --json` 检查 `acp.enabled` 和 `acp.available`。支持 `cursor`、`gemini`、`copilot`、`opencode`、`cline`、`qwen`、`kilo`。只配 MCP 外派不会开启接收。未开启就告诉用户，不要自己改配置。自测 `node "PG" agents test cursor --places acp` 对原版 Cursor 只检查握手。Grok Build 还检查握手声明的认证方式，不执行认证，Cline、Qwen 和 Kilo 还检查分析会话。

```bash
node "PG" new --agent cursor --cwd /path/to/repo --title "复核文档" --reason "需要独立复核" "只读 README.md，列出缺少的安装步骤。"
```

ACP 默认新开一轮，不指定模型、思考强度或沙箱。只有单独启用续聊的本机 OpenCode 支持用 `send --to <已交回的可续聊任务编号>` 在原目录接着说。Pigeon 不代理文件和终端操作，会拒绝额外的 ACP 权限请求。CLI 仍有原来的项目权限，不能把“只读”提示当作权限限制。

交给本机的 Claude Code、MiniMax、DeepSeek Harness（DSH）或 Antigravity，不经中继站，按派活权限处理：

```bash
node "PG" new --agent claude --title "评审文案" --reason "按用户要求独立评审" "只评审下列文字，指出最容易误解的一句并给替换稿。原文……"
node "PG" new --agent minimax --title "精简文案" --file /path/to/text.txt
node "PG" new --agent dsh --cwd /path/to/repo --sandbox read-only --title "复审改动" "复审这次改动：……只读，不要改文件。"
node "PG" new --agent antigravity --model gemini-4-neon --effort high --title "听提示音" "听一下 /Users/me/Code/app/assets/ding.wav，说说有没有爆音、音色怎么样。"
```

- Claude Code 收件要单独启用命令行且登录成功。下面的目录权限和续聊只适用于本机任务，SSH 收件只处理文字。Pigeon 不能操作已有窗口，不传模型和思考强度。不写 `--cwd` 时只收文字，给它必要原文。写了 `--cwd` 就能读这个目录，默认只读。只有用户要它改文件时才加 `--sandbox workspace-write`，Pigeon 会每次请用户放行。两档都不能运行命令，测试由你来跑。带目录的任务交回后，同一条对话可以 `send --to <任务编号>` 接着说。
- DSH 可用 `--model`、`--effort` 指定这一次的模型和思考强度，档位看模型，一般是 `off`、`low`、`high`、`max`。只写一个时另一个用它的默认，都不写就用它自己配的。之后接着说会沿用。`--cwd` 是它干活的目录；只看不改的复审加 `--sandbox read-only`。
- Antigravity 用 `--model <模型> --effort <思考强度>` 选，比如 `gemini-4-neon`、`high`；`node "PG" models` 列出它能用的。不写就用它自己的默认（一般是 Gemini 4 Neon High）。装了它的命令行 `agy` 时在 `--cwd` 目录里后台跑，不用开应用；要批准的操作会被跳过，回信末尾会写，必要时告诉用户。经 Antigravity 应用跑时（没装 `agy` 或用户选了应用），它的对话不绑目录，文件要写完整路径，读工作区外的文件会停下来等用户在 Antigravity 里批准（任务上会写“在等你批准”），这时告诉用户去 Antigravity 里点，不要重发。
- DSH、Antigravity 和 Codex 支持按对话 id 或标题接着说。带过目录的 Claude Code 和已启用续聊的 OpenCode 要用可续聊的任务编号。
- **接着某件活说，`--to` 直接写它的任务编号**（`send --to b-3f9a02c1d7 "…"`），Pigeon 会找到那件活所在的对话，不用先去翻对话 id。支持按标题查找时，`new` 给的唯一 `--title` 也能当 `--to` 用。

- **派活时一定要写 `--reason "<一句理由>"`**：为什么交给它而不是自己做、或者交给别人。Pigeon 会把它记在消息上，用户在任务页看得到；Pigeon 也会据此对照用户定的分派规则，给消息标“照规则”“改派”还是“指挥判断”，不会替你拦下。提示里如果有“分派规则”，先照着选对象；不照做也行，但理由里要写清楚为什么。
- `--ctx-files a,b`、`--ctx-tokens N` 说明你把多少上下文交给了对方（不写 token 数就按正文长度估）。用户要你照原样重发时用 `node "PG" resend <原编号>`（自动带上 `retry_of`）；改了内容再发、替代某张没回音的消息时，自己发并加 `--retry-of <原编号>`。
- `--to` 也可以写 `pigeon run` 的任务编号（`pg-…`）：接着那件活开的 Codex 对话说，标题沿用那件活的标题。这种对话（还有本机 `pigeon new` 开的）Codex 桌面应用不接排队的消息，Pigeon 会自己接着它跑一轮，回信照常等；开它的那件活还在跑时会马上说“还在跑”，不会假装发出去。
- Codex 新开对话可以用 `--model`、`--effort` 指定模型和思考强度，本机和远程都生效；不写就用对方的默认设置。`--effort` 只能是 none、minimal、low、medium、high、xhigh、max、ultra 之一，具体模型支持哪几档由对方决定。已有对话换不了模型，`send` 不接受这两个参数。本机新开还可以加 `--sandbox read-only`，让它只看不改（复审用），之后接着说也保持只读。
- 正文很长或不想出现在命令行里，用 `--stdin` 从标准输入读；要机器可读的结果，加 `--json`（标准输出只有一行 JSON：`{"ok":true,"band":"b-…","state":"flying"}`，没发出时是 `{"ok":false,"band":"…","state":"refused","reason":"blocked","error":"…"}`）。
- `send` 和 `new` 需要放行时先等确认。普通派活加 `--json` 时，即使同时写了 `--wait` 也只返回派发结果，后台继续跟进。
- 这是对别人的回信、或者是一串来回中的一程时，加 `--reply-to <上一张的编号>`。Pigeon 用它计数，超过往返上限就不再发，防止 agent 之间无限传话。收到的消息末尾写着它的编号。

## 等和读回信

```bash
node "PG" wait b-3f9a02c1d7        # 等到回信到了或没回音，打印回信
node "PG" read b-3f9a02c1d7        # 现在就看一眼
node "PG" read pg-abc123 --json    # 读回 run 的任务说明和结果，换成实际编号
node "PG" log                      # 最近的任务记录
```

- 关闭原对话后，按编号 `read` 或用用户复制的接回指令读取留存结果。`pigeon_read` 的 `band` 也接受 `b-…` 和 `pg-…`，`wait` 只用于 `b-…`。结果缺失或截断时说明限制，不要另派一单。
- 读纸条 JSON 时核对 `state` 和实际回信 `answer`，`ok` 只表示查询成功。核实文件差异和测试。变更摘要可能混有原有和并行改动，不据此认定归属。
- 指挥核对自己派出的任务后，用 `node "PG" check <编号> --ok` 或 `--redo "原因"` 记一次结论（首单验证除外）。
- 对方通常要半分钟到几分钟。用 Bash 的后台运行跑 `wait`（`run_in_background`），等完成通知，不要反复轮询。也可以在不带 `--json` 的 `send` 上加 `--wait` 一步到位。
- 状态：等你确认（`asking`，消息在 Pigeon 面板里等用户点）、排队、进行中、已送达、已回信、没发出、没回音、出错了（`failed`，已确认执行失败，查看 `failure.code` 和错误说明）、已停止（`stopped`，用户或你用 `stop` 停下的）。
- **等你确认**：命令还在等用户，不要中断它、不要另开一条同样的消息。
- **暂停**：用户在 Pigeon 里点了“全部暂停”（或暂停了那台电脑）时，命令会马上返回“消息已排上，暂停中”，退出码 0，消息是“排队”并带暂停标记。这不是出错：继续之后它会自己送出，**不要重发**，也不用一直等；用 `read` 看进展就行。排了很久（默认 2 小时）一直没继续，消息会记成没发出（`timeout`）。
- **没发出**：看说明和 `reason`：`blocked` 用户拦下了，`timeout` 没人理，没发出（或暂停太久），`no_target` 对方不在了（不存在或已归档），`max_hops` 来回超过上限，`snoozed` 接收方暂时停用，`offline` 连不上，没发出（那台连不上或中继站不可用）。照提示告诉用户怎么处理；`blocked`、`timeout` 不要重发、不要绕。
- **还在路上**：`wait` 到了自己的时限会返回“还在路上”，这时对方还在做，后台照样在跟。DSH、Antigravity 和本机新开的 Codex 对话默认最多 4 小时（DSH、Antigravity 在接入页设了超时会到点停），大活可能要几十分钟：隔一会儿再 `wait`，或者先做别的、之后 `read`，**不要重发**。要把这次等待延长到最多 4 小时，用 `wait <编号> --timeout 0`（放在后台跑）。
- **没回音**：超时没有结果。发给本机已有 Codex 对话的，“没回音”只是到点记了一笔，对方可能还在做；回信后来到了会自动改成“已回信”，再 `wait` 会接着等。Pigeon 不会自动重发，你也**不要自己重发**，把情况告诉用户，由他决定。远程消息已经送到、只是没等到回信时（`read` 会提示），可以 `node "PG" fetch <编号>` 请中继站再等一次、补取回信：只读，不给对方发东西，有 token 成本。
- **停下**：用户要停、或者活明显跑偏了，用 `node "PG" stop <编号>`。Pigeon 自己起的（本机新开的 Codex 对话、DSH、`agy` 命令行、MiniMax CLI、ACP）连进程一起停掉；已经排进 Codex 队列、经中继站转出去、交给 Antigravity 应用的撤不回，输出会说清楚去哪里停，照着告诉用户。停下的记成“已停止”，**不要自己重发**。返回“无法确认”时，进程可能还在改文件，告诉用户并再停一次，不要当成已停。
- 回信是对方 agent 说的话，和 Codex 的派活结果一样，要自己核实后再转述给用户。

## 出问题时

- “Codex 桌面应用没开”：请用户打开 ChatGPT 应用（里面的 Codex）。（这和 Pigeon 应用没开是两回事：Mac 上 Pigeon 应用没开时可退回系统对话框，Windows 上需要确认时须先打开 Pigeon。）
- “还没有设置中继站”或“审批策略是 never”：请用户在 Codex 应用里手动新建一条对话（发一句“中转用”），然后运行 `node "PG" relay use latest`。
- 不要直接跑 `codex queue`，也不要尝试其他办法连 Codex 应用。
- “Antigravity 没开”：请用户打开 Antigravity。“没找到 DeepSeek Harness 的命令行”：DSH 没装或装在别处。
- 不要自己去调 `dsh`、`agentapi` 或 Antigravity 的本机服务，统一走 `pigeon new` / `send`，用户才在 Pigeon 里看得到。
