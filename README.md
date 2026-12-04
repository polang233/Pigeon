<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="128" height="128" alt="Pigeon 标志">
</p>

<h1 align="center">Pigeon（信鸽）</h1>

<p align="center">让你的 AI agent 互相派活、传话：跨工具，也跨电脑。每一件事去了哪、做到哪，你都看得见、拦得住。</p>

<p align="center">
  <img alt="版本 0.5.0" src="https://img.shields.io/badge/版本-0.5.0-e3262a">
  <img alt="macOS 14+" src="https://img.shields.io/badge/macOS-14%2B-242426">
  <img alt="Swift 6" src="https://img.shields.io/badge/Swift-6-f05138">
  <img alt="Claude Code 插件" src="https://img.shields.io/badge/Claude%20Code-插件-d97757">
  <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-347d39">
</p>

Pigeon 是一个 Mac 小应用，加一个 Claude Code 插件。它让 agent（能自己干活的 AI 程序，比如 Claude Code、Codex）互相传话：一个 agent 写一条消息，发给另一个 agent，等对方做完，再把回信取回来。消息可以发给本机的 Codex 对话，也可以经过 Codex 已连接的远程设备，发到另一台电脑上。

<p align="center">
  <img src="docs/images/notch-overview.png" width="440" alt="刘海面板：等你处理的事、新回信、正在进行的任务（演示数据）">
</p>

应用的窗口有四页：指挥台（谁在给谁派活）、频道（按项目看每一件事的状态和回信）、分派规则（哪类活交给谁）、接入（有哪些设备和 agent）。你不盯着窗口也行：刘海下沿（没有刘海的屏幕在菜单栏下沿居中）有一个原生的小面板，鼠标移上去就展开，显示几件事在做、几件事等你；跨设备发送前的确认，也在这个面板里点。

