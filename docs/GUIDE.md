# Pigeon 使用说明

[README](../README.md) 讲的是 Pigeon 是什么、怎么装。这一页是细节：每样功能现在做到哪、命令行怎么用、跨电脑怎么设、有哪些限制。开发者内容（从源码构建、测试、目录）在 [DEVELOPMENT.md](DEVELOPMENT.md)。

> 本页随源码更新。使用发布版时，请对照[更新记录](../CHANGELOG.md)。第一次使用先[选择指挥和接收方](#选择本机指挥和接收方)，再[验证第一单](#验证第一单)。

## 能做什么

- **发消息**：从选好的指挥给已有的 Codex 对话发一条消息，或新开一个对话；等它做完，读回信。本机的 DeepSeek Harness 和 Antigravity 也能这样收活（见下文"DeepSeek Harness 和 Antigravity"）。也可以你自己在应用里派活（刘海面板的快速派活），这时发件人记为"你"。
- **跨电脑**。通过 [SSH](#跨电脑ssh-派活) 给另一台电脑上的接收方派新任务。要接着远程 Codex 对话说，用[中继站](#跨电脑设置中继站)。
- **看任务记录**：每条消息有编号（`band`，形如 `b-3f9a02c1d7`），应用里列出从谁到谁、状态、用时和预览。
- **提醒**：消息已回信、没发出或没回音时发系统通知；菜单栏的数字是等你处理的事。
- **派活**：用 `pigeon run` 把生图、审查、写代码这类一次性的活交给 Codex，过程会实时显示在应用里。
- **分派规则**决定哪类活交给谁。Claude Code 插件命中关键词时提醒指挥。MCP 指挥按需读取规则。每条可选“建议”或“照做”，派活时记录理由。
- **跟踪任务**。指挥台默认展示多位指挥和可接活的 Agent。点头像或任务查看分支、状态、工作目录和回信。详见[使用指挥台和频道](#使用指挥台和频道)。
- **全部暂停** 会让新任务先排队。继续时重新检查发件方与收件方的权限。权限撤销或需要新的放行时，任务会被拦下，核对后才能重发。

## Pigeon 和 magpie 可以一起用

Pigeon 跟踪一件任务从发出到交回的过程。在频道里你能看到谁把活交给了谁、哪些分支还没回信、哪里要放行。

[magpie 的工具库](https://usemagpie.ai/docs/library)也提供本机 Mailbox，供不同 agent 留言和等回复。Pigeon 可以直接读取本机 magpie 提供的模型、分组和[额度](https://usemagpie.ai/docs/quota)，不需要另外安装桥接插件。模型可用和某个客户端能接活是两件事。

## 选择接入方式

[接入表](../README.md#接入各家-agent)列出了每家工具能做什么。发件和收件分别开启。

- 指挥：本机的 Claude Code，也可以是任何在接入页“添加”过、能往外派活的 agent（经统一 MCP 收发、读回信）；可以同时选好几个，一个都不选时由你在 Pigeon 里直接派。
- 跨设备发送前，在 Pigeon 自己的面板里确认。经统一 MCP 接入、又不是指挥的 agent 往外派活（本机的也算）时，默认也先排进这一队等你放行（"转派"，每家可以在它的“设置”里改成直接派或不行）；"拆活前问你"还没做。
- 客户端可通过 MCP 往外派活。Copilot CLI 和 VS Code 分别配置，前者使用 `~/.copilot/mcp-config.json` 或 `COPILOT_HOME` 指定的目录，后者使用 VS Code 的 `mcp.json`。OpenCode 目前只接活。

## 看懂演示画面

下面的截图使用示例数据。按[网页预览说明](../web/README.md#怎么看)可以在浏览器里操作。

**指挥台**。任务概况在标题旁边，底部切换设备。点头像后，右侧按任务显示完整交接路径。

<img src="images/stage.png" width="900" alt="两位指挥与本机接收方、远程设备，以及右侧并行任务路径">

图中 Claude Code 和 Codex 都是指挥。Claude Code 请 Codex 优化首次接入体验，Codex 再把设计与文案检查分给 Antigravity 和 DeepSeek Harness。右侧可以看到其中一方已交回，另一方还在进行。普通 Agent 经 MCP 转派时默认先问你。

**展开另一台电脑，以及那台自己的一页。** 远程设备默认收成一张卡片，展开后能看到那台上的几个 agent；那台的 Claude Code、Cursor 是经那台的 Codex 带起来的。翻到那台自己的一页，指挥那台收成卡片放在最左边，等你确认的跨设备消息停在那一段线上。

这两个画面在演示页里点远程设备卡片就能看到。

中继站只转发给远程 Codex。图里由远程 Codex 带起其他 agent 的流程是设想。要派给其他工具，请用 [SSH](#跨电脑ssh-派活)。

**频道：按对话看所有往来。** 你开的一条对话一个频道，它派出去的、接活方再转派的都在里面，跨工具、跨电脑、跨目录也一样；跨设备的消息就地放行或拦下；在输入框里 @ 谁就派给谁，不 @ 时需要指挥本身能接活。

<img src="images/channels.png" width="800" alt="频道时间线和派活输入框，右侧为频道列表">

当前版本的频道列在右侧，可调整宽度或收起。列表默认按项目分组，点列表顶上的文件夹图标改为按最近动静排列。你在对话频道里派的活留在这个频道。在目录频道里派的活和认不出发起对话的记录按目录归类，用文件夹图标标出。Cursor 和 DeepSeek Harness 经 MCP 派活时不提供会话号，也按目录归类。成员从标题栏打开。工作目录按实际收发端点记录。不带目录的 Claude Code 文字任务只按频道名归档，在独立空目录中执行。

**刘海面板。** 方向键选中待确认的任务，回车放行，删除键拦下。快速派活时可选择本机或远程接收方。

<p>
<img src="images/notch-approve.png" width="420" alt="刘海演示：等你处理的两件事，转派和跨设备">
<img src="images/notch-compose.png" width="420" alt="刘海演示：快速派活，选 agent、模型和思考强度">
</p>

按 `⌥ 空格` 呼出或收起面板。新开本机对话可以选项目目录。跨设备发送、需要放行的转派和让 Claude Code 改文件的请求都会在这里等你确认。

**分派规则和接入。** 规则页把"哪类活交给谁"画成一张图，额度不够时改派给谁、发之前要不要问你，都能按条设；下面能试一句话看它走哪条规则。接入页列出添加过的 agent：每家怎么接进来，每台设备上用什么模型、开没开；“添加 agent”先给你看会改哪个文件、加哪几行。下面是 Pigeon 改过的文件和协作的规矩。

<img src="images/rules.png" width="800" alt="分派规则演示：指挥连到七条规则，再连到各个 agent，旁边是额度">

<img src="images/connect.png" width="800" alt="接入页演示：顶上是“添加 agent”和选指挥，每个添加过的 agent 一张卡片，写着它怎么接进来，下面每台设备一行">

在“接入 → 用量”可以分开看三类数字。

- **本机已用 token**。按今天或近七个自然日汇总。Claude Code、Codex、Gemini CLI 来自本机用量记录。反重力只计本机 Pigeon 经 agy 派活并成功回信的任务，按回执总量计算。没有明确输出量时，“只算输出”不含该项。
- **Pigeon 任务量**。按当前任务列表统计各家发出和收到的任务。圆环按 agent 分，点圆环或上面的按钮在“收到”和“发出”之间切换。回信不另算一次派单。
- **订阅余量与余额**。反重力在打开接入页时自动读一次，也可以点“刷新额度”。它使用 `agy usage --json` 读取 Gemini 组和 Claude / GPT 共用组各自的五小时、每周余量和重置时间。本机没有 agy、但 Magpie 里有反重力的额度时，显示 Magpie 的数字并注明来源。Gemini CLI 单独统计。本机 Magpie 提供已缓存的订阅卡。没有数据会标明缺失，不按零处理。

在“设置 → Magpie”里可以关闭它。默认只查询本机服务、模型和订阅。单独授权文字顾问后也需要逐次确认问题。关闭集成会清除网页快照、停止查询、取消后续提问权限，已发出的请求无法撤回。客户端登录和反重力额度读取不受影响。

**远程设备的设置。** 远程设备卡片右上角的设置按钮里：往这台发经过哪条中继对话、它用什么模型、上一轮读了多少上下文，太长了提醒你换；用过的中继对话能换回去、归档、删除。下面那台 Codex 的模型面板里能自己填那台上自定义的模型名。

<img src="images/relay.png" width="800" alt="接入页演示：远程设备的设置，中继对话太长的提醒、用过的两条">

中继对话的模型和思考强度只能在 Codex 里改，要换新的也得你在 Codex 里建（Pigeon 自己建的对话拿不到往别的电脑发消息的工具）。接入页填过的远程自定义模型名也已同步到刘海快速派活。

## 消息的状态

| 状态 | 界面上叫 | 含义 |
|---|---|---|
| `asking` | 等你确认 | 跨设备发送、转派或 Claude Code 改文件，在等你放行或拦下 |
| `queued` | 排队 | 已经排进队列，对方还没接；暂停中排着的也是这个状态，带 `paused` |
| `flying` | 进行中 | 正在送：对方已接手，或中继站正在转发 |
| `delivered` | 已送达 | 对方开始处理 |
| `home` | 已回信 | Pigeon 收到回信，原指挥可能还没取回，验收结论另记 |
| `refused` | 没发出 | 查看拦截原因，例如未放行、入口不可用或接收方暂时停用 |
| `lost` | 没回音 | 结果还不确定，对方可能仍在执行。先查原编号 |
| `failed` | 出错了 | 已确认失败。先看任务详情里的原因和处理建议 |
| `stopped` | 已停止 | Pigeon 停止跟进，已交给外部队列的任务可能仍在执行 |

停止后查不到进程停没停时，界面显示“无法确认”，可以再点一次停止。

接口中的 `reason` 和 `failure.code` 见[状态表](CONTRACT.md#消息的状态)。

## 安装和第一次派活

以下步骤适用于 macOS。Windows x64 预览版的依赖、安装、选择目录和卸载方式见 [Windows 说明](WINDOWS.md)。

首次启动时，接入页会区分正在检测、未发现客户端和读取失败。扫描较慢时可以先浏览其他频道。刷新失败时显示上次成功读取的列表，点「重新检测」再核对。

### 要先有的

- **macOS 14 或更新。** 安装包里是通用二进制（Apple 芯片和 Intel），Intel 的 Mac 上还没实测过。
- **Node.js 22.15 或更新**（读压缩过的对话记录要这么新）：到 [nodejs.org](https://nodejs.org) 下 LTS 安装包，或者 `brew install node`。插件的命令和 hook 都靠它跑；没装时 hook 不会报错，只是不起作用，所以没装或太旧时，接入页的检查清单和指挥台顶上都会提醒。
- **两家本机工具**。选一家能往外派活的当指挥，另一家能接活的收信，分别完成登录。无需同时安装 Claude Code 和 Codex。
- 可以从[发布页](https://github.com/polang233/Pigeon/releases/latest)下载安装包，或[从源码构建](DEVELOPMENT.md#从源码构建)。

### 装应用

安装包还没有经过 Apple 公证（这个项目没有 Apple 开发者账号），所以第一次打开时 macOS 会拦一下。照下面做一次，以后就和别的应用一样双击打开。dmg 里附了一份中英双语的说明（`打不开时看这里 Read Me First.rtf`，双击就能看）。

1. 双击下载好的 `Pigeon-<版本>.dmg`，弹出的窗口里左边是 Pigeon、右边是“应用程序”文件夹，中间有箭头。照箭头把 Pigeon 拖到“应用程序”上，松手。
2. 双击窗口里的“应用程序”，在里面找到 Pigeon，双击打开。
3. 弹出提示说 Apple 无法验证“Pigeon”（或者说“未打开”）。点 **完成**，不要点“移到废纸篓”。
4. 点屏幕左上角的苹果图标，选 **系统设置…**，左边点 **隐私与安全性**，右边往下翻到“安全性”。那里写着“已阻止‘Pigeon’以保护 Mac”，点旁边的 **仍要打开**。没看到这一行的话，回到第 2 步再双击打开一次 Pigeon，再来看。
5. 又弹出一个提示，点 **仍要打开**，输入开机密码（或者按指纹）。Pigeon 就打开了，以后直接双击就行。
6. 在访达左边栏“位置”下面点 Pigeon 旁边的推出按钮（⏏），把安装包推出。

macOS 15 起，右键“打开”已经不能绕过这个提示，要走上面第 4、5 步。

如果直接在 dmg 窗口里双击打开了 Pigeon，它会弹框提醒先放进“应用程序”；点“放进应用程序”，它会自己拷过去、从那里重新打开，并推出安装包。

### 更新应用

打开 **设置 → 关于** 检查稳定版，或点击侧栏的可更新提示。有新版本时，启动提示会带上第一条更新内容。关于页最多列出五条，也可以打开发布页看完整说明。Mac 版装在可写的固定位置时，点 **更新并重启**，就能看到下载和安装进度。有任务在执行时会等它们做完，可以取消等待。新版启动后会提示一次。如果无法启动，Pigeon 会恢复并打开旧版。失败时可重试或去发布页。启动时自动检查可以关闭，每次安装都要用户点击。Windows 版可检查更新和打开发布页。

Pigeon 会核对 GitHub 给的 SHA-256、应用标识、版本和代码签名。有 TeamIdentifier 的现有应用还要求新包的 TeamIdentifier 相同。公开包是 ad-hoc 签名、未公证，SHA-256 只能确认与 GitHub 上的附件一致。应用内更新不需要公证，也不用再点“仍要打开”。1.2.0 及更早的版本会停在“系统拦下了未公证的新版”，要从发布页手动装一次，之后才能在应用里更新。若正从 DMG 或临时位置运行，也可从发布页取得安装包，按上面的安装步骤和 [Apple 的安全说明](https://support.apple.com/zh-cn/102445)处理。

如果 Claude Code 里用户范围的 Pigeon 插件比随应用附带的版本旧，关于页会显示 **更新插件**。点击后由 Claude Code 更新，完成后请重启 Claude Code。

已经被拦过一次之后再运行，可能会报 `Operation not permitted`（系统的“App 管理”保护），那就走[安装步骤](#装应用)中的第 4、5 步。

### 选择本机指挥和接收方

首次打开可跟随引导，也可以到 **接入 → 连接检查清单**。新装没有默认指挥，检测到某家工具或在迁移时把它列为“已添加”，都不会自动选它当指挥。只配置这次要用的两家，按提示完成后点“重新检查”。

1. **选指挥。** 以 Codex 为例，如果它已经出现在“已添加”里，点“选指挥”旁的“为 Codex 配置 MCP…”。尚未添加时，点“添加 agent”选择 Codex。核对配置预览并确认，再选 Codex 当指挥。在客户端启用 Pigeon，按提示重开客户端或新开对话。用 Claude Code 当指挥时才需要[装插件](#接入-claude-code)。Claude 桌面应用的 MCP 是另一个入口。
2. **选不同的本机接收方。** 例如点“让 Cursor 通过 ACP 接活…”，或添加 Cursor 并只勾选“通过 ACP 接活”，按[下表](#通过-acp-接活)检查命令。选 Codex 接活时请先登录；选 Antigravity 验证时需要 `agy` 命令行；MiniMax CLI 未登录时运行 `mmx auth login`。
3. **检查所选的一对。** 选了多个指挥时，在清单里指定本次用谁。Codex 事件回调是可选项。只想自己在频道里派活也可以不选指挥，这样无法验证指挥取回回信。

### 验证第一单

在“验证第一单”复制提示，贴到**所选指挥的新对话**。Pigeon 不会代发。验证把随机口令交给接收方，使用独立的临时工作目录，不需要项目文件。临时目录不限制命令行本身已有的权限。

**发一条验证任务，可能消耗额度，实际模型调用次数取决于接收方。** 有些 ACP 接收方还会调用模型生成会话标题。

**以 Codex 指挥、Cursor 接活为例。** 建议用可交互的 Codex 应用，看到 MCP 请求时核对工具和参数，逐次允许。Pigeon 的派活权限与客户端的工具审批分开。即使 Pigeon 允许指挥直接派活，无交互的 `codex exec` 遇到需要人审批的 MCP 请求也会拒绝。保留全局审批设置即可。

| 在同一 MCP 服务连接上依次调用 | 参数 | 核对 |
|---|---|---|
| `pigeon_whoami` | `{}` | `you.agent` 是 `codex`，`youAreLead` 为 `true`，入口和预期一致 |
| `pigeon_verify` | `{"agent":"cursor"}` | 记下返回的 `band` |
| `pigeon_wait` | `{"band":"b-3f9a02c1d7"}` | 换成上一步的实际编号。只有 `verification.matched` 为 `true` 才通过 |

**用 Claude Code 插件指挥、Codex 接活**时，让 Claude Code 在同一个带会话编号的对话里依次运行下面两条，脚本路径以清单为准。先确认 `from.agent` 为 `claude`，且 `leads` 包含该本机指挥。普通终端不能代替它验证。

```bash
node "/Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs" whoami --json
node "/Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs" verify --agent codex --wait
```

**卡在哪一步？** 清单依次显示“身份确认 → 发出 → 收到回信 → 指挥取回”。暂停或等放行时处理原任务。等候超时可继续等原编号；已有回信时让原连接用 `pigeon_read` 传同一个 `band`（CLI 在原会话用 `read <编号>`）。自测、握手、普通派活和打开任务详情都不算通过。

应用重启后仍可按编号读留存的回信。若 MCP 服务已重连，即使仍在同一聊天窗口，新连接也不能替旧连接完成验证。先查原任务，**不要自动重发**。确实要验证新连接时，展开“原来的对话或连接已关闭？”或“重新验证这条连接”，明确发起新验证，可能再次消耗额度。

### 不用了，或者想从头再来

**设置 → 数据** 列出 Pigeon 在这台 Mac 上留下的全部文件和改动（哪些会删、哪些只去掉 Pigeon 加的那一段、哪些不动、哪些要你自己处理），确认后一键清理并退出。应用打不开时用命令行，先列清单，加 `--reset --yes` 才真删：

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs data
```

复制进项目的生图、Claude Code 里装着的插件不会被动（Pigeon 自己留的那份产出在数据目录里，会一起清掉）；插件要卸的话，在 Claude Code 里用 `/plugin`，或者跑 `claude plugin uninstall pigeon@pigeon` 和 `claude plugin marketplace remove pigeon`。

## Pigeon 配置助手

从 1.0 起，「频道」顶部固定了 Pigeon。它不占用项目频道。默认先在本机判断意图、读取接入状态，给出可以预览和取消的操作。

**让 Claude 规划，把生图交给 Codex**

1. 在「频道 → Pigeon」点生图示例，或输入“让 Claude 遇到生图任务时交给 Codex”。先看 Node、Claude Code 插件、指挥身份、Codex 接收和规则命中情况。插件已安装但尚未回报时，打开新的 Claude Code 会话再检查。
2. 按提示补缺项。改指挥、添加 MCP、启用 ACP 或保存生图规则前，都可以查看将做的改动并取消。已有分派规则优先，遇到冲突去「分派规则」核对。助手只撤销自己添加且未经你改动的那条规则。
3. 先试算分派。英文短语可以加半角双引号，如 `"generate an image"`，这样单独出现 `generate` 不会触发这条规则。再用面板里的首单提示在实际的 Claude Code 里验证。试算不派活，握手只验证入口，口令回信只证明交接通了。要确认出图，还要在支持图像工具的 Codex 里真正完成一张图并打开产物。模型额度、工具权限和用户放行仍然有效。
4. 要检查实际产物，在 Mac 端点「生成试画指令」，复制给安装了当前插件的 Claude Code 指挥。未发送的指令十分钟失效，也可点「作废指令」。这一步只准备编号。Claude Code 执行后会消耗两端的模型额度。
5. 在助手中点「检查图片」。Pigeon 重新读取这次任务的收件箱，解码静态图片并显示尺寸。核对内容和画质后再人工验收。试画不复制文件到项目，也不使用另行计费的图像 API。没有图片时先看任务记录，避免重复计费。

**让反重力或 Gemini CLI 交给 Codex**

在助手输入“从反重力派代码给 Codex”，也可切换成 Gemini CLI。先接入发件人的 MCP，确认 Codex 已安装并登录。普通发件人可保留“先问我”。复制验证指令到发件客户端，确认 Pigeon 工具可用，再回 Pigeon 放行。只有同一连接取回正确口令，才算这条路径通过。普通发件验证不会授予指挥权限，也不占用指挥的首单记录。

客户端自己的工具权限独立生效。反重力无界面模式不能弹窗，默认需要确认的 MCP 调用可能被拒绝。Gemini CLI 需要在可信目录里加载 MCP。先在接入详情展开权限说明，核对具体工具。真正开工还需要 `pigeon_new`，日常用不到的权限可留在询问状态。

**想听另一个模型的建议**

顾问默认关闭。Claude Code 使用自己的默认模型，MiniMax 可指定模型。也可从已经连接的本机 Magpie 中选择具体模型。选择 Magpie 时需单独允许顾问功能，每次提问先核对端口、模型、问题和状态项。只发送这一轮文字，服务商可能收费。Pigeon 不把本地 Codex CLI 当成无工具的聊天接口。

顾问不能写配置或代替你确认。不要填写凭据或私人文件内容。助手只记最近 12 个话题选项，重新打开不会恢复问题和回答。关闭顾问或 Magpie 不会撤回已经发出的请求。网关要求认证、模型消失或返回工具调用时会停下，不会自动换模型。

**在独立云机里验证**

点 Grok Build 示例，先选 macOS 或 Windows，再选「安装包」或「源码」。测试安装、升级或配置恢复时，建议只附上原始安装包和 SHA-256。要运行仓库测试时，再改选「源码」，准备经过检查的单独源码归档。不要附上个人设置、登录目录、日志或密钥。在 Grok Build 里核对系统、模型和计费。Pigeon 只生成说明、打开应用，不会自动建云机或上传工作区。见[云端验收](CLOUD-MACOS.md)和 [Grok Build 接入](GROK-BUILD.md)。

## 接入 Claude Code

**把任务交给 Claude Code**。在“接入”添加 Claude Code 时勾选“通过 Claude Code 命令行接活”。如果之前已经装了插件，展开该行单独启用 CLI 即可。Pigeon 优先找本机独立 CLI，也能识别部分 macOS 桌面版附带的可执行文件。桌面版的内部位置可能随版本变化。没找到时按[官方安装说明](https://code.claude.com/docs/en/setup)安装独立 CLI。

桌面 Code 和终端用[同一个引擎](https://code.claude.com/docs/en/desktop)，部分本地对话可以接续。Pigeon 要取回单次结果，走 [Claude Code 命令行](https://code.claude.com/docs/en/headless)。登录状态以该命令行的 `auth status --json` 为准。已登录桌面应用时，CLI 仍可能需要单独授权。在 Pigeon 主窗口点击“登录 Claude Code”，核对系统确认框后在浏览器中授权。独立 CLI 也可在终端运行 `claude auth login`，登录后重新检测。

接收任务会消耗 Claude Code 额度。不带项目目录时，每次在新的临时空目录里处理一条文字，关闭工具和 MCP，请在正文里给出要评审的内容。带上项目目录（`--cwd`）时默认只读，要改文件需加 `--sandbox workspace-write`，每次由你放行，两种都不能运行命令。交回后可以按任务编号接着说。它不控制桌面窗口，也不会把任务塞进你已有的对话。停用 CLI 只关闭收件能力，不影响插件或桌面聊天的 MCP。

**推荐：装插件。** 插件会自动接好 hook（Claude Code 在工具调用等时刻执行的脚本），并带上两个 skill：`pigeon-post`（教 Claude 什么时候发消息、怎么写消息）和 `codex-delegation`（把活交给 Codex）。装一次，所有项目都生效。应用在“应用程序”里时，在 Claude Code 里依次发送 `/plugin marketplace add /Applications/Pigeon.app/Contents/Resources` 和 `/plugin install pigeon@pigeon`。marketplace 和插件都叫 `pigeon`。装了应用的，以接入页检查清单给的命令为准；从源码跑的，可以直接指向仓库目录：

```
/plugin marketplace add <仓库目录>
```

```
/plugin install pigeon@pigeon
```

装好后新开一个会话。

**只想在某个项目里看画面**：把 `plugin/hooks/settings.example.json` 里的 `hooks` 一段加到那个项目的 `.claude/settings.local.json` 里（这个文件只对你自己生效，不会提交），并把里面的 `<仓库目录>` 换成本仓库的实际路径。装了插件就不要再这样配，否则每个事件会收到两次。

转发脚本 `plugin/scripts/forward.sh` 在后台发送，最多等 1 秒；Pigeon 没开时静默失败，不影响 Claude Code。

## 用必要的上下文交接

让指挥先写清楚四件事。要做什么，允许改动哪里，需要哪些输入，怎么判断完成。比如让 Claude Code 从长对话中整理一份简短的实现说明，交给 Codex 修改导出页。上游可以只提供相关接口、设计约束和测试命令，接收方在自己的权限内查看项目。模型服务和本地工具可能有独立的计费与权限要求。

### 什么时候不适合派出去

**指挥理解错了，后面会跟着错。** 接收方通常只看得到指挥写的那份任务，看不到你的原话。

举个真实的例子。我想做一组“奶蛙”表情包，指的是网上很火的那个黄色奶龙的恶搞形象。Claude 不知道这个梗，自己设计了一只奶白色的青蛙，再交给 ChatGPT 去画。其实 ChatGPT 认识奶蛙，也画得出来，直接问它反而不会错。

遇到网络梗、特定形象或小圈子的说法，可以这样做：

- 让指挥照抄你的原话，不要改写，最好附上参考图。
- 先让接收方说说它的理解，对上了再动手。
- 让指挥派出前先把任务正文给你看。指挥在本机派活默认不会逐次问你，要在对话里说一声。
- 一家就能做好的事，直接找那一家。派出去再验收也要花时间和额度，小活不必派出去。

### 在反重力里交给 Codex 写代码

在“接入”中展开 Antigravity，确认已配置 Pigeon MCP。在客户端新开对话并允许使用 Pigeon 工具。可以先请它调用 `pigeon_whoami`，核对身份和 `dispatch`。需要派活时可以直接说：

> 请通过 Pigeon 把导出页的代码实现交给 Codex。说明允许修改的文件和测试要求，等它回信后整理给我。需要放行就告诉我。

指挥默认可直接派本机任务。需要确认的规则和 Claude Code 写入请求仍会等你放行。普通 Agent 也能发件。在接入卡的设置里找到“经 MCP 来的时候 → 能往外派活吗”，可选“先问我”“直接派”“不行”。分派规则中的全局转派确认也会影响结果。跨电脑需要单独检查远程权限。频道里的手动派活由你发出，不会借用聊天客户端身份。

### 缩小刘海

到设置的外观页，在刘海的“展开宽度”中选择“紧凑”。面板主体宽 360 点，标准模式在刘海下为 440 点，在菜单栏下为 400 点。收起时保持原尺寸。

## 使用指挥台和频道

**看全局**。打开指挥台，两位指挥可以同时连到同一批接收方。居左时省去指挥之间的外侧连线，其余预设只画一条指挥协作线。点右侧时间线中的某一步查看该次传递的方向。图例中的“可派发”表示当前具备接收能力，实际派发仍要遵守权限和确认规则。仅安装了发件入口的 Agent 也能当指挥。一个设备暂停后，已有记录仍然可见。

**看一件事**。点头像收窄到它参与的任务，点一条路径上的步骤查看进度和工作目录。点画布空白处或按 Esc 回到总览。拖动右栏左边缘往右，先收窄到时间线，再拖便折叠。顶部按钮可以重新展开，双击分隔条恢复默认宽度。分隔条获得焦点后，方向键调宽，Home 收起，End 放大，Enter 切换。

**改布局**。在指挥台顶部点“布局”，或在“设置 → 外观”中选择预设。默认“居左”，指挥在左侧，接收方沿右侧从上到下排列。“左右”让两位指挥分居接收方两侧。“在上”和“在下”把接收方排成一行。默认使用圆角折线，也可以切换为曲线或直线。线条纹理可选按状态、虚线、实线、点线。增加行列数会让节点靠近，图标大小调节独立生效。达到可读下限后可滚动查看。

![布局面板中可以分别调整行列密度、图标、路径与线条纹理](images/layout.png)

在同一台设备上，各预设分别记住拖动过的位置。旧版手动位置保留在“左右”中。“自动排布”清除当前设备在当前预设中的手动位置。点击左上角的信鸽或 Pigeon 名称可以让它飞一圈。系统打开“减少动态效果”时只改变颜色。

**直接发给接收方**。频道底部先选 Agent。输入 `@` 可再加收件人。新对话支持单次选模型，思考滑块只列该模型支持的档位。要在续聊时换模型，先选“新开对话选模型”。Claude Code、DeepSeek Harness 和 ACP 接收端沿用自己的设置。点发出或按 ⌘↩ 派活。各收件人单独回报状态。

**为什么同一条时间线出现两次 Codex**。从当前 Codex 会话用 `pigeon_new` 直接交给 Claude Code 和 Antigravity，会得到两笔独立派单。如果另外用 `pigeon run --temp` 启动一个 Codex，再由它转派，就有原会话、指挥会话、分支和最终交回。时间线保留这些真实步骤。临时会话结束后不能续聊。

**读回信**。标题优先使用本次派活指定的名称。没有名称时提取首句。点派出行后，过程、发出的内容、派单说明和文件清单只显示摘要，按需分别展开。点交回行就地看回信和验收操作。待确认操作不会因为展开详情而自动放行。停止等待不代表取消发送，请先核对时间线，再决定是否允许重发。摘要省去 Markdown 语法，全文保留列表、强调、引用和代码块。复制完整回信时保留原文。

## 核对发件人和看接力

接入页里“已添加”表示已列入清单。“MCP 配置”检查命令入口、启用状态和客户端身份。“入口自测”由 Pigeon 自己握手，只说明服务能启动。新开一条客户端对话并调用 `pigeon_whoami`，才能核对这条对话实际用的身份、指挥和权限。上次客户端握手是历史记录。

在终端或 agent 的命令行工具里运行 `pigeon whoami`。没有全局命令时，可在仓库里运行 `node plugin/scripts/pigeon.mjs whoami`。它显示当前调用者、指挥、默认派活权限和本机 MCP 配置。应用里手动发起或重发记作 Pigeon。从带会话编号的 Codex 命令行发起记作 Codex。使用什么模型由客户端决定。

频道里切到“时间线”，像看 Git 分支一样看转派和交回。每件并行任务单独占线，同一家接两件也分开。点“展开更早的 … 项协作”查看折叠的历史。用 Tab 聚焦任务，↑ / ↓ 移动，Home / End 到首尾，回车或空格展开，Esc 收起。

- 后台任务保留了上游环境时会自动关联。客户端没带环境时，转派用 `pigeon_new` 或 `pigeon_send` 的 `parent_id`，命令行用 `--parent-id <收到的编号>`。独立新任务留空。
- 直接回复或交棒用 `reply_to`，命令行用 `--reply-to`。同一件事重发用 `pigeon resend <编号>`。只按实际记录连线，不按时间猜测。
- `pigeon stop <编号>` 可停止 Pigeon 启动并管理的本机任务。已交给 Codex 队列或远程服务的请求可能仍在执行，按返回提示到对应客户端处理。重发会创建一件新任务。

### 接回结果和验收

- 原对话关了，在已回信任务里点“复制接回指令”，交给这台 Mac 的新对话执行。也可以复制带编号的回信或摘要。正文和回信受留存期限限制。
- 消息用 `b-…`，Codex 的 `pigeon run` 用 `pg-…`。两种都能用 `node plugin/scripts/pigeon.mjs read <编号> --json` 读回，或调用 `pigeon_read`，把完整编号填入 `band`。经 MCP 读 `pg-…` 需使用已配置且启用的指挥或原发件 agent。`wait` 只等 `b-…`。读回不会重启对话。
- **文件变更**比较部分本机任务执行前后的 Git 工作树，可能标出原有修改、并行任务和重叠文件。摘要可能不完整，也可能包含你或别的任务的修改。请查看实际差异、核对产出并跑相关测试，不能据此认定是谁改的。
- 指挥在原发件会话核对结果后，用 `pigeon_check` 传任务编号和 `ok`，退回时再附一句 `reason`。命令行可用 `pigeon check <编号> --ok` 或 `pigeon check <编号> --redo "一句原因"`，支持 `--json`。首单验证跳过这一步，未记录结论也能照常交回结果。
- 你可以从任务详情的更多菜单点“标为已验收”或“撤销验收”。你的结论优先，操作只改变验收记录。无法确认原发件会话的接入可在这里手动验收。

## 发消息

下文的 `pigeon` 代表仓库根目录下的 `node plugin/scripts/pigeon.mjs`。安装了 Mac 应用时，可把它换成 `node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs`。把尖括号和里面的字一起换成实际值。

列出能到达的设备和上面的对话：

```bash
pigeon lofts
```

给已有对话发一条消息。`--to` 可以写对话 id、对话标题（标题唯一时），或者可续聊任务的编号（`b-…` 或保留了对话的 `pg-…`）；远程对话写成 `<对话>@<设备名或id>`：

```bash
pigeon send --to "构建助手" "构建 main 分支，把报错带回来"
```

给 Codex 新开对话。本机用 `codex exec`。经中继站新开时必须指定 `--project`，即使对方只有一个项目。用 `pigeon lofts` 查名称和路径，用 `pigeon lofts --json` 查项目 ID。[SSH 派活](#跨电脑ssh-派活)可以使用远端默认目录。

```bash
pigeon new --loft <设备> --project <项目> --title "标题" "要说的话"
```

Codex 新对话可以指定模型和思考强度，本机和远程都生效；不写就用对方的默认设置（本机是 Pigeon 设置里的模型，远程是那台电脑 Codex 应用的默认模型）。能选哪些由对方主机决定，不支持的组合在建对话时会被拒。已有对话换不了模型，所以 `send` 不接受这两个参数，要换就新开一条：

```bash
pigeon new --loft <设备> --project <项目> --title "标题" --model gpt-6-luna --effort high "要说的话"
```

注意：`codex exec` 建的对话审批策略是 `never`，拿不到跨设备的工具，所以不能把它当中继站。

需要审批时，`send` 和 `new` 先等放行。派出后返回编号，后台继续跟进。加 `--wait` 可在本次命令里等回信。暂停时先返回排队状态。普通派活带 `--json` 时，即使写了 `--wait` 也只返回派发结果，请另用 `pigeon wait <编号> --json`。验证命令 `verify --wait --json` 会等待。

长消息可用 `--file <消息文件>` 或 `--stdin`。普通 Codex 消息末尾会自动加编号和来源，见[限制和没做的事](#限制和没做的事)。

`pigeon wait` 只等 `b-…` 消息。`--timeout` 单位为分钟，默认取“等回信多久”（初始为 10），填 `0` 最多等 4 小时。退出码 `2` 表示本次等待到期，稍后可按原编号再查。

```bash
pigeon wait <编号> --timeout 10
```

等待命令结束后，后台仍可继续工作。本机已有 Codex 对话排队后，即使标成“没回音”，收到迟到的回信也会改成“已回信”。本机 `pigeon new` 新开的 Codex 任务默认最多跑 4 小时。

读回信：

```bash
pigeon read <编号>
```

远程消息送到了、但对方做得久，中继站在等待时限内没等到回信，消息会标成"没回音"。等对方做完，可以补取回信：中继站再等一次、再读一次对方最新一轮。这一步只读，不给对方发任何东西，所以不用你放行；`--wait-min` 改这次最多等几分钟：

```bash
pigeon fetch <编号> --wait-min 10
```

看最近的任务记录（加 `--json` 输出机器可读的格式）：

```bash
pigeon log -n 20
```

`pigeon lofts` 也支持 `-n <条数>`，限制每台设备显示几条对话。

几个规则：

- **消息要自成一体。** 对方看不到你这边的对话，消息里要把背景、要做的事和希望带回什么写清楚。
- **防循环。** 每条消息属于一条"链"，并记着这是链上的第几次传递。回信时用 `--reply-to <编号>` 沿用同一条链；传递次数超过设置里的往返上限（`post.maxHops`，默认 10）就拒发，状态是"没发出"。
- **不要盲目重发。** [消息状态](#消息的状态)会区分没发出、没回音和明确失败。重发会新建任务。
- **发送失败。** 先检查任务编号、状态和错误说明。启动失败或排队超时也可能留下任务记录。没有编号时看命令返回的提示。
- **日志与正文存储。** `journal.json` 记录编号、双方、状态、预览等任务信息；为了在应用里看全文，发出去的正文和回信会以仅本机可读权限（`0600`）存在 `~/.config/pigeon/bodies/` 与 `answers/` 下；DSH、Antigravity 命令行干活时的输出（频道里的“过程”）另存在 `trails/` 下，同样只有自己能读，默认保留 7 天。
- **数据位置。** 默认目录是 `~/.config/pigeon`。若 `XDG_CONFIG_HOME` 为绝对路径，默认用其下的 `pigeon/`。从旧版升级见[自动迁移](CONTRACT.md#默认目录和自动迁移)。要连同文件一起搬走，用 `pigeon data move --to <目录>`，搬回用 `pigeon data move --default`。等任务结束再搬。**`pigeon data use-default` 只改设置，不搬文件。**
- **发件人。** MCP 用配置的客户端身份；CLI 可识别 Claude Code 和带会话编号的 Codex。应用手动派活和无身份的终端记为 `you`。以 `whoami` 为准。
- **记理由。** `pigeon send`、`new`、`run` 可以加 `--reason "<一句理由>"`，记下为什么交给它；消息的 `why.kind` 会标成按规则、额度改派、指挥改判或指挥判断。

## 通过 ACP 接活

在 **接入 → 添加 agent** 勾选“通过 ACP 接活”，已有卡片也可以点“启用接活”。仅开启接收位置 `acp` 不改 MCP 配置。反过来，只配 MCP 也不会开启接活。先装好支持下列命令的版本并在对应 CLI 登录。

| 接收方 | `agent` | Pigeon 启动的命令 | 往外派活 |
|---|---|---|---|
| Cursor | `cursor` | `cursor-agent acp` | Cursor 的 MCP |
| [Grok Build 2.x](GROK-BUILD.md#本机通过-acp-接活) | `cursor` | 单独选择 `grok-acp`，使用固定模型 | 沿用 Cursor 的 MCP |
| [Gemini CLI](https://geminicli.com/docs/cli/acp-mode/) | `gemini` | `gemini --acp` | Gemini CLI 的 MCP |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) | `copilot` | `copilot --acp --stdio` | VS Code 或 [Copilot CLI 的 MCP](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) |
| [OpenCode](https://opencode.ai/docs/cli/acp/) | `opencode` | `opencode acp` | 暂不支持 |
| [Cline CLI](https://docs.cline.bot/usage/acp) | `cline` | `cline --acp` | Cline CLI 或原有 VS Code 插件的 MCP |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/) | `qwen` | `qwen --acp --approval-mode plan` | Qwen Code 的 MCP |
| [Kilo Code CLI](https://kilo.ai/docs/code-with-ai/platforms/cli-reference#kilo-acp) | `kilo` | `kilo acp` | Kilo Code CLI 的 MCP |
| [Kimi Code](https://www.kimi.com/code/docs/en/) | `kimi` | `kimi acp` | Kimi Code 的 MCP |
| [Qoder CLI](https://docs.qoder.com/en/cli/acp) | `qoder` | `qodercli --acp` | Qoder CLI 的 MCP |
| CodeBuddy Code | `codebuddy` | `codebuddy --acp` | CodeBuddy Code 的 MCP |
| [Goose](https://block.github.io/goose/) | `goose` | `goose acp` | 暂不支持 |
| [Mistral Vibe](https://github.com/mistralai/mistral-vibe) | `vibe` | `vibe-acp` | 暂不支持 |

“ACP 自测”检查[协议握手](https://agentclientprotocol.com/protocol/v1/initialization)。从 Cline 起的几家还会在临时目录建立分析会话。收到认证错误时，接入页或任务详情会提示；会话建立成功仍需实际任务确认模型可用性和额度。自测不发送提示词。找不到命令时可核对安装位置，Mac 默认查找 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`~/.opencode/bin`。

以 Cursor 为例，先预览，再按需添加和自测。命令写法见[发消息](#发消息)。

```bash
pigeon agents plan cursor --places acp
pigeon agents add cursor --places acp
pigeon agents cursor --json
pigeon agents test cursor --places acp
```

确认要派实际任务后，在项目目录运行：

```bash
pigeon new --agent cursor --cwd "$PWD" --title "检查文档" --reason "请另一家复核" --wait "只读 README.md，列出缺少的安装步骤。"
```

也可以让指挥先调 `pigeon_agents` 查接收方，再用 `pigeon_new` 传以下参数（换成实际项目路径），最后把返回的 `band` 交给 `pigeon_wait`。

```json
{"agent":"cursor","cwd":"/path/to/project","title":"检查文档","message":"只读 README.md，列出缺少的安装步骤。","reason":"请另一家复核"}
```

默认每次新开一轮。命令行自己决定模型和思考强度。Pigeon 拒绝额外的 ACP 权限申请，但客户端仍拥有自己已取得的项目权限。提示里写“只读”不会改变沙箱。

<a id="cline-qwen-和-kilo-的-cli"></a>

#### Cline、Qwen 和 Kilo 的 CLI

三家的接活均须在接入页手动启用，Pigeon 用它们的分析模式接收。以下版本是已查到的入口或发布下限。真实账号回信和 Windows 原生 CLI 未实测，接入流程使用替身验证。

| CLI | ACP 版本和分析模式 | 如何核对登录或模型授权 |
|---|---|---|
| Cline | CLI 2.0 发布原生 `--acp`。普通 CLI 的 `-p` 是 Plan；ACP 分支不传递该选项，Pigeon 建会话后通过 `session/set_mode` 选择 `plan`。当前行为核对的是 3.0.77 源码。[2.0 发布](https://cline.bot/blog/announcing-cline-cli-2-0) · [CLI 参数入口](https://github.com/cline/cline/blob/main/apps/cli/src/main.ts) · [ACP 模式](https://github.com/cline/cline/blob/main/apps/cli/src/acp/acpAgent.ts) | `session/new` 会尝试支持的已存认证，缺少时返回 ACP 认证错误。当前 ACP 的已存认证主要是列出的 OAuth 提供商。通用 BYOK 可由 CLI 进程自己的 `CLINE_API_KEY`、`CLINE_PROVIDER`、`CLINE_MODEL` 提供，不能假定普通 CLI 保存的任意 BYOK 配置都能复用。[认证方式](https://github.com/cline/cline/blob/main/apps/cli/src/acp/auth.ts) · [会话认证](https://github.com/cline/cline/blob/main/apps/cli/src/acp/acpAgent.ts) |
| Qwen Code | 稳定 `--acp` 从 v0.6.1 开始，v0.6.0 用旧的 `--experimental-acp`。使用 `--approval-mode plan` 做分析。[v0.6.0](https://github.com/QwenLM/qwen-code/blob/v0.6.0/packages/cli/src/config/config.ts) · [v0.6.1](https://github.com/QwenLM/qwen-code/blob/v0.6.1/packages/cli/src/config/config.ts) · [审批模式](https://qwenlm.github.io/qwen-code-docs/en/users/features/approval-mode/) | 在 CLI 用 `/doctor` 检查、用 `/auth` 配置，独立的 `qwen auth status` 已移除。ACP 建会话会检查已有认证，失败返回认证错误。[CLI 命令](https://qwenlm.github.io/qwen-code-docs/zh/users/features/commands/) · [ACP 认证](https://github.com/QwenLM/qwen-code/blob/main/packages/cli/src/acp-integration/acpAgent.ts) |
| Kilo Code CLI | 1.x 重做版源码已有 `kilo acp`，npm 的 `kilo` 入口自 1.0.2 可确认，1.0.0/1.0.1 的包声明入口为 `cli`。最早完整兼容的版本未核实。Pigeon 采用已在 7.4.23 源码确认的会话内 `ask`。它允许部分只读 shell 工具，`kilo acp` 不收 `--agent ask`。[早期 ACP 源码](https://github.com/Kilo-Org/kilocode/blob/e50365425246ea94cebfaefaf2d65c49ddb2b9ff/packages/opencode/src/cli/cmd/acp.ts) · [npm 1.0.2 元数据](https://registry.npmjs.org/@kilocode%2fcli/1.0.2) · [7.4.23 模式处理](https://github.com/Kilo-Org/kilocode/blob/v7.4.23/packages/opencode/src/acp/service.ts) · [CLI 参数](https://kilo.ai/docs/code-with-ai/platforms/cli-reference#kilo-acp) · [Ask 的工具权限](https://kilo.ai/docs/automate/tools) | `kilo auth list` 可检查授权提供商，`/connect` 可配置。部分免费模型可匿名使用；ACP 握手、建会话都可能成功，模型缺认证可在收到任务后才报告。[认证](https://kilo.ai/docs/getting-started/setup-authentication) · [免费模型](https://kilo.ai/docs/getting-started/rate-limits-and-costs) · [ACP 错误处理](https://github.com/Kilo-Org/kilocode/blob/v7.10.0/packages/opencode/src/acp/service.ts) |

| CLI | 常见安装入口 | 用户级 MCP | 许可和收费 |
|---|---|---|---|
| Cline | `cline`，npm 包 `cline`。macOS/Linux 通常在 npm 全局 `bin`，Windows 为 npm 全局 `cline.cmd`，当前平台包内有 `cline.exe`。[官方 CLI README](https://github.com/cline/cline/blob/main/apps/cli/README.md) · [Windows 包元数据](https://registry.npmjs.org/@cline%2fcli-windows-x64/3.0.77) | `~/.cline/data/settings/cline_mcp_settings.json`，`mcpServers.pigeon` 含 `command` 和 `args`。可用 `CLINE_MCP_SETTINGS_PATH` 覆盖，也支持 `CLINE_DATA_DIR`、`CLINE_DIR` 改目录。Pigeon 的 CLI 位置叫 `cli-config`。[MCP 文档](https://docs.cline.bot/mcp/mcp-overview) · [路径源码](https://github.com/cline/cline/blob/main/sdk/packages/shared/src/storage/paths.ts) | Apache-2.0。推理由所选提供商收费，也可用本地模型。Cline 停止新注册，现有积分和 ClinePass 用到 2027-01-15。[许可证](https://github.com/cline/cline/blob/main/LICENSE) · [官方变更公告](https://docs.cline.bot/joining-replit) |
| Qwen Code | `qwen`，npm 包 `@qwen-code/qwen-code` 或 macOS Homebrew；独立安装版 macOS/Linux 通常是 `~/.local/bin/qwen`，Windows 用 `%LOCALAPPDATA%\qwen-code\bin\qwen.cmd` 或 npm shim。[快速开始](https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/) · [Unix 安装脚本](https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh) · [Windows 安装脚本](https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1) | `~/.qwen/settings.json`，或 `QWEN_HOME/settings.json`，`mcpServers.pigeon` 含 `command` 和 `args`。[MCP 文档](https://qwenlm.github.io/qwen-code-docs/zh/developers/tools/mcp-server/) · [路径源码](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/config/storage.ts) | Apache-2.0。推理可走 Qwen Plus/Pro、ModelStudio 套餐或 API/BYOK，费用按所选服务结算。[许可证](https://github.com/QwenLM/qwen-code/blob/main/LICENSE) · [认证和计费方式](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/) |
| Kilo Code CLI | `kilo`，npm 包 `@kilocode/cli`，`kilocode` 是 npm 别名。macOS 可用 Homebrew，macOS/Linux/Windows 都有发行二进制，Windows 常见为 npm 的 `kilo.cmd` 或独立 `kilo.exe`。[安装与二进制](https://github.com/Kilo-Org/kilocode/tree/main/packages/opencode) · [发行包](https://github.com/Kilo-Org/kilocode/releases/tag/v7.10.0) · [npm 元数据](https://registry.npmjs.org/@kilocode%2fcli/7.10.0) | Pigeon 写 `~/.config/kilo/kilo.jsonc`（也支持 `XDG_CONFIG_HOME`），Kilo 还读 `kilo.json` 等层。项目配置可覆盖用户配置。条目是 `mcp.pigeon`，`type: "local"`、`command: [程序, ...参数]`、`enabled: true`。[MCP 文档](https://kilo.ai/docs/automate/mcp/using-in-cli) · [加载顺序源码](https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/config/config.ts) | MIT。免费、本地模型、Kilo Gateway 按量、Kilo Pass 或自带密钥均取决于所选模型和账户。[许可证](https://github.com/Kilo-Org/kilocode/blob/main/LICENSE) · [价格](https://kilo.ai/pricing) |

<a id="kimiqoder-等新接的几家"></a>

#### Kimi、Qoder、CodeBuddy、Goose 和 Vibe

接活同样要手动启用，只做单轮分析。Pigeon 建好会话后切到下面的模式，切不过去就不发任务。需要批准的操作一律拒绝。

| agent | 核对过的版本 | 会话模式 | 往外派活的 MCP 配置 |
|---|---|---|---|
| Kimi Code | 2.9.1 | `plan` | `~/.kimi-code/mcp.json`，可用 `KIMI_CODE_HOME` 换目录 |
| Qoder CLI | 1.2.9 | `default`，操作前先询问 | `~/.qoder/settings.json`，可用 `QODER_CONFIG_DIR` 换目录 |
| CodeBuddy Code | 2.192.0 | `plan` | `~/.codebuddy/.mcp.json`，可用 `CODEBUDDY_CONFIG_DIR` 换目录 |
| Goose | 官方当前版 | `approve`。默认的 `auto` 会放行所有操作，不使用 | 暂不支持 |
| Mistral Vibe | 3.2.10 | `ask`。默认的 `accept-edits` 会直接改文件，不使用 | 暂不支持 |

Kiro CLI（`~/.kiro/settings/mcp.json`）和 Factory Droid（`~/.factory/mcp.json`）只能往外派活。它们要登录才能看到会话模式，确认不了能不能限制权限，所以没有开放接活。

以上用官方程序核对过握手，接活流程用替身测试，都没有用真实账号派过活。

npm 全局命令在 Unix 默认位于 `{prefix}/bin`，常见前缀还有 Homebrew 目录和用户 Node 版本管理器目录；Windows 默认位于 `%APPDATA%\npm`。Pigeon 会定位已装入口，Windows 上对 npm shim 直接调用已知包内的程序。接入预览和改动详情只显示这三家 CLI 的 Pigeon 条目，配置仍按现有台账机制备份和撤销。[npm 目录规则](https://docs.npmjs.com/cli/v11/configuring-npm/folders/)

### 接续 Pigeon 创建的 OpenCode 对话

在「接入 → OpenCode」启用接活后，单独打开续聊。只有之后新建、本机已交回、客户端声明支持加载的会话，才会在原频道的已有对话里出现。点选后核对目录和根任务编号。也可以在原发件对话里用 `pigeon_send`，把 `to` 设为 Pigeon 任务编号。不要提供客户端的内部会话 ID。

续聊只加载原目录和原程序对应的会话。程序更新、目录重建、权限变化、会话失效或有另一轮正在执行时可能被拒绝。不会自动新开或重复投递。其他 ACP 入口当前只允许新开，即使自测显示协议支持加载，也还没有在 Pigeon 开放续聊。

## MiniMax 单次文本

先在本机安装并登录 [MiniMax CLI](https://platform.minimax.cn/docs/m-plan/minimax-cli)，再到“接入 → 添加 agent”选择 MiniMax。可在频道中 @ MiniMax，或使用下面的命令。

```bash
printf '%s' '将这段更新说明压缩到两行。……' | pigeon new --agent minimax --title "精简文案" --stdin
```

`mmx text chat` 会把这一次的文字发给 MiniMax，可能消耗额度。项目路径只用于归入频道，不附带本地文件、工具或历史对话。这个接法不支持指挥、续聊、转派或语音合成。接入页只显示本机检测到的登录状态，服务端是否接受请求以任务结果为准。

## DeepSeek Harness 和 Antigravity

这两家在本机接活，不经中继站。是否需要放行取决于派活权限。命令和给 Codex 新开对话一样，多一个 `--agent`：

```bash
pigeon new --agent dsh --cwd ~/Code/app --sandbox read-only --title "复审改动" "复审这次改动，只读，不要改文件。"
```

```bash
pigeon new --agent antigravity --model gemini-4-neon --effort high --title "听提示音" "听一下 /Users/me/Code/app/assets/ding.wav，有没有爆音、音色怎么样。"
```

给它们已有的对话接着说，照样 `pigeon send --to <对话 id 或标题>`。也可以在刘海的快速派活里选它们。

- **DeepSeek Harness**：用它自带的命令行在后台跑。不指定就用它自己配的模型，也可以用 `--model`、`--effort` 指定，比如 `--effort high`，只管这件活和之后接着说的，不改 DSH 的设置。`--cwd` 是它干活的目录，`--sandbox read-only` 只看不改（复审用），不写时先看接入设置，再用 DSH 自己的默认权限。
- 接入页上这两行都有"设置"：DSH 默认的权限、在 Pigeon 里派活时用哪个目录、超时；Antigravity 的超时。超时填 0 时，普通任务最多跟进 4 小时。Pigeon 自己启动的命令行进程到期会被停止。Antigravity 默认用哪一档模型，在那一行的"默认模型"里选。
- **Antigravity**：装了它的命令行 `agy` 就用它在后台跑，不用开 Antigravity 应用，在你派活的目录里干活（能读那里的音频之类的文件）；要人批准的操作它会跳过，回信末尾写明跳过了什么。它在做哪一步（读哪个文件、写哪个文件、跑什么命令）会显示在任务上。它在命令行里的对话不显示在 Antigravity 应用里：Google 的命令行和桌面应用把对话分开存，还没打通（[antigravity-cli#1773](https://github.com/google-antigravity/antigravity-cli/issues/1773)）。在 Pigeon 里点这个对话的"在终端里接着看"，会在终端里用 `agy -r` 打开它，整段历史都在。没装 `agy`，或者在接入页选了"Antigravity 应用"，就用它给 agent 用的 `agentapi` 新开对话、发消息，再读它本机的服务等回复，这时要 Antigravity 开着。装 `agy`：`curl -fsSL https://antigravity.google/cli/install.sh | bash`。模型和 Codex 一样选"模型 + 思考强度"：`--model gemini-4-neon --effort high`。`pigeon models` 列出它现在能用的（Gemini 4 Neon、Carbon、Hydrogen、Argon、Orchestrator、Claude 5.5 等），列表是从 Antigravity 读的；什么都不写就用它自己的默认。
  - 经 Antigravity 应用时：它新开的对话不绑项目目录，要它看的文件**写完整路径**。
  - 经 Antigravity 应用时：它读工作区外的文件会停下来，等你在 Antigravity 里批准。Pigeon 不替你点：任务上会写"在等你批准"，指挥台上它显示成"等你"。
  - 读回复用的是 Antigravity 自己界面用的内部接口，不是公开的，Antigravity 升级以后可能要跟着改。

## 分派规则和提示词

指挥根据用户要求和可用工具分工。用户明确指定了对象，就按指定的对象处理。

1. **Claude Code 插件**只在指挥本轮命中规则时给出简短提示，最多提示两家。没有命中时不追加分派文字。
2. **MCP 指挥**可用 `pigeon_rules({prompt})` 查当前任务，用 `pigeon_agents({agent})` 了解这家能接什么、怎样交付。需要全部规则时再查 `pigeon_rules({full:true})`。

交接由发起方组织。新任务写明目标、相关材料、可更改范围和验收办法。转达原话时照录。不要默认附上聊天历史。可用 `pigeon_agents({agent:"antigravity",deliverable:"concept"})` 查构思建议，确定方向后再让具备生图工具的接收方按 `image` 要求交付成图。另有 `review` 和 `code`。这些说明不会加入任务正文，也不会自动多派一单。模型名本身不能证明工具可用。

每条规则在"指挥"那一栏选怎么用：

- **建议**（默认）：写进提示，由 Claude Code 自己判断交不交。
- **照做**：命中关键词时，提示里写成必须交给它，除非你在那句话里明说不要。

两种都只是提示的口气不同，Pigeon 不会硬拦，Claude Code 不照做时要在理由里说明。

第一次打开时，规则页只加三条，其余按自己的习惯添加。三条都可以改、关、删：

| 当任务是 | 交给 | 怎么用 |
|---|---|---|
| 生图、改图（插画、图标、头图、像素图、抠图） | 本机的 Codex | 照做 |
| 做声音：音效、提示音、配乐、配音、语音（要能听成品） | 本机的 Antigravity | 照做 |
| 复审、复核：让另一个 agent 再看一遍改动，审查可以宽松些 | 本机的 DeepSeek Harness | 建议 |

做声音设成照做，是因为 Claude 听不见自己做出来的声音，Antigravity 能做完自己听一遍再改。

用过旧版的，原来自动加的七条会原样留着，不想要的可以自己删。

原来接入页 Codex 设置里的"生图先交给 Codex"，就是现在的第一条规则。原来那个开关关着的，这条规则也是关着的。交给的那家没装时，这条不会写进提示。

## 跨电脑：SSH 派活

两台电脑使用已有的 SSH 登录。在终端核对接收方的主机指纹后，在接收方的「接入 → 本机卡片」把「接收其他电脑的任务」设为「每次询问」，保持 Pigeon 打开。在发起方用「添加设备 → SSH」，设备卡片会显示能接活的 agent。在频道输入框选择对应的设备和 agent，需要项目的任务请选择对方列出的项目，或先在接收方为该 agent 设置默认目录。两项都没有时会拒收。经 SSH 派给 Claude Code 和 MiniMax 的是纯文字任务。

发出默认由发起方用户放行。接收方可以拒收、每次询问或直接接收。频道时间线显示进度和回信，打开任务可停止或在断线后补取。Pigeon 使用用户的 SSH 配置，不开启端口。SSH 路线只新开任务，不续聊或传文件。

用 `pigeon device --help` 查参数。命令行可用 `pigeon device receive ask`、`pigeon device add user@host`、`pigeon device check <设备编号>`。派活用 `pigeon new --loft <设备编号> --agent <agent> --stdin`，按编号用 `pigeon wait`、`pigeon read`、`pigeon fetch` 或 `pigeon stop`。接收设备为 Windows 时，添加设备要指定 `--os win`。经 MCP 派活时，先用 `pigeon_agents(loft)` 查询接收方，再用 `pigeon_new` 发出。

## 跨电脑：设置中继站

### 它是怎么工作的

远程电脑上的 Codex 对话，只能通过 Codex 桌面应用内部的工具去操作。命令行没法直接碰，也不要尝试去连桌面应用的工具 socket（会被立刻断开）。所以跨电脑要借一个"中继站"（Waystation）：它是本机 Codex 桌面应用里的一条对话。Pigeon 往它排一条指令，请它替我们去发消息、等结果、读回复，再把结果按固定格式写在最后的回复里。Pigeon 从这条对话的记录里解析出结果。

### 前提

- 本机装了 Codex 桌面应用（ChatGPT 应用里的 Codex），并且**开着**。
- 远程电脑已经在 Codex 里连接好（能在 Codex 里看到它）。
- 要在远程新开对话，需要那台电脑上已经在 Codex 里保存了对应的项目。

### 设置步骤

1. 在 Codex 桌面应用里，**手动**新建一条本地对话，随便起个名字，比如"中继站"。必须是你在应用里自己建的，不能用命令行建。命令行（`codex exec`）建的对话审批策略是 `never`，拿不到 Codex 应用的工具，会直接拒绝发送和新建。
2. 把这条对话设为中继站。可以用对话 id，也可以写 `latest`（取最新的一条）：

```bash
pigeon relay use latest
```

3. 检查是否设置好：

```bash
pigeon relay check
```

4. 读取远程设备和上面的对话（会让中继站跑一轮模型）：

```bash
pigeon lofts --refresh
```

设置也可以在应用里改：添加设备时选中继对话；加了远程设备以后，点远程设备卡片右上角的设置按钮，能看到现在用的中继对话的模型、思考强度和上一轮读了多少上下文，能给这台单独换一条，也能归档、删除用过的。往返上限、等待超时在接入页下面的协作的规矩里。

### 一台一条，太长了就换

- **默认所有远程设备共用一条中继对话。** 某台可以单独用一条：`pigeon relay use <对话id> --host <主机 id>`，或者在那台卡片的设置里选。`pigeon relay use default --host <主机 id>` 改回跟着共用的。
- **中继对话会越用越长。** 每转发一次，模型都要把这条对话整个读一遍，所以越到后面每次越贵。`pigeon relay list` 列出每条在用和用过的中继对话：模型、思考强度、上一轮读了多少 token。上一轮超过 15 万 token 时，接入页会提醒你换一条。
- **换的时候要你在 Codex 里新建。** Pigeon 自己建的对话拿不到往别的电脑发消息的工具，也改不了已有对话的模型。所以在 Codex 里新建一条对话，选个便宜的模型、把思考强度调低，随便发一句"中转用"，再在 Pigeon 里选它。
- **换下来的旧对话。** `pigeon relay archive <对话id>` 归档（在 Codex 里能恢复），`pigeon relay delete <对话id>` 永久删除。只能处理当过中继站、现在没在用的对话。

### 要知道的代价

- **每次经中继站转发都会跑一轮模型，有 token 成本。** `pigeon lofts --refresh`、给远程对话 `send` 和 `new` 都算。本机任务没有中继费用，接收方调用模型仍可能消耗额度。
- **往别的电脑发之前，Pigeon 会先问你。** 给远程对话 `send`、在远程 `new` 之前，命令行请应用在它自己的面板里问你（有刘海时是刘海下的面板，关掉刘海后是菜单栏图标下的同一个面板，任务页上也能点），写着谁要发、发给谁、发什么。点"放行"才发；点"拦下"就不发，记成"没发出"（`blocked`）。跨设备按原文发送。以前选过“自动打码”的用户也一样，请先核对标题和正文。`post.crossTimeoutSec`（默认 90）秒没人点也不发，记成"没发出"（`timeout`，显示为"没人理"，和你拦下分开）。在 Mac 上通过中继站发送时，应用没开或连接断了，命令行会退回系统对话框。实测中继站对话收到指令后会直接照办，Codex 自己不弹审批，所以这一步由 Pigeon 来做。可以在接入页关掉（`post.confirmRemote`），关掉后 agent 可以不经你同意往另一台电脑发消息。（面板里问这条路已经有自动测试，但没有拿真的 Codex 和真的刘海操作过；系统对话框退路这一轮也没重新试。）
- 这个确认是护栏，不是安全边界：有 shell 权限的 agent 仍然能改设置文件或脚本绕过它。插件的钩子会拦下明显的绕法（直接 `codex queue`、换掉确认程序）。
- **暂停。** 应用里的"全部暂停"（或单台设备的暂停）打开时，命令行不发出消息，记成排队（`queued`，带 `paused`），继续后由后台进程发出；最多排 `post.pauseMaxMin` 分钟（默认 120），到点不发，记成"没发出"。
- Codex 桌面应用没开、没设置中继站，或中继站的审批策略是 `never` 时，命令会给出一句提示告诉你怎么处理。
- 经中继站发送时，后台进程的截止时间是设置里的等待超时再加 3 分钟（中继站自己也要排队、跑模型）。

## 刘海面板

在 **设置 → 外观 → 刘海** 里切换灯效。下面是同一件任务进行时的四种样式。

<table>
<tr>
  <td width="50%" valign="top"><img src="images/notch-bars.png" width="400" alt="分段横条"><br><b>分段横条</b><br>每个 Agent 占一段，颜色和顺序可以自己定。</td>
  <td width="50%" valign="top"><img src="images/notch-aurora.png" width="400" alt="流光"><br><b>流光</b><br>渐变光沿边缘流动，余光就能看到动静。</td>
</tr>
<tr>
  <td width="50%" valign="top"><img src="images/notch-pixel.png" width="400" alt="像素流光"><br><b>像素流光</b><br>像素块沿边缘逐格移动，节奏更明显。</td>
  <td width="50%" valign="top"><img src="images/notch-off.png" width="400" alt="关闭灯效"><br><b>关闭灯效</b><br>只留两侧的状态提示。</td>
</tr>
</table>

想减少干扰，可以把“什么时候亮”设为“有动静才亮”。有事等你处理时，流光会加速并带上红色。分段横条适合按颜色分辨多家 Agent，流光和像素流光突出活动状态。关闭灯效后仍可展开面板。在“设置 → 外观 → 刘海”里选择紧凑宽度，可把面板缩到 360 点。

刘海面板是一个不抢键盘焦点的原生小面板：有刘海的屏幕贴在刘海下沿，没有刘海的贴在菜单栏下沿居中。收起时是一条胶囊，显示几件事在做、几件事等你；悬停会展开总览，派出去的对话缩进排在发起它的那条下面，用线连着；有事等你时展开成队列，每一条可以放行、拦下、跳回对话；有回信时显示"回信到了"；还有一个快速派活的面板，选对象、模型和思考强度，写一句话发出去（发件人记为"你"）。刘海开关在设置里；关掉后同样的面板从菜单栏的鸽子图标展开。超过 2 小时没有任何动静的消息，应用会当作过期，不再计入进行中。

按 `⌥ 空格` 可以呼出快速派活，快捷键在设置里改。多屏、无刘海显示器、全屏应用和 VoiceOver 下的操作还没有人手试过。

## 派活：`pigeon run`

用 `pigeon run` 把一次性任务交给本机 Codex。Mac 上优先用 `PIGEON_CODEX_BIN`，再查 ChatGPT、Codex 应用自带的命令行和本机安装的 `codex`。运行进度会显示在应用里。

先检查环境：

```bash
pigeon doctor
```

交一件生图的活：

```bash
pigeon run --kind image --title "登录页插图" --cwd <项目目录> --brief-file brief.md
```

- 并发中的任务在 `~/.config/pigeon/running` 里各占一个槽位文件；每次运行的摘要与状态会写入 `~/.config/pigeon/runs/<taskId>.meta.json`，派活时的完整说明和 Codex 的完整回复在旁边的 `.brief.md`、`.last.md`（默认保留 7 天），应用重开后会经 `GET /api/runs` 恢复历史与中断状态。
- 单次任务可以加 `--temp`（临时任务，不在 Codex 应用里留对话）或 `--keep`；默认按设置里的“对话记录”。用 `--model`、`--effort` 和 `--sandbox` 可以覆盖本次的模型、思考强度和权限。自动沙箱下，`review`、`general` 只读，`image`、`code` 可写工作区。
- 超时默认按活的类型：写代码、审查 30 分钟，生图和其他 10 分钟；在接入页 Codex 的“设置”里填了超时，就所有类型都用你填的。
- 生图的图存在哪：Pigeon 给每件生图活开一个收件箱 `~/.config/pigeon/outputs/<任务编号>/`，让 Codex 只把成品（包括它用脚本缩小、裁切、抠图后的）放进去，不往项目里写；Codex 没放的，就从它的缓存 `~/.codex/generated_images/<会话id>/` 拿原图。跑完 Pigeon 把成品复制进项目的 `.local/generated/`（接入页 Codex 的“设置”里能改目录，或者关掉复制；重名时加 `-2`、`-3`），收件箱里的那份按设置留 30 天（也可以选不留、一直留，以及连原图草稿一起留）。没复制的之后可以补：`pigeon outputs copy <任务编号>`；`pigeon outputs` 列出 Pigeon 留着的产出。
- Codex 没登录时直接告诉你怎么登录，不派出去；生图的活做完却一张图都没产出时，会提醒你而不是报完成。
- 设置里开着"统一走包装层"时，Claude 直接跑 `codex exec`、`codex queue` 或调用 Codex 的 MCP 派活工具会被插件拦下，提示它改用 `pigeon run` 或 `pigeon send`（关掉这个设置就不拦），这样所有派给 Codex 的活都能看到进度、按设置执行。

## 接入别的 agent（MCP）

除了 Claude Code 的插件，Pigeon 还带一个零依赖的 MCP 服务（`pigeon mcp`，[工具列表与回执](CONTRACT.md#统一-mcp-服务pigeon-mcp)），支持本机 stdio MCP 的客户端接上它，就能看有哪些 agent 和对话、读分派规则、新开对话派活、给已有对话发消息、等回信读回信，也能当指挥。

在 Pigeon 的**接入**页点“添加 agent”，选择对应的 MCP 位置。Copilot 和 Cline 的编辑器与命令行位置各自独立，Qwen Code 和 Kilo Code CLI 也有各自的配置。Claude Code 可安装插件，DeepSeek Harness 接活时会自动带上 MCP，手动接入用于自己开的桌面对话。Pigeon 先预览会改哪个文件、加哪几行，确认后才写入。下面是 macOS 默认目录下的 Cursor 配置片段。路径以预览里的绝对路径为准。

```json
"pigeon": { "command": "/Users/me/.config/pigeon/pigeon-mcp", "args": ["--client", "cursor", "--place", "config"] }
```

Codex 是 `config.toml` 里的一张 `[mcp_servers.pigeon]` 表，Kilo 使用 [`mcp.pigeon` 和命令数组](#clineqwen-和-kilo-的-cli)。编辑仅针对 Pigeon 的条目，并保留原有的配置、注释和格式。每次改动都先把原文存进 `~/.config/pigeon/changes`，接入页的“Pigeon 改过的文件”里能看对比、一键还原。你后来又改过文件时，只撤 Pigeon 的条目。其他兼容客户端可选“别的支持 MCP 的客户端”，起个名字，把给出的几行放进它的配置。

添加时只选接入方式。本机没装的，面板只说缺什么、怎么装，装好点“重新检测”。添加后展开它的卡片再定：不是指挥时能不能往外派活（先问我、直接派、不行），能不能读别家 agent 的对话（默认不行，打开了也打码、只给最近几条）。命令行也能做：

```bash
pigeon agents
```

```bash
pigeon agents plan cursor
```

```bash
pigeon changes
```

`pigeon agents add|remove|test <id>`、`pigeon changes show|restore <编号>` 见 `pigeon help`。接口和规矩见 [docs/CONTRACT.md](CONTRACT.md)「接入 agent」「Pigeon 改过的文件」「统一 MCP 服务」。

## 接收 Codex 自己的事件

在 Mac 的 **接入 → Codex → 事件回调** 打开开关。Pigeon 会向 Codex 的 `hooks.json` 添加转发项，保留你的其他 hook。默认配置文件是 `~/.codex/hooks.json`，转发脚本是 `~/.config/pigeon/codex-hook.sh`。如 Codex 提示审查，先核对脚本路径和内容再决定是否信任。开启后可在 Pigeon 查看会话状态和待批准提示。

hook 配置在会话打开时读取，改完后请在那个项目里新开一个 Codex 会话。

## 放行、隐私和改过的文件

- **放行。** 往另一台电脑发消息、不是指挥的 agent 往外转派、Claude Code 改文件，默认先在刘海里问你谁要发、发给谁、发什么。转派可以按家改成直接派或不行。鼠标停在面板上时，回车放行，删除键拦下。90 秒没点就不发。
- **全部暂停。** 新消息先排队，继续时重新检查权限。已经开始的任务可能仍在运行。
- **消息链。** 同一条消息链默认最多传递 10 次。
- **读取别家的对话。** 默认关闭。开启后默认返回最近 20 条提问和回答，最多 50 条。工具输出不返回，疑似密钥会打码，每次成功读取都会记录。有项目权限的接收方仍可自行读取工作目录。
- **改配置。** 写入前先展示文件和差异，你确认后才添加 Pigeon 自己的条目。单独启用 ACP 接活不会改 MCP 配置。改动前的文件默认备份到 `~/.config/pigeon/changes`。你后来自己又改过那个文件的，还原时只撤掉 Pigeon 那几行。
- **任务记录。** 默认保存在本机的 `~/.config/pigeon/`。**设置 → 数据** 列出 Pigeon 留下的全部文件和改动，确认后一并清理并退出。
- **语言。** 简体中文、繁體中文（台湾用语）、English，默认跟随系统，在设置里改了马上生效。

## 限制和没做的事

- **Claude Code 接活有边界**。带项目目录时能读，改文件要你每次放行，不能运行命令或转派。能接着 Pigeon 派出的任务说，不会插进你自己开的对话。桌面聊天的 MCP 与 Code 插件负责外派。
- **Codex 里需要审批的事，仍然要回到 Codex 里点。** Pigeon 的面板只处理 Pigeon 自己的确认（跨设备发送、需要放行的转派、Claude Code 改文件）。
- **跨电脑**。已有远程 Codex 对话走[中继站](#跨电脑设置中继站)，需要打开桌面应用，每次转发消耗模型额度。[SSH](#跨电脑ssh-派活) 只新开任务。
- 消息超时不会自动重发。普通任务保留派活原文时可按需手动重发，验证请使用清单里的新验证提示。
- 任务详情能显示部分执行步骤。可见内容取决于接收方提供的记录，不能当成完整操作日志。
- 除单独启用的 OpenCode 本机会话外，ACP 入口只支持新开一轮。能读取的其他对话仍以本机权限和客户端支持为准。
- 这一轮端到端自动化测试覆盖了本机与远程发送、中继解析、统一 MCP 握手与各端接口，但没有拿真实的远程 Windows Codex 做一轮人工全链路回归。
- 等你处理的一队里的 `split`（一次拆多件前问你）、会话失败后自动重试、以及经 magpie 添加远程设备仍在后续阶段规划中（见 [ROADMAP.md](ROADMAP.md)）。
- Mac 安装包自带网页、插件和市场清单，打包范围见[构建脚本](../mac/scripts/build-app.sh)，不用留着源码仓库。还没有 Apple Developer 证书，所以安装包没公证，第一次打开要放行一次（见上面"安装和第一次派活"）；签名、公证的那条路写在打包脚本里，还没真跑过。
- 应用更新后，Claude Code 中的插件可以在设置 → 关于手动更新，也可以在 Claude Code 中用 `/plugin` 更新。
- 中继站的指令和消息末尾那一行说明（`（Pigeon 纸条 b-…，来自…）`）还是旧词，因为 Codex 读它、命令行也解析它，要先拿真的 Codex 试过才能改。
