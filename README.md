<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon 图标">
</p>

<h1 align="center">Pigeon（信鸽）</h1>

<p align="center">
  多 Agent 协作工具 · macOS 与 Windows（预览）<br>
  让指挥整理必要信息，把任务交给擅长它的工具，再把结果带回来。
</p>

<p align="center">
  <a href="https://pigeonai.dev/"><b>官网</b></a>
  ·
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>下载 macOS 版</b></a>
  ·
  <a href="docs/WINDOWS.md">Windows 版（预览）</a>
  ·
  <a href="#安装和第一次派活">安装</a>
  ·
  <a href="docs/GUIDE.md">使用说明</a>
  ·
  <a href="CHANGELOG.md">更新记录</a>
  ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/polang233/pigeon/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/polang233/pigeon?label=%E7%89%88%E6%9C%AC&color=e3262a"></a>
  <img alt="macOS 14+" src="https://img.shields.io/badge/macOS-14%2B-242426">
  <a href="#安装和第一次派活"><img alt="Node.js 22.15+" src="https://img.shields.io/badge/Node.js-22.15%2B-35734e?logo=nodedotjs&logoColor=white"></a>
  <a href="https://github.com/polang233/Pigeon/releases"><img alt="GitHub 发布附件累计下载次数，含重复下载" src="https://img.shields.io/github/downloads/polang233/Pigeon/total?label=%E7%B4%AF%E8%AE%A1%E4%B8%8B%E8%BD%BD&color=167a68"></a>
  <a href="https://github.com/polang233/Pigeon"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/polang233/Pigeon?style=flat&label=Stars&color=5262a6"></a>
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-347d39"></a>
</p>

你照常在 Claude Code 或 Codex 里说话，需要别家帮忙时交代一句。指挥台把几个项目的派发、回信和待确认事项放在一起。点一条任务，就能沿着右侧时间线看到谁接了哪一步、还在等谁。

<p align="center">
  <img src="docs/images/stage.png" width="960" alt="Claude Code 和 Codex 同时指挥，连接 Cursor、DSH、Antigravity、MiniMax 和远程设备，右侧显示转派和交回">
</p>

**先试着这样说**

> 页面上筛出了 8 笔账单，导出的 CSV 却有 42 笔。请通过 Pigeon 让 Codex 修复，只改导出和测试。请它并行找反重力复查筛选边界、找 DeepSeek 复查 CSV 转义，最后把结果汇总给我。

**留在你习惯的软件里。** 不用搬进新的工作台，也不用在几个窗口之间复制粘贴。比如你一直用 Claude Code，它需要帮手时经 Pigeon 派出去，再把结果取回原来的对话。接活的工具也在自己的环境里运行，用各自的登录、额度和权限。

**不用记每家怎么调用。** 指挥可以先查接入了哪些 agent、各自能接什么活，再参考你设的分派规则来选。你也可以直接点名，比如“让 Codex 画图”。

**贵的负责规划，便宜的负责动手。** 能力强的模型往往更贵，额度也更紧。可以让它拆任务、定标准和验收，把写代码、查资料这类活交给更便宜的模型。实际能省多少，取决于任务和各家的用量。

**多一个视角。** 换一家模型来复查或重新想一遍，常能看到原来那家忽略的问题。配图也能交给已启用图像工具的 Codex。

**只交接这一步需要的背景。** 指挥可以发目标、必要材料、操作范围和验收标准。接收方无需读取整个上游对话。默认禁止通过 Pigeon 读取其他 Agent 的会话正文。有项目权限的接收方仍可自行读取工作目录。