> **现在的状态：** 0.5.0，第一个能直接下载安装的版本（[发布页](https://github.com/polang233/pigeon/releases)），只有 Mac 版。安装包没有经过 Apple 公证，第一次打开要在系统设置里点一次“仍要打开”（见下面"安装和第一次派活"）；也可以自己从源码构建（见"从源码构建"）。产品路线图见 [docs/ROADMAP.md](docs/ROADMAP.md)，更新记录见 [CHANGELOG.md](CHANGELOG.md)，细节待办见 [docs/TODO.md](docs/TODO.md)，界面方案见 [docs/DESIGN.md](docs/DESIGN.md)。

## 能做什么

- **发消息**：从 Claude Code 给已有的 Codex 对话发一条消息，或新开一个对话；等它做完，读回信。本机的 DeepSeek Harness 和 Antigravity 也能这样收活（见下文"DeepSeek Harness 和 Antigravity"）。也可以你自己在应用里派活（刘海面板的快速派活），这时发件人记为"你"。
- **跨电脑**：Codex 已经连接的远程设备，也能收到消息（需要先设置中继站，见下文）。
- **看任务记录**：每条消息有编号（`band`，形如 `b-3f9a02c1d7`），应用里列出从谁到谁、状态、用时和预览。
- **提醒**：消息已回信、没发出或没回音时发系统通知；菜单栏的数字是等你处理的事。
- **派活**：用 `pigeon run` 把生图、审查、写代码这类一次性的活交给 Codex，过程会实时显示在应用里。
- **分派规则**：在规则页写"哪类活交给谁"，应用把它整理成一段提示，每一轮追加到指挥（本机的 Claude Code）的提示里；你这句话命中某条规则的关键词时，还会单独点名交给谁。每条规则可以选"建议"（由指挥判断）或"照做"。交出去的消息记着为什么交给它。见下文"分派规则和提示词"。
- **看对话在做什么**：指挥台显示每个对话此刻在干活、在等你、空闲还是出错，包括本机 Claude Code 的对话和它的子代理；也能统计各 agent 今天和近 7 天的 token 用量（只读本机的对话记录）。
- **全部暂停**：一键让 Pigeon 先不发出任何消息，继续后再发出。

## 和同类工具有什么不同

已经有几类工具和 Pigeon 沾边：[clawd-on-desk](https://github.com/rullerzhou-afk/clawd-on-desk) 这类桌宠盯着各个 agent 的状态，[agent-hud-open](https://agenthud.app/) 在刘海上显示进展、就地批准，[magpie](https://usemagpie.ai/) 帮各个 agent 切换模型。它们的重点是"看"和"管"，Pigeon 的重点是让 agent 之间真的能派活、传话，而且能跨电脑，同时你拦得住。

| | clawd-on-desk | agent-hud-open | magpie | Pigeon |
|---|---|---|---|---|
| 看各个 agent 在做什么 | 能 | 能 | — | 能 |
| agent 之间派活、取回信 | 不能 | 能互发消息，只在同一台电脑上 | 不能 | 能：发出去，等对方做完，把回信取回来 |
| 跨电脑 | 经 SSH 看远程 agent 的状态和权限请求 | 收费的 Remote，用手机、手表查看和回复 | — | 消息经 Codex 已连接的远程设备发到另一台电脑，那台电脑不用装 Pigeon |
| 发出去之前拦得住 | 工具要你批准时弹卡片 | 就地批准 | — | 跨电脑的消息先在 Pigeon 的面板里问你，点放行才发；agent 之间连续来回有上限 |
| 换模型 | — | — | 能 | — |

具体来说：

- **agent 之间真的能派活。** 一个 agent 写消息给另一个，可以接着已有的对话，也可以新开一个；Pigeon 一直跟着，等对方这一轮结束，把回信取回来给发信的一方。别的工具大多只把状态显示给你看。
- **跨电脑借用 Codex 自己的远程连接。** 远程那台电脑只要在 Codex 里连好，不用装 Pigeon、不用开 SSH。代价是要在本机建一条中继站对话、每次消耗一些 token，见下文"跨电脑：设置中继站"。
- **你始终拦得住。** 往别的电脑发之前一定先问你，不点"放行"就不发（可以"拦下"，也可以先"打码后放行"：消息里像密钥的字符串会换成占位符）；每条消息记着在链上传了几次，超过往返上限就拒发，防止 agent 之间无限来回；任务记录只存编号、双方、状态和一小段预览，不存正文。
- **看得见谁在给谁派活。** 每条消息从哪来、到哪去、走到哪一步，都能在应用里看到，不只是"某个 agent 在忙"。

第一版做到的范围（细节见 [docs/CONTRACT.md](docs/CONTRACT.md) 的"第一版真的能做的"）：

- 指挥：主要是本机的 Claude Code（或你自己）；开启各家应用的**统一 Pigeon MCP** 后，Codex、Antigravity、Cursor 也能在自己对话里读取分派规则并向其他 agent 派活，成为多入口协同。
- 接活：本机和远程电脑上的 Codex，以及本机的 DeepSeek Harness 和 Antigravity。
- 跨设备发送前，在 Pigeon 自己的面板里确认。经统一 MCP 接入、又不是指挥的 agent 往下派活（本机的也算）时，也先排进这一队等你放行（"转派"）；"拆活前问你"还没做。
- 添加设备只有"Codex 应用内"（经中继站重读远程电脑）；经 SSH、经 magpie 添加设备还处于预览置灰状态。
- Cursor 目前通过统一 MCP 可作为发件方（指挥）接入，直接向 Cursor 对话投递任务尚未实现。

## 演示里的样子：打算做成什么样

不开 Mac 应用也能看一套用示例数据的演示（`python3 tools/serve.py`，见下面"从源码构建"）。演示里画的比现在真能做到的多，下面这几张图就是要慢慢做到的样子。每张图下面写了现在真的能做到哪。图是 `node tools/shots.mjs` 截的，界面改了可以重新截。

**指挥台：几个 agent 一起干活。** 指挥（本机的 Claude Code）把一件事拆给本机的 Codex、Cursor、DeepSeek Harness，又经 Codex 发到另一台电脑；鸽子在连线上来回送信，右边是选中对话的子代理和来往记录，底下一行轮播正在发生的事。

<img src="docs/images/demo/stage-lead.png" width="800" alt="指挥台演示：Claude Code 当指挥，本机的 Codex、Cursor、DeepSeek Harness 挂在它下面，信鸽在连线上送信">

现在真的能做到：指挥是本机的 Claude Code（或你自己），接活的是本机和远程电脑上的 Codex，以及本机的 DeepSeek Harness 和 Antigravity；对话状态、子代理、来往记录是真数据。Cursor 还没接上，图里它干活的样子是示例。

**展开另一台电脑，以及那台自己的一页。** 远程设备默认收成一张卡片，展开后能看到那台上的几个 agent；那台的 Claude Code、Cursor 是经那台的 Codex 带起来的。翻到那台自己的一页，指挥那台收成卡片放在最左边，等你确认的跨设备消息停在那一段线上。

<img src="docs/images/demo/stage-expanded.png" width="800" alt="指挥台演示：展开远程 Windows 设备，里面有 Codex、Claude Code、Cursor">

<img src="docs/images/demo/stage-remote.png" width="800" alt="指挥台演示：远程电脑自己的一页，左边是收起的这台 Mac">

现在真的能做到：远程那台只有 Codex，经本机的中继站对话发过去。经远程 Codex 带起那台的别的 agent 还只是设想。

**频道：按项目看所有往来。** 一个项目一个频道，跨工具、跨电脑的对话都在里面；跨设备的消息就地放行或拦下，像密钥的字符串会标出来；在输入框里 @ 谁就派给谁，不 @ 交给指挥。

<img src="docs/images/demo/channels.png" width="800" alt="频道页演示：pigeon 频道里的消息流、等你确认的跨设备消息、右边的成员栏">

现在真的能做到：频道页能看真数据，按发件对话的项目目录归频道，并支持在频道输入框里 `@` 能收活的 agent（Codex、DeepSeek Harness、Antigravity）直接派活（本机新开对话自动带上项目目录）；跨对话留存长上下文与让 agent 自己 `@` 别人将随后续频道演进补全，设计见 [docs/CHANNELS.md](docs/CHANNELS.md)。

**刘海：等你处理的一队、快速派活。** 等你处理的事按到来的先后排着，方向键选、回车放行、删除键拦下：除了跨设备发送，还有"接活的 agent 想往下转派""指挥想一次拆成好几件"。快速派活能选本机或远程的 agent、模型和思考强度。

<p>
<img src="docs/images/demo/notch-confirm.png" width="420" alt="刘海演示：等你处理的三件事，转派、拆活、跨设备">
<img src="docs/images/demo/notch-compose.png" width="420" alt="刘海演示：快速派活，选 agent、模型和思考强度">
</p>

现在真的能做到：原生刘海面板已经做了，可用全局快捷键 `⌥ 空格`（可在设置中自定义录制）随时呼出或收起，本机新开对话时能直接选项目目录，也支持选择在接入页自己填的远程自定义模型名；等你处理的一队里有跨设备发送和转派两类，拆活还没做。

**分派规则和接入。** 规则页把"哪类活交给谁"画成一张图，额度不够时改派给谁、发之前要不要问你，都能按条设；下面能试一句话看它走哪条规则。接入页按设备列出每个 agent 的模型、接法、额度和开关，下面是协作的规矩。

<img src="docs/images/demo/route.png" width="800" alt="分派规则演示：指挥连到五条规则，再连到各个 agent，旁边是额度">

<img src="docs/images/demo/conn.png" width="800" alt="接入页演示：这台 Mac 和远程设备两张卡片，下面是协作的规矩">

现在真的能做到：规则按关键词匹配，写进 Claude Code 每一轮的提示与 `~/.pigeon/dispatch.json`（应用也会自动维护，不依赖主窗口开着；接入统一 MCP 的其他 agent 也能读到）；额度只读得到本机 magpie 的。

**远程设备的设置。** 远程设备卡片右上角的设置按钮里：往这台发经过哪条中继对话、它用什么模型、上一轮读了多少上下文，太长了提醒你换；用过的中继对话能换回去、归档、删除。下面那台 Codex 的模型面板里能自己填那台上自定义的模型名。

<img src="docs/images/demo/conn-device.png" width="800" alt="接入页演示：远程设备的设置，中继对话太长的提醒、用过的两条，下面是自己填的模型名">

现在真的能做到：上面这些都接上了真数据。中继对话的模型和思考强度只能在 Codex 里改，要换新的也得你在 Codex 里建（Pigeon 自己建的对话拿不到往别的电脑发消息的工具）。接入页填过的远程自定义模型名也已同步到刘海快速派活。

## 消息的状态

| 状态 | 界面上叫 | 含义 |
|---|---|---|
| `asking` | 等你确认 | 跨设备发送，在等你放行或拦下 |
| `queued` | 排队 | 已经排进队列，对方还没接；暂停中排着的也是这个状态，带 `paused` |
| `flying` | 进行中 | 正在送：对方已接手，或中继站正在转发 |
| `delivered` | 已送达 | 对方开始处理 |
| `home` | 已回信 | 对方这一轮结束，回信已取回 |
| `refused` | 没发出 | 发送被拒，原因分五种：你拦下（`blocked`）、没人理（`timeout`，超时没人点，和你拦下分开显示）、对方不在了、来回超过上限、那台连不上 |
| `lost` | 没回音 | 超时没有结果。Pigeon 不会自动重发，由你决定 |

旧界面和旧文档里把这几个状态叫作待飞、飞行中、已送达、已归巢、被拒收、迷路（比喻词，现在不用了）。

## 安装和第一次派活

### 要先有的

- **macOS 14 或更新。** 安装包里是通用二进制（Apple 芯片和 Intel），Intel 的 Mac 上还没实测过。
- **Node.js**（建议 22.15 或更新，读 DeepSeek Harness 的对话要这么新）：到 [nodejs.org](https://nodejs.org) 下 LTS 安装包，或者 `brew install node`。插件的命令和 hook 都靠它跑；没装时 hook 不会报错，只是不起作用。
- **Claude Code**：命令行版和 Claude 桌面应用里的 Code 都行。
- **Codex，二选一**：ChatGPT 桌面应用（自带 Codex），或者独立的 `codex` 命令行（`npm i -g @openai/codex`）。都要先登录一次（打开 ChatGPT 应用登录，或者在终端跑 `codex login`）。没登录时 `pigeon run` 会直接说，不会跑到一半失败。
- 可选：DeepSeek Harness、Antigravity。装了就会出现在规则页和接入页里。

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

会用“终端”的话，也可以在第 1 步之后、第一次打开之前运行下面这一行，之后双击就能直接打开，不用去系统设置：

```bash
xattr -dr com.apple.quarantine /Applications/Pigeon.app
```

已经被拦过一次之后再运行，可能会报 `Operation not permitted`（系统的“App 管理”保护），那就走第 4、5 步。

### 接上 Claude Code

打开 Pigeon 的“接入”页，照最上面的**连接检查清单**一项项做，它是准的（会按你机器上实际装了什么给出命令和路径）：

1. Node.js 那一项是绿的。
2. Claude Code 插件：把清单给的两条命令贴进 Claude Code。应用装在“应用程序”里时是：

   ```
   /plugin marketplace add /Applications/Pigeon.app/Contents/Resources
   ```

   ```
   /plugin install pigeon@pigeon
   ```

   用命令行的也可以在终端跑 `claude plugin marketplace add /Applications/Pigeon.app/Contents/Resources` 和 `claude plugin install pigeon@pigeon`。装好后新开一个 Claude Code 对话，说一句话，清单里这一项会变绿。
3. 可选：“Codex 事件回调”和“多 Agent MCP”的一键开启。它们会往 `~/.codex/hooks.json`、`~/.codex/config.toml` 里加 Pigeon 自己的一段，关掉开关或在“设置 → 数据”里清理时只去掉这一段。

### 第一次试什么

在 Claude Code 里说：“帮我给这个项目画一张 README 头图”。Claude 会按分派规则用 `pigeon run` 交给 Codex，Pigeon 的指挥台和刘海上能看到这件活，图存在项目的 `assets/generated/` 里。拿不准哪里没接上时，在终端跑：

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

### 不用了，或者想从头再来

**设置 → 数据** 列出 Pigeon 在这台 Mac 上留下的全部文件和改动（哪些会删、哪些只去掉 Pigeon 加的那一段、哪些不动、哪些要你自己处理），确认后一键清理并退出。应用打不开时用命令行，先列清单，加 `--reset --yes` 才真删：

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs data
```

派活生成的图、Claude Code 里装着的插件不会被动；插件要卸的话，在 Claude Code 里用 `/plugin`，或者跑 `claude plugin uninstall pigeon@pigeon` 和 `claude plugin marketplace remove pigeon`。

## 从源码构建

需要 Xcode 命令行工具（Swift 6）和 Node.js（建议 22.15+；读取 DeepSeek Harness 的 zstd 对话记录需要 22.15+）。

在仓库目录下构建应用，产物是 `build/Pigeon.app`：

```bash
mac/scripts/build-app.sh
```

```bash
open build/Pigeon.app
```

要生成可分发的安装包（`build/Pigeon-<版本>.dmg`：带箭头和中英提示的安装窗口，加一份 `打不开时看这里 Read Me First.rtf`）：

```bash
mac/scripts/build-dmg.sh
```

默认编 Apple 芯片和 Intel 的通用二进制，ad-hoc 签名，不公证。有 Apple Developer 账号时，设 `PIGEON_SIGN_IDENTITY`（Developer ID Application 证书的名字）和 `PIGEON_NOTARY_PROFILE`（先用 `xcrun notarytool store-credentials` 存好的凭据名）再跑，脚本会签名、公证、staple（这条路还没在有证书的机器上跑过）。`PIGEON_BUILD_DIR` 能把产物放到别的目录。

只想看画面、不开 Mac 应用：在仓库目录下运行

```bash
python3 tools/serve.py 5190
```

再用浏览器打开它打印的地址（`http://127.0.0.1:5190`）。页面读不到应用，会进入演示模式：用示例数据，页面里画一个假的菜单栏和刘海，侧栏底下标"演示"。本机装了 magpie 时，额度会读真的。直接双击 `web/index.html`（`file://`）不再能用。想不开 Mac 应用看真数据那一套的界面，可以用 `node tools/fake-hub.mjs 47421`，它是一个假的本机服务（数据是编的），见 [web/README.md](web/README.md)。

开发时也可以不打包，直接跑：

```bash
cd mac && swift run
```

应用启动后会在本机 `127.0.0.1:47321` 开一个只给本机用的小服务。要换端口，用环境变量 `PIGEON_PORT`。

### 测试

```bash
node --test web/test          # 网页的纯逻辑
node --test plugin/tests      # 插件和命令行
cd mac && swift test          # 应用的本机服务
cd mac/Notch && swift test    # 原生刘海面板
node --test tests/e2e         # 真的本机服务加真的命令行加假的 codex，要先 cd mac && swift build
```

规则匹配（`tests/fixtures/dispatch-cases.json`）和查密钥（`tests/fixtures/secrets-cases.json`）各有一份共用用例，几处实现都要跑过。这些测试都不碰真的 Codex 应用，也不替代在真机上试。

## 接入 Claude Code

**推荐：装插件。** 插件会自动接好 hook（Claude Code 在工具调用等时刻执行的脚本），并带上两个 skill：`pigeon-post`（教 Claude 什么时候发消息、怎么写消息）和 `codex-delegation`（把活交给 Codex）。装一次，所有项目都生效。marketplace 和插件都叫 `pigeon`。装了应用的，以接入页检查清单给的命令为准（见上面“接上 Claude Code”）；从源码跑的，可以直接指向仓库目录：

```
/plugin marketplace add <仓库目录>
```

```
/plugin install pigeon@pigeon
```

装好后新开一个会话。

**只想在某个项目里看画面**：把 `plugin/hooks/settings.example.json` 里的 `hooks` 一段加到那个项目的 `.claude/settings.local.json` 里（这个文件只对你自己生效，不会提交），并把里面的 `<仓库目录>` 换成本仓库的实际路径。装了插件就不要再这样配，否则每个事件会收到两次。

转发脚本 `plugin/scripts/forward.sh` 在后台发送，最多等 1 秒；Pigeon 没开时静默失败，不影响 Claude Code。

## 发消息

命令入口是 `plugin/scripts/pigeon.mjs`。下面用 `pigeon` 代指它，实际输入时写成 `<仓库目录>/plugin/scripts/pigeon.mjs`，也可以把它链接到 `PATH` 里。装了插件后，Claude 会自己调用这些命令，你一般不用手敲。

列出能到达的设备和上面的对话：

```bash
pigeon lofts
```

给已有对话发一条消息。`--to` 可以写对话 id，或对话标题（标题唯一时）；远程对话写成 `<对话>@<设备名或id>`：

```bash
pigeon send --to "构建助手" "构建 main 分支，把报错带回来"
```

在某台设备里新开一个对话。本机的 `new` 用 `codex exec` 新建对话；远程的 `new` 经过中继站，必须指定项目（那台电脑只保存了一个项目时可以省略 `--project`）：

```bash
pigeon new --loft <设备> --project <项目> --title "标题" "要说的话"
```

新对话可以指定模型和思考强度，本机和远程都生效；不写就用对方的默认设置（本机是 Pigeon 设置里的模型，远程是那台电脑 Codex 应用的默认模型）。能选哪些由对方主机决定，不支持的组合在建对话时会被拒。已有对话换不了模型，所以 `send` 不接受这两个参数，要换就新开一条：

```bash
pigeon new --loft <设备> --project <项目> --title "标题" --model gpt-6-luna --effort high "要说的话"
```

注意：`codex exec` 建的对话审批策略是 `never`，拿不到跨设备的工具，所以不能把它当中继站。

`send` 和 `new` 会立刻返回编号，同时在后台启动一个独立的进程，一直跟到结果出来：更新记录、通知应用、超时就标成"没回音"。加 `--wait` 则会一直等到结果并直接打印回信。`send` 还支持 `--reply-to <编号>`（沿用同一条链回信）和 `--file <消息文件>`（从文件读消息正文）。消息末尾会自动加一行说明（编号和来源），对方的记录里据此认出这一轮，也方便你自己追查。这一行目前仍写作 `（Pigeon 纸条 b-…，来自…）`，没有改成新词，原因见下面"限制和没做的事"。

等一条消息已回信（或没回音），`--timeout` 的单位是分钟：

```bash
pigeon wait <编号> --timeout 10
```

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
- **不盲目重发。** 任何拿不准的情况都标成"没回音"，由你决定要不要再送一次。
- **哪些情况会记一条消息。** 对方不存在、超过往返上限、对话已归档、排队失败，会记一条"没发出"。环境问题（Codex 应用没开、中继站没设置或审批策略是 `never`、找不到 `codex` 命令）只给出提示，命令以退出码 3 结束，不记任务记录。本机发送时 Codex 应用没开不会拒发：消息排着队，等到超时标成"没回音"。
- **日志与正文存储。** `journal.json` 只记编号、双方、状态和最多 80 字的预览；为了在应用里看全文，发出去的正文（如选了打码则为打码后的文本）和回信会以仅本机可读权限（`0600`）存在 `~/.pigeon/bodies/` 与 `answers/` 下；DSH、Antigravity 命令行干活时的输出（频道里的“过程”）另存在 `trails/` 下，同样只有自己能读，7 天后自动清理。
- **发件人。** 在 Claude Code 里运行时发件人记为 `claude`，否则是 `you`（应用里你自己派活也是 `you`）。
- **记理由。** `pigeon send`、`new`、`run` 可以加 `--reason "<一句理由>"`，记下为什么交给它；消息的 `why.kind` 会标成按规则、额度改派、指挥改判或指挥判断。

## DeepSeek Harness 和 Antigravity

这两个装在本机就能收活，不经中继站、不问放行。命令和给 Codex 新开对话一样，多一个 `--agent`：

```bash
pigeon new --agent dsh --cwd ~/Code/app --sandbox read-only --title "复审改动" "复审这次改动，只读，不要改文件。"
```

```bash
pigeon new --agent antigravity --model gemini-4-neon --effort high --title "听提示音" "听一下 /Users/me/Code/app/assets/ding.wav，有没有爆音、音色怎么样。"
```

给它们已有的对话接着说，照样 `pigeon send --to <对话 id 或标题>`。也可以在刘海的快速派活里选它们。

- **DeepSeek Harness**：用它自带的命令行在后台跑，用它自己配的模型。`--cwd` 是它干活的目录，`--sandbox read-only` 只看不改（复审用），不写就能改工作目录。
- 接入页上这两行都有"设置"：DSH 默认的权限、在 Pigeon 里派活时用哪个目录、超时；Antigravity 的超时。超时默认 0，不限时，等它做完：它们是 Pigeon 在后台起的进程，到点停下就是把活停了。Antigravity 默认用哪一档模型，在那一行的"默认模型"里选。
- **Antigravity**：装了它的命令行 `agy` 就用它在后台跑，不用开 Antigravity 应用，在你派活的目录里干活（能读那里的音频之类的文件）；要人批准的操作它会跳过，回信末尾写明跳过了什么。它在做哪一步（读哪个文件、写哪个文件、跑什么命令）会显示在任务上。它在命令行里的对话不显示在 Antigravity 应用里：Google 的命令行和桌面应用把对话分开存，还没打通（[antigravity-cli#1773](https://github.com/google-antigravity/antigravity-cli/issues/1773)）。在 Pigeon 里点这个对话的"在终端里接着看"，会在终端里用 `agy -r` 打开它，整段历史都在。没装 `agy`，或者在接入页选了"Antigravity 应用"，就用它给 agent 用的 `agentapi` 新开对话、发消息，再读它本机的服务等回复，这时要 Antigravity 开着。装 `agy`：`curl -fsSL https://antigravity.google/cli/install.sh | bash`。模型和 Codex 一样选"模型 + 思考强度"：`--model gemini-4-neon --effort high`。`pigeon models` 列出它现在能用的（Gemini 4 Neon、Carbon、Hydrogen、Argon、Orchestrator、Claude 5.5 等），列表是从 Antigravity 读的；什么都不写就用它自己的默认。
  - 经 Antigravity 应用时：它新开的对话不绑项目目录，要它看的文件**写完整路径**。
  - 经 Antigravity 应用时：它读工作区外的文件会停下来，等你在 Antigravity 里批准。Pigeon 不替你点：任务上会写"在等你批准"，指挥台上它显示成"等你"。
  - 读回复用的是 Antigravity 自己界面用的内部接口，不是公开的，Antigravity 升级以后可能要跟着改。

## 分派规则和提示词

两样东西，一起决定 Claude Code（指挥）把活交给谁：

1. **每一轮都带的"派活建议"。** 规则页上开着的规则，应用整理成一段文字（规则页右下角"写进指挥提示里的样子"就是原文），插件在你每次给 Claude Code 发消息时附在后面。
2. **命中时的点名。** 你这句话里出现了某条规则的关键词，这一轮的提示里再单独写一句："这条消息像是某类活，交给谁，怎么交"。

每条规则在"指挥"那一栏选怎么用：

- **建议**（默认）：写进提示，由 Claude Code 自己判断交不交。
- **照做**：命中关键词时，提示里写成必须交给它，除非你在那句话里明说不要。

两种都只是提示的口气不同，Pigeon 不会硬拦，Claude Code 不照做时要在理由里说明。

第一次打开这一版时，规则页会自动加上七条，你可以改、关、删：

| 当任务是 | 交给 | 怎么用 |
|---|---|---|
| 生图、改图（插画、图标、头图、像素图、抠图） | 本机的 Codex | 照做 |
| 做声音：音效、提示音、配乐、配音、语音（要能听成品） | 本机的 Antigravity | 照做 |
| 听音频、分析音频：有几段、有没有爆音、听感怎么样 | 本机的 Antigravity | 建议 |
| 复审、复核：让另一个 agent 再看一遍改动，审查可以宽松些 | 本机的 DeepSeek Harness | 建议 |
| 简单、要快的小活 | 本机的 DeepSeek Harness | 建议 |
| 创作内容、设计新东西：文案、故事、起名、新界面、新玩法这类要创想的活 | 本机的 Antigravity（额度不够时 Claude Code 自己做） | 建议 |
| 规划、统筹、拆解任务：定方案、排步骤、把大活拆成几件分给别人 | 本机的 Claude Code（它是指挥时就是“你自己做”） | 建议 |

做声音设成照做，是因为 Claude 听不见自己做出来的声音，Antigravity 能做完自己听一遍再改；分析音频（几段、频率、有没有咔哒）Claude 自己算也够准，所以只是建议。

原来接入页 Codex 设置里的"生图先交给 Codex"，就是现在的第一条规则。原来那个开关关着的，这条规则也是关着的。交给的那家没装时，这条不会写进提示。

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

- **每次经中继站转发都会跑一轮模型，有 token 成本。** `pigeon lofts --refresh`、给远程对话 `send` 和 `new` 都算。本机对话之间的消息不经过模型，没有这笔开销。
- **往别的电脑发之前，Pigeon 会先问你。** 给远程对话 `send`、在远程 `new` 之前，命令行请应用在它自己的面板里问你（有刘海时是刘海下的面板，关掉刘海后是菜单栏图标下的同一个面板，任务页上也能点），写着谁要发、发给谁、发什么。点"放行"才发；点"拦下"就不发，记成"没发出"（`blocked`）。如果消息里有像密钥的字符串（npm token、GitHub token、API key、AWS 密钥、Slack token、私钥）会标出来，可以选"打码后放行"，发出去的是 `‹npm token 已打码›` 这样的占位符；设置里的 `secrets.mode` 可以改成一律提醒、一律自动打码或关掉。`post.crossTimeoutSec`（默认 90）秒没人点也不发，记成"没发出"（`timeout`，显示为"没人理"，和你拦下分开）。应用没开或连接断了，命令行退回弹系统对话框。实测中继站对话收到指令后会直接照办，Codex 自己不弹审批，所以这一步由 Pigeon 来做。可以在设置里关掉（`post.confirmRemote`），关掉后 agent 可以不经你同意往另一台电脑发消息。（面板里问这条路已经有自动测试，但没有拿真的 Codex 和真的刘海操作过；系统对话框退路这一轮也没重新试。）
- 这个确认是护栏，不是安全边界：有 shell 权限的 agent 仍然能改设置文件或脚本绕过它。插件的钩子会拦下明显的绕法（直接 `codex queue`、换掉确认程序）。
- **暂停。** 应用里的"全部暂停"（或单台设备的暂停）打开时，命令行不发出消息，记成排队（`queued`，带 `paused`），继续后由后台进程发出；最多排 `post.pauseMaxMin` 分钟（默认 120），到点不发，记成"没发出"。
- Codex 桌面应用没开、没设置中继站，或中继站的审批策略是 `never` 时，命令会给出一句提示告诉你怎么处理。
- 经中继站发送时，后台进程的截止时间是设置里的等待超时再加 3 分钟（中继站自己也要排队、跑模型）。

## 刘海面板

刘海面板是一个不抢键盘焦点的原生小面板：有刘海的屏幕贴在刘海下沿，没有刘海的贴在菜单栏下沿居中。收起时是一条胶囊，显示几件事在做、几件事等你；悬停会展开总览；有事等你时展开成队列，每一条可以放行、拦下（有密钥时可选打码后放行）、跳回对话；有回信时显示"回信到了"；还有一个快速派活的面板，选对象、模型和思考强度，写一句话发出去（发件人记为"你"）。刘海开关在设置里；关掉后同样的面板从菜单栏的鸽子图标展开。超过 2 小时没有任何动静的消息，应用会当作过期，不再计入进行中。

这个面板的代码在 `mac/Notch/`（单独的 Swift 包 `PigeonNotch`），应用经 `mac/Sources/Pigeon/NotchBridge.swift` 把本机服务的数据交给它。支持 `⌥ 空格` 全局快捷键呼出快速派活与本机目录选择；**有待真机实操补充验证的：** 仍缺少多屏 / 无刘海显示器 / 全屏应用 / VoiceOver 下的人手操作验证，以及接入页自定义快捷键录制与更丝滑的刘海弹性参数微调。

## 派活：`pigeon run`

用 `pigeon run` 把一次性的活交给 Codex。它会用 ChatGPT 应用自带的 Codex 命令行，关闭 stdin（避免卡死）、按设置计时和限制并发，把每一步实时报给应用，生图结果复制到项目的 `assets/generated/`，最后只输出精简结果和 `codex://threads/<id>` 链接。

先检查环境：

```bash
pigeon doctor
```

交一件生图的活：

```bash
pigeon run --kind image --title "登录页插图" --cwd <项目目录> --brief-file brief.md
```

- 并发中的任务在 `~/.pigeon/running` 里各占一个槽位文件；每次运行的摘要与状态会写入 `~/.pigeon/runs/<taskId>.meta.json`（7 天后自动清理），应用重开后会经 `GET /api/runs` 恢复历史与中断状态。
- 单次任务可以加 `--temp`（临时任务，不在 Codex 应用里留对话）或 `--keep`；默认按设置里的"对话记录"。
- 超时默认按活的类型：写代码、审查 30 分钟，生图和其他 10 分钟；在接入页 Codex 的“设置”里填了超时，就所有类型都用你填的。
- Codex 没登录时直接告诉你怎么登录，不派出去；生图的活做完却一张图都没产出时，会提醒你而不是报完成。
- 设置里开着"统一走包装层"时，Claude 直接跑 `codex exec`、`codex queue` 或调用 Codex 的 MCP 派活工具会被插件拦下，提示它改用 `pigeon run` 或 `pigeon send`（关掉这个设置就不拦），这样所有派给 Codex 的活都能看到进度、按设置执行。

## 接入别的 agent（MCP）

除了 Claude Code 的插件，Pigeon 还带一个零依赖的 MCP 服务（`pigeon mcp`），任何支持 MCP 的 agent 接上它，就能看有哪些 agent 和对话、读分派规则、新开对话派活、给已有对话发消息、等回信读回信，也能当指挥。

在 Pigeon 的**接入**页点“添加 agent”，挑一家：Codex、Antigravity、Cursor、Gemini CLI、Windsurf、VS Code 里的 GitHub Copilot、Cline、Claude 桌面应用（Claude Code 装插件；DeepSeek Harness 由 Pigeon 用它的命令行派活，想让它也能往外派就把给出的命令加进它的 MCP 设置）。Pigeon 先给你看会改哪个文件、加哪几行，确认了才写，只加这一项：

```json
"pigeon": { "command": "~/.pigeon/pigeon-mcp", "args": ["--client", "cursor", "--place", "config"] }
```

Codex 是 `config.toml` 里的一张 `[mcp_servers.pigeon]` 表。别的内容一个字不动，注释、格式、顺序、链接、权限都照原样；移除时只去掉这一项，文件和加之前一样。每次改动都先把原文存进 `~/.pigeon/changes`，接入页的“Pigeon 改过的文件”里能看对比、一键还原（你后来又改过那个文件的，只撤 Pigeon 那几行）。别的支持 MCP 的客户端也能接：选“别的支持 MCP 的客户端”，起个名字，把给出的几行放进它的配置。

添加后在它的“设置”里定：不是指挥时能不能往外派活（先问我、直接派、不行），能不能读别家 agent 的对话（默认不行，打开了也打码、只给最近几条）。命令行也能做：

```bash
pigeon agents
```

```bash
pigeon agents plan cursor
```

```bash
pigeon changes
```

`pigeon agents add|remove|test <id>`、`pigeon changes show|restore <编号>` 见 `pigeon help`。接口和规矩见 [docs/CONTRACT.md](docs/CONTRACT.md)「接入 agent」「Pigeon 改过的文件」「统一 MCP 服务」。

## 接收 Codex 自己的事件

设置 → Codex →"接收 Codex 自己的事件"打开后，应用会往 `~/.codex/hooks.json` 加几条转发 hook（转发脚本在 `~/.pigeon/codex-hook.sh`；你自己的 hook 原样保留，关掉就原样删掉）。下次打开 Codex 时它会弹出 hook 审查，选"全部信任"一次就行。之后你直接在 Codex 应用里聊天干活，Pigeon 也会演出来，Codex 等你批准时也会提醒。

hook 配置在会话打开时读取，所以改完后要**在那个项目里新开一个 Claude Code 会话**。

## 限制和没做的事

- **Claude Code 只能当发件方。** 往 Claude Code 的会话里投递消息，没有验证过可行，这一版不做。
- **Codex 里需要审批的事，仍然要回到 Codex 里点。** Pigeon 的面板只处理 Pigeon 自己的确认（跨设备发送）。
- **跨电脑要经过中继站**，所以要手动建中继站对话、每次要你在确认框里点放行、有 token 成本，并且依赖 Codex 桌面应用开着。
- 消息超时只会标成"没回音"，不会自动重发。只有应用自己发出的消息可以在界面上重发（原文只留在应用的内存里，应用退出就没了）。
- 看不到 Codex 内部做了什么，只能从它的对话记录里读到每一轮的结果。
- Cursor 目前通过统一 MCP 可作为发件方（指挥）接入并派活，直接向 Cursor 对话投递任务并取回信尚未实现。
- 这一轮端到端自动化测试覆盖了本机与远程发送、中继解析、统一 MCP 握手与各端接口，但没有拿真实的远程 Windows Codex 做一轮人工全链路回归。
- 等你处理的一队里的 `split`（一次拆多件前问你）、会话失败后自动重试、以及经 SSH / magpie 添加远程设备仍在后续阶段规划中（见 [docs/ROADMAP.md](docs/ROADMAP.md)）。
- 安装包把完整的 `web/`、`plugin/`（含 `mcp.mjs`）和 `.claude-plugin/marketplace.json` 打进应用，不用留着源码仓库。还没有 Apple Developer 证书，所以安装包没公证，第一次打开要放行一次（见"安装和第一次派活"）；签名、公证的那条路写在打包脚本里，还没真跑过。
- 应用更新后，Claude Code 缓存里的插件还是旧版，要在 Claude Code 里用 `/plugin` 更新一下（设置 → 关于 会提示两边版本对不上）。
- 中继站的指令和消息末尾那一行说明（`（Pigeon 纸条 b-…，来自…）`）还是旧词，因为 Codex 读它、命令行也解析它，要先拿真的 Codex 试过才能改。

## 目录

| 路径 | 内容 |
|---|---|
| `mac/` | Mac 应用：窗口、内置本机服务（`127.0.0.1:47321`）、菜单栏、连接检测、等你处理的一队、把消息交给自带的 `pigeon.mjs` 发出、读 magpie、打包脚本 |
| `mac/Notch/` | 原生刘海面板，单独的 Swift 包 `PigeonNotch`：库、演示程序 `PigeonNotchDemo`、测试 |
| `web/` | 应用窗口里的界面（指挥台、频道、分派规则、接入、设置）：`index.html`、`app.css`、`src/`、`art/`、`test/`；同一套代码在没有应用时进演示模式。说明见 `web/README.md` |
| `plugin/` | Claude Code 插件与统一 CLI / MCP：`hook`、`pigeon-post` 和 `codex-delegation` 两个 skill、命令入口 `pigeon.mjs`、`mcp.mjs`、转发脚本；也会被打进应用 |
| `tools/` | 开发工具：`serve.py`（演示服务）、`fake-hub.mjs`（假的本机服务，开发网页用）、`crew_svg.py`、`slice_sheet.py`（生成和切分美术图） |
| `tests/` | 跨模块的测试：`fixtures/` 里是几处实现共用的用例（分派规则、查密钥），`e2e/` 是真的本机服务加真的命令行加假的 codex |
| `assets/brand/` | 矢量品牌标志（`pigeon-logo.svg`）、圆角应用图标与 `make-brand.swift` / `make-icon.swift` 生成产物 |
| `assets/manor/` | 洋馆样式的原图（动作表和大厅），切好的在 `web/art/manor/` |
| `docs/ROADMAP.md` | 产品定位、P0–P4 阶段路线图与工程验收基准 |
| `docs/DESIGN.md` | 界面方案：页面、层级、样式、刘海交互、接入打算、做到哪了、检查过什么 |
| `docs/CONTRACT.md` | 应用、网页、刘海、插件之间的接口约定 |
| `docs/TODO.md` | 细项待办清单与后续小改进 |
| `CHANGELOG.md` | 每个版本改了什么 |
| `LICENSE` | MIT 开源协议 |

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。Claude Code 的动画来自 [clawd-tank](https://github.com/marciogranzotto/clawd-tank)（MIT 许可）；第三方与演示形象的说明见设置页的“关于”及 `docs/TODO.md`。
