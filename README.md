<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon 图标">
</p>

<h1 align="center">Pigeon（信鸽）</h1>

<p align="center">
  macOS 上的多 Agent 协作工具。<br>
  让指挥整理必要信息，把任务交给擅长它的工具，再把结果带回来。
</p>

<p align="center">
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>下载 macOS 版</b></a>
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
  <a href="https://github.com/polang233/Pigeon/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/polang233/Pigeon?style=flat&label=Stars&color=5262a6"></a>
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-347d39"></a>
</p>

你可以留在 Claude Code 或 Codex 里安排工作。指挥台把几个项目的派发、回信和待确认事项放在一起。点一条任务，就能沿着右侧时间线看到谁接了哪一步、还在等谁。

<p align="center">
  <img src="docs/images/stage.png" width="960" alt="Claude Code 和 Codex 同时指挥，连接 Cursor、DSH、Antigravity、MiniMax 和远程设备，右侧显示转派和交回">
</p>

**先试着这样说**

> 页面上筛出了 8 笔账单，导出的 CSV 却有 42 笔。请通过 Pigeon 让 Codex 修复，只改导出和测试。请它并行找反重力复查筛选边界、找 DeepSeek 复查 CSV 转义，最后把结果汇总给我。

如果 Claude 的额度有限，可以把它用在规划和验收上。配图也能委派给已启用图像工具的 Codex，指挥写清用途、尺寸和风格即可。实际用量取决于各家调用。接收方能操作哪些文件和工具，仍由各自的权限决定。

**只交接这一步需要的背景。** 指挥可以发目标、必要材料、操作范围和验收标准。接收方无需读取整个上游对话。默认禁止通过 Pigeon 读取其他 Agent 的会话正文。有项目权限的接收方仍可自行读取工作目录。