[安装应用](#安装和第一次派活)后，在 **接入** 选择指挥和接收方。建议先用“验证第一单”跑通派出、回信和取回。验证会发起真实任务，可能消耗额度。[验证步骤与排错](docs/GUIDE.md#验证第一单)

> 截图采用经典主题和示例数据，模型以各客户端实际提供的选项为准。

## 不适合的情况

**指挥理解错了，后面会跟着错。** 接收方通常只看得到指挥写的那份任务，看不到你的原话。

举个真实的例子。我想做一组“奶蛙”表情包，指的是网上很火的那个黄色奶龙的恶搞形象。Claude 不知道这个梗，自己设计了一只奶白色的青蛙，再交给 ChatGPT 去画。其实 ChatGPT 认识奶蛙，也画得出来，直接问它反而不会错。

遇到网络梗、特定形象或小圈子的说法，可以这样做：

- 让指挥照抄你的原话，不要改写，最好附上参考图。
- 先让接收方说说它的理解，对上了再动手。
- 让指挥派出前先把任务正文给你看。指挥在本机派活默认不会逐次问你，要在对话里说一声。
- 一家就能做好的事，直接找那一家，不必绕一圈。

## 分派规则：哪类活交给谁

<img src="docs/images/rules.png" width="860" alt="分派规则页：指挥连到七条规则，再连到各个 agent，右边是各家的订阅额度">

Claude Code 插件只在命中规则时给指挥简短提示。MCP 指挥可以按当前任务查询规则。每条可选“建议”或“照做”，你明确指定的对象优先。[默认规则](docs/GUIDE.md#分派规则和提示词)把生图交给 Codex、声音交给 Antigravity，建议由 DeepSeek Harness 复审。你可以改派、停用或删除规则。

规则可以指定额度偏低时的备选。在 **接入 → 用量** 查看任务状态、各家收发数量和本机 token。可手动刷新反重力的五小时和每周额度。连接 Magpie 后还能查看它已有的模型和订阅余量，默认仅查询。

<img src="docs/images/usage.png" width="860" alt="用环形图查看任务状态，对比各家收发数量、token 与订阅余量">

## 接入各家 agent

<img src="docs/images/connect.png" width="860" alt="接入页显示已添加的工具、指挥和各客户端的连接状态">

在“接入”点“添加 agent”，选择工具，核对将要修改的配置。**发件和收件可以分别开启。** 例如在 Antigravity 配好 Pigeon MCP 后，即使它不是指挥，也可以请它把编码任务交给 Codex。默认会先询问你。只想接一轮活的工具也可以只开 ACP。

| | 当指挥、往外派活 | 接活 |
|---|---|---|
| Claude Code | 装插件 | 单独启用本机 CLI，可只发文字，也可带项目目录（默认只读，改文件每次放行） |
| Codex（应用和命令行） | 添加，接 Pigeon MCP | 本机，以及 Codex 里连好的别的电脑 |
| DeepSeek Harness | Pigeon 启动它时默认附加 MCP | 本机，可以只读跑 |
| Antigravity | 添加，接 Pigeon MCP | 本机 |
| Cursor / Grok Build、Gemini CLI | 接 Pigeon MCP | 启用 ACP 后，本机单轮 |
| GitHub Copilot | VS Code 和 Copilot CLI 的 MCP 可分别接入 | Copilot CLI 启用 ACP 后，本机单轮 |
| Cline CLI、Qwen Code、Kilo Code CLI | 各自接入 Pigeon MCP | 启用 ACP 后，本机单轮分析 |
| OpenCode | 不支持 | 本机 ACP，默认单轮，可单独允许续聊 |
| MiniMax CLI | 不支持 | 本机单次文本，不能读写项目或续聊 |
| Pigeon（你自己派） | 在刘海或频道里派 | — |

[通过 ACP 接活](docs/GUIDE.md#通过-acp-接活)和通过 MCP 派活分别开启。Pigeon 会拒绝额外的 ACP 授权请求，命令行保留已有的项目权限。Windsurf、Cline 的 VS Code 插件和 Claude 桌面应用也能通过 MCP 派活。[Cline CLI、Qwen Code 和 Kilo Code CLI](docs/GUIDE.md#cline-qwen-和-kilo-的-cli) 的派活用替身程序测过，真实账号待验证。

要把新任务交给另一台电脑上已启用的 agent，在[接入 → 添加设备](docs/GUIDE.md#跨电脑ssh-派活)选择 SSH，然后回频道选择接收方。Mac 上已有的 Codex 远程对话仍可经[中继站](docs/GUIDE.md#跨电脑设置中继站)继续发消息。

## 直接问 Pigeon

首次启动时，读取接入列表可能需要一些时间。这期间可以先浏览频道。读取失败时点「重新检测」，无需重新安装客户端。

在 **频道 → Pigeon** 里输入“想在反重力里把代码交给 Codex”。助手会检查两端入口和派发权限。普通发件人不用升为指挥。保留“先问我”，每次派活前都由你放行。

还可以试试“让 Claude Code 遇到生图时交给 Codex”。先预览规则、检查关键词，再决定是否试画。Mac 版可以检查收件箱的图片，打开缩略图、核对尺寸，最后由你验收。

默认由本机处理。可选文字顾问每次只收到你确认的问题和状态项。使用 Magpie 模型需要单独启用，实际计费由模型服务商决定。Grok Build 的本机 CLI 可以复制模型配置片段，云机仍使用自己的账号和模型。详见[配置助手](docs/GUIDE.md#pigeon-配置助手)、[Grok Build](docs/GROK-BUILD.md)和[云端验收](docs/CLOUD-MACOS.md)。

## 在频道里核对一次交接

<img src="docs/images/channels.png" width="960" alt="账单频道里，Codex 收到两项复查结果后交回修改，下一项跨月测试正在进行">

两项复查分别交回。反重力确认清除筛选后能恢复全部 42 笔，DeepSeek（DSH）确认重新导入 8 笔时，备注里的逗号和引号都保留了。展开 Codex 的回信可以核对改过的文件。下方还有一条正在跑的跨月测试。

在输入框用 `@` 添加收件人，按需选择模型和思考强度。同名项目有多个目录时，先选明工作位置。转交回信时可以剪掉无关段落，只把需要的部分放进草稿。

指挥核对回信、实际改动和测试结果后，可用 `pigeon_check` 或 `pigeon check` 记下通过或退回。你也可以从任务详情的更多菜单验收或撤销。变更摘要可能包含其他人的改动。原对话关了，点“复制接回指令”让这台 Mac 上的新对话读回留存的结果。

### Windows 项目选择与回信

示例里有两个同名项目。切换目录后，频道会保留草稿，等你重新确认收件人和目录再发出。见 [Windows 使用说明](docs/WINDOWS.md#从空白目录发第一单)和[实测记录](docs/VM-TESTS.md#wwindows)。

<img src="docs/images/windows-project-draft.png" width="49%" alt="Windows 频道保留草稿并提示重新选择收件人与项目"> <img src="docs/images/windows-project-reloaded.png" width="49%" alt="Windows 频道显示选定项目的回信时间线">

## 刘海面板：不开窗口也知道

<p>
  <img src="docs/images/notch-overview.png" width="49%" align="top" alt="展开刘海查看导出任务的实现和复查结果">
  <img src="docs/images/notch-compose.png" width="49%" align="top" alt="刘海里的快速派活：选本机或远程的 agent、模型和思考强度">
</p>

鼠标移到刘海上即可查看进度，收到回信时有提示。没有刘海的屏幕也能从菜单栏打开。面板挡住其他应用时，在 **设置 → 外观 → 刘海 → 展开宽度** 选择“紧凑”。

按 `⌥ 空格`（设置里能重录）呼出快速派活：选 agent、模型和思考强度，写一句话就发出去。不想要刘海就关掉，同一个面板改从菜单栏图标展开。

在 **设置 → 外观 → 刘海** 里可以切换灯效。下面是同一件任务进行时的四种样式。

<table>
<tr>
  <td width="50%" valign="top"><img src="docs/images/notch-bars.png" width="400" alt="分段横条"><br><b>分段横条</b><br>每个 Agent 占一段，颜色和顺序可以自己定。</td>
  <td width="50%" valign="top"><img src="docs/images/notch-aurora.png" width="400" alt="流光"><br><b>流光</b><br>渐变光沿边缘流动，余光就能看到动静。</td>
</tr>
<tr>
  <td width="50%" valign="top"><img src="docs/images/notch-pixel.png" width="400" alt="像素流光"><br><b>像素流光</b><br>像素块沿边缘逐格移动，节奏更明显。</td>
  <td width="50%" valign="top"><img src="docs/images/notch-off.png" width="400" alt="关闭灯效"><br><b>关闭灯效</b><br>只留两侧的状态提示。</td>
</tr>
</table>

想减少干扰，可以把“什么时候亮”设为“有动静才亮”。有事等你处理时，流光会加速并带上红色。

## 放行和拦下

<p align="center">
  <img src="docs/images/notch-approve.png" width="440" alt="刘海里等你处理的一队：一件转派展开着，下面有拦下和放行">
</p>

往另一台电脑发消息之前，Pigeon 默认先在刘海里问你：谁要发、发给谁、发什么。鼠标停在面板上时，回车放行，删除键拦下；内容里有像密钥的字符串（npm token、GitHub token、API key 之类）会标出来，可以打码后再放行。90 秒没点就不发。经 Pigeon MCP 接进来、又不是指挥的 agent 想往外转派，默认也排进这一队等你（每家可以改成直接派或不行）。

同一条消息链默认最多传递 10 次。“全部暂停”让新消息先排队，继续时会重新检查权限。已经开始的任务可能仍在运行。

## 改别人的配置，先给你看

<img src="docs/images/changes.png" width="860" alt="Pigeon 改过的文件：Cursor 的 mcp.json 展开着对比，原来的注释和别的服务都在，只多了 pigeon 这一项">

单独启用 ACP 接活不会改 MCP 配置。需要写入配置时，Pigeon 会先展示文件和差异。你确认后，它才会添加自己的条目。

默认把改动前的文件备份到 `~/.config/pigeon/changes`。“Pigeon 改过的文件”里能看对比、一键还原；你后来自己又改过那个文件的，还原时只撤掉 Pigeon 那几行。哪天不用了，**设置 → 数据** 列出 Pigeon 在这台 Mac 上留下的全部文件和改动，确认后一并清理并退出。

## 细节

- **任务记录保存在本机。** 默认目录为 `~/.config/pigeon/`。派单时，任务内容会交给你选择的客户端，可能由它的模型服务处理。
- **默认关闭跨工具读取对话。** 开启后，默认返回最近 20 条提问和回答，最多 50 条。工具输出不返回，疑似密钥会打码，每次成功读取都会记录。
- **三种语言。** 简体中文、繁體中文（台湾用语）、English，默认跟随系统，在设置里选了马上换，不用重开。

## 安装和第一次派活

需要 macOS 14 或更新版本和 [Node.js](https://nodejs.org) 22.15 或更新版本。应用包含 Apple 芯片与 Intel 两种架构，Intel 尚未真机验证。

1. 从[发布页](https://github.com/polang233/pigeon/releases/latest)下载 `Pigeon-<版本>.dmg`，把 Pigeon 拖进“应用程序”。
2. 当前公开安装包尚未经过 Apple 公证。请先核对下载来源和发布页摘要。确认信任后，按 [Apple 的说明](https://support.apple.com/zh-cn/102445)在“系统设置 → 隐私与安全性”里决定是否允许这份应用打开。
3. 在“接入”选择本机指挥和另一家接收方。指挥用 MCP 或 [Claude Code 插件](docs/GUIDE.md#接入-claude-code)。只在用到相应工具时才需要装插件或登录 Codex。
4. 把“验证第一单”的提示交给指挥。以 Codex → Cursor 为例，先用 `pigeon_whoami` 核对身份，再调用 `pigeon_verify`（`{"agent":"cursor"}`），用返回的 `band` 在**同一 MCP 连接**调用 `pigeon_wait`。重连后仍能读旧回信，验证新连接要另发一单。看到 `verification.matched: true` 才算通过。

Pigeon 启动后默认检查稳定版。Mac 上点击“更新并重启”才会下载安装。完整的真实版本更新还待验证。[更新步骤与恢复](docs/GUIDE.md#更新应用)

排查环境时，在仓库根目录运行 `node plugin/scripts/pigeon.mjs doctor`。只需关注你选用的工具。应用装在“应用程序”时可直接运行下面的命令。

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

另见[卸载步骤](docs/GUIDE.md#不用了或者想从头再来)和[源码构建](docs/DEVELOPMENT.md#从源码构建)。

## 更多文档

- [使用说明](docs/GUIDE.md)：命令行、跨电脑设置、各家 agent 的细节、消息的状态、限制和还没做的事
- [贡献指南](CONTRIBUTING.md) · [开发](docs/DEVELOPMENT.md)：从源码构建、测试、目录结构、重截这些图
- [路线图](docs/ROADMAP.md) · [更新记录](CHANGELOG.md) · [接口约定](docs/CONTRACT.md) · [界面方案](docs/DESIGN.md)

## 许可和致谢

[MIT](LICENSE)。Claude Code 的像素动画来自 [clawd-tank](https://github.com/marciogranzotto/clawd-tank)（MIT），DeepSeek 的鲸鱼是照它的动作重画的；其他第三方和演示形象的说明见应用里“设置 → 关于”和 [docs/TODO.md](docs/TODO.md)。