[安装应用](#安装和第一次派活)后，在 **接入** 选择指挥和接收方。建议先用“验证第一单”跑通派出、回信和取回。验证会发起真实任务，可能消耗额度。[验证步骤与排错](docs/GUIDE.md#验证第一单)

> 截图采用经典主题和示例数据，模型以各客户端实际提供的选项为准。跨设备任务经 Codex 转发，远端接收方目前限 Codex。

## 分派规则：哪类活交给谁

<img src="docs/images/rules.png" width="860" alt="分派规则页：指挥连到七条规则，再连到各个 agent，右边是各家的订阅额度">

Claude Code 插件只在命中规则时给指挥简短提示。MCP 指挥可以按当前任务查询规则。每条可选“建议”或“照做”，你明确指定的对象优先。预设规则可编辑，例如把画面构思交给 Antigravity、实际生图交给有生图工具的 Codex、代码复审交给 DeepSeek Harness。

规则可以指定额度偏低时的备选。在 **接入 → 用量** 查看任务状态、各家收发数量和本机 token 统计。反重力 CLI 的五小时与每周额度可手动刷新。Magpie 可选，只读本机可用的额度和模型信息。三个口径分开统计。

<img src="docs/images/usage.png" width="860" alt="用环形图查看任务状态，对比各家收发数量、token 与订阅余量">

## 接入各家 agent

<img src="docs/images/connect.png" width="860" alt="接入页显示已添加的工具、指挥和各客户端的连接状态">

在“接入”点“添加 agent”，选择工具，核对将要修改的配置。**发件和收件可以分别开启。** 例如在 Antigravity 配好 Pigeon MCP 后，即使它不是指挥，也可以请它把编码任务交给 Codex。默认会先询问你。只想接一轮活的工具也可以只开 ACP。

| | 当指挥、往外派活 | 接活 |
|---|---|---|
| Claude Code | 装插件 | 单独启用本机 CLI，单轮文本 |
| Codex（应用和命令行） | 添加，接 Pigeon MCP | 本机，以及 Codex 里连好的别的电脑 |
| DeepSeek Harness | 不用设置：Pigeon 起它时自带 Pigeon MCP | 本机，可以只读跑 |
| Antigravity | 添加，接 Pigeon MCP | 本机 |
| Cursor / Grok Build、Gemini CLI | 接 Pigeon MCP | 启用 ACP 后，本机单轮 |
| GitHub Copilot | VS Code 接 Pigeon MCP | GitHub Copilot CLI 启用 ACP 后，本机单轮 |
| OpenCode | 不支持 | 启用 ACP 后，本机单轮 |
| MiniMax CLI | 不支持 | 本机单次文本，不能读写项目或续聊 |
| Pigeon（你自己派） | 在刘海或频道里派 | — |

[通过 ACP 接活](docs/GUIDE.md#通过-acp-接活)和通过 MCP 往外派活分别开启。ACP 不能续聊，命令行保留已有项目权限。Windsurf、Cline、Claude 桌面应用可配置 MCP 往外派活。各家版本和登录状态不同，尚未逐一真机验证。

往别的电脑发，走的是 Codex 自己的远程连接：那台电脑在 Codex 里连好就行，不用装 Pigeon，也不用配 SSH。代价是要在本机 Codex 里建一条“中继站”对话，每次转发跑一轮模型；设置方法见[使用说明](docs/GUIDE.md#跨电脑设置中继站)。

## 直接问 Pigeon（0.9.1 测试版）

在 **频道 → Pigeon** 输入「让 Claude Code 遇到生图时交给 Codex」。先核对插件、指挥和登录状态，预览规则后再确认。可以试算关键词，不消耗模型额度。正式验证会让指挥发送任务并取回回信，真实生图还要检查收到的图片。

想给 Grok Build 终端换模型时，可以在助手里选择已连接的 Magpie 模型，复制独立的本机配置。云端 Mac 仍在 Grok Build 里选模型和确认费用。

默认在本机检查。开启可选的纯文本顾问后，每次先展示要发送的一条问题和状态摘要，再由你决定是否发送。顾问不能执行设置变更。详见[配置助手](docs/GUIDE.md#pigeon-配置助手)、[Grok Build 接入](docs/GROK-BUILD.md)和[云端 Mac 验证](docs/CLOUD-MACOS.md)。

## 在频道里核对一次交接

<img src="docs/images/channels.png" width="960" alt="账单频道里，Codex 收到两项复查结果后交回修改，下一项跨月测试正在进行">

两项复查分别交回。反重力确认清除筛选后能恢复全部 42 笔，DeepSeek（DSH）确认重新导入 8 笔时，备注里的逗号和引号都保留了。展开 Codex 的回信可以核对改过的文件。下方还有一条正在跑的跨月测试。

要继续派活，在输入框用 `@` 添加接收方，按需选择模型与思考强度。

点开任务核对回信、实际改动和测试结果，再点“标为已验收”，也可以撤销验收。变更摘要可能包含其他人的改动。原对话关了，点“复制接回指令”让这台 Mac 上的新对话读回留存的结果。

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

还有两道闸：agent 之间来回超过上限（默认 10 次）就拒发，免得无限传话；“全部暂停”一键让所有消息先排着，继续之后再送。

## 改别人的配置，先给你看

<img src="docs/images/changes.png" width="860" alt="Pigeon 改过的文件：Cursor 的 mcp.json 展开着对比，原来的注释和别的服务都在，只多了 pigeon 这一项">

只启用 ACP 接活不用改 MCP 配置。需要写入 MCP 配置时，Pigeon 先给你看会改哪个文件、加哪几行，你确认了才写；只加指向 Pigeon 的那一项，注释、缩进、键的顺序都照原样，移除后文件和加之前一字不差。

每次改之前，原文先存进 `~/.config/pigeon/changes`。“Pigeon 改过的文件”里能看对比、一键还原；你后来自己又改过那个文件的，还原时只撤掉 Pigeon 那几行。哪天不用了，**设置 → 数据** 列出 Pigeon 在这台 Mac 上留下的全部文件和改动，确认后一并清理并退出。

## 细节

- **任务记录保存在本机。** 默认目录为 `~/.config/pigeon/`。派单时，任务内容会交给你选择的客户端，可能由它的模型服务处理。
- **读别家的对话默认不行。** 打开了也只给最近 20 条你说的话和回答，不含工具输出，疑似密钥一律打码，每读一次都记下来。
- **三种语言。** 简体中文、繁體中文（台湾用语）、English，默认跟随系统，在设置里选了马上换，不用重开。

## 安装和第一次派活

需要 macOS 14 或更新版本和 [Node.js](https://nodejs.org) 22.15 或更新版本。应用包含 Apple 芯片与 Intel 两种架构，Intel 尚未真机验证。

1. 从[发布页](https://github.com/polang233/pigeon/releases/latest)下载 `Pigeon-<版本>.dmg`，把 Pigeon 拖进“应用程序”。
2. 第一次打开会被拦，因为安装包没有经过 Apple 公证。弹框里点“完成”（不要移到废纸篓），再到 **系统设置 → 隐私与安全性**，在“安全性”下面 Pigeon 那一行点 **仍要打开**，输入开机密码。只要一次。dmg 里的《打不开时看这里 Read Me First》写了每一步；会用终端的，第一次打开前运行 `xattr -dr com.apple.quarantine /Applications/Pigeon.app` 也行。
3. 在“接入”选择本机指挥和另一家接收方。指挥用 MCP 或 [Claude Code 插件](docs/GUIDE.md#接入-claude-code)。只在用到相应工具时才需要装插件或登录 Codex。
4. 把“验证第一单”的提示交给指挥。以 Codex → Cursor 为例，先用 `pigeon_whoami` 核对身份，再调用 `pigeon_verify`（`{"agent":"cursor"}`），用返回的 `band` 在**同一 MCP 连接**调用 `pigeon_wait`。重连后仍能读旧回信，验证新连接要另发一单。通过后就可以让指挥派实际任务了。

排查本机环境可在仓库根目录运行 `node plugin/scripts/pigeon.mjs doctor`。应用装在“应用程序”时也可运行下面的命令。只看所选工具，入口自测和环境检查都不能代替首单验证。

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

另见[卸载步骤](docs/GUIDE.md#不用了或者想从头再来)和[源码构建](docs/DEVELOPMENT.md#从源码构建)。

## 更多文档

- [使用说明](docs/GUIDE.md)：命令行、跨电脑设置、各家 agent 的细节、消息的状态、限制和还没做的事
- [开发](docs/DEVELOPMENT.md)：从源码构建、测试、目录结构、重截这些图
- [路线图](docs/ROADMAP.md) · [更新记录](CHANGELOG.md) · [接口约定](docs/CONTRACT.md) · [界面方案](docs/DESIGN.md)

## 许可和致谢

[MIT](LICENSE)。Claude Code 的像素动画来自 [clawd-tank](https://github.com/marciogranzotto/clawd-tank)（MIT），DeepSeek 的鲸鱼是照它的动作重画的；其他第三方和演示形象的说明见应用里“设置 → 关于”和 [docs/TODO.md](docs/TODO.md)。
