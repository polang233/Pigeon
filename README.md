<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="128" height="128" alt="Pigeon 图标">
</p>

<h1 align="center">Pigeon（信鸽）</h1>

<p align="center">
  让一个 AI agent 当指挥，把活派给 Codex、DeepSeek Harness、Antigravity。<br>
  每件活去了哪、做到哪，你都看得见；发到别的电脑之前，先问你。
</p>

<p align="center">
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>下载 macOS 版</b></a>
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
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-347d39"></a>
</p>

<p align="center">
  <img src="docs/images/stage.png" width="860" alt="Pigeon 的指挥台：Claude Code 当指挥，Codex、Cursor、DeepSeek Harness、Antigravity 挂在它下面，鸽子在连线上送信">
</p>

同时开着 Claude Code、Codex 好几个 agent 时，它们各干各的；一旦让它们互相交活，你很快就不知道哪件活去了谁那、做完没有，往另一台电脑发的东西也没人先问你一声。

Pigeon 是一个 Mac 应用加一个 Claude Code 插件。Claude Code（或别的接进来的 agent）照你定的分派规则把活交给别的 agent，Pigeon 跟着每一件，等对方做完把回信取回来；跨电脑的消息要你点了“放行”才发。界面有简体中文、繁體中文和 English，默认跟随系统，设置里能换。

> 本页截图是演示页的示例数据。图里有几样还没做：Cursor 接活、“拆活前问你”、经那台电脑的 Codex 带起别的 agent。现在做到哪，见[使用说明](docs/GUIDE.md#第一版做到的范围)和[路线图](docs/ROADMAP.md)。

## 指挥台：谁在给谁派活

指挥在左边，接活的 agent 挂在它下面，正在送的活是一只在连线上飞的鸽子。每个对话此刻是在干活、在等你、空闲还是出错，一眼能看到，本机 Claude Code 的子代理也算在内；点一个对话，右边列出它派出去和收到的每件活。远程电脑收成一张卡片，点开再看。

## 刘海面板：不开窗口也知道

<p>
  <img src="docs/images/notch-overview.png" height="360" alt="刘海面板展开：3 件等你处理，正在进行的 8 件活">
  <img src="docs/images/notch-compose.png" height="360" alt="刘海里的快速派活：选本机或远程的 agent、模型和思考强度">
</p>

一个原生小面板贴在刘海下沿（没有刘海的屏幕在菜单栏下沿居中，新款小圆孔的 MacBook Pro 上是悬着的胶囊）。收起时只是一条胶囊，写着几件在做、几件等你；鼠标移上去展开总览，回信到了会提示。按 `⌥ 空格` 呼出快速派活：选 agent、模型和思考强度，写一句话就发出去。

## 放行和拦下

<img src="docs/images/notch-approve.png" width="440" alt="刘海里等你处理的一队：一件转派展开着，下面有拦下和放行">

往另一台电脑发消息之前，Pigeon 默认先在刘海里问你（关了刘海就在菜单栏图标下的同一个面板里）：谁要发、发给谁、发什么。鼠标停在面板上时，回车放行，删除键拦下；内容里有像密钥的字符串（npm token、GitHub token、API key 之类）会标出来，可以打码后再放行。90 秒没人点就不发。经统一 MCP 接进来、又不是指挥的 agent 想往外转派，默认也排进这一队等你（每家可以改成直接派或不行）。

还有两道闸：agent 之间来回超过上限（默认 10 次）就拒发，免得无限传话；“全部暂停”一键让所有消息先停着。

## 频道：看一场协作的现场

<img src="docs/images/channels.png" width="860" alt="频道页：一件派活一张卡片，带进度条和正在做的那一步；右边是这个频道的成员">

一个项目一个频道，跨工具、跨电脑的往来都在里面。每件派活一张卡片，进度条走到哪段亮到哪段；点开“过程”，看接活的一方读了哪些文件、跑了什么命令、改了什么，在做的每几秒刷新一次。发出去的内容和完整回信都能看。在输入框里 @ 谁就派给谁，不 @ 就交给指挥。

## 分派规则：哪类活交给谁

<img src="docs/images/rules.png" width="860" alt="分派规则页：指挥连到七条规则，再连到各个 agent，旁边是额度">

规则写进指挥每一轮的提示里；你的话命中某条规则的关键词时，再点名交给谁。每条可以选“建议”（由指挥判断）或“照做”。第一次打开自带七条，比如生图交给 Codex，做声音交给 Antigravity（Claude 听不见自己做出来的声音），复审交给 DeepSeek Harness。下面能“试一句”，看这句话会走哪条规则。

## 接入各家 agent

<img src="docs/images/connect.png" width="860" alt="接入页：顶上是“添加 agent”和选指挥，每个添加过的 agent 一张卡片，写着它怎么接进来，下面每台设备一行管模型和开关">

在接入页点“添加 agent”，挑一家。Pigeon 先给你看会改哪个文件、加哪几行，你确认了才写。别人的配置里只加指向 Pigeon 的那一项，注释、缩进、键的顺序都照原样；移除后文件和加之前一字不差。每次改之前，原文先存进 `~/.pigeon/changes`，“Pigeon 改过的文件”里能看对比、一键还原；你后来自己又改过那个文件的，还原时只撤掉 Pigeon 那几行。

<img src="docs/images/changes.png" width="860" alt="Pigeon 改过的文件：Cursor 的 mcp.json 展开着对比，原来的注释和别的服务都在，只多了 pigeon 这一项">

添加过的 agent 都能当指挥。不是指挥时往外派活，默认先问你；能不能读别家 agent 的对话，默认不行，打开了也只给最近 20 条你说的话和回答，疑似密钥一律打码。

| | 当指挥、往外派活 | 接活 |
|---|---|---|
| Claude Code | 装插件 | — |
| Codex | 添加，接统一 MCP | 本机，以及 Codex 里连好的别的电脑 |
| DeepSeek Harness | 把给出的命令加进它的 MCP 设置 | 本机 |
| Antigravity | 添加，接统一 MCP | 本机 |
| Cursor | 添加，接统一 MCP | 还不行 |
| Gemini CLI、Windsurf、GitHub Copilot、Cline、Claude 桌面应用 | 添加，接统一 MCP（只写了配置位置，还没在真机上试过） | 还不行 |
| 别的支持 MCP 的客户端 | 把给出的几行放进它的配置 | 还不行 |
| 你自己 | 在刘海或频道里派 | — |

往别的电脑发，走的是 Codex 自己的远程连接：那台电脑在 Codex 里连好就行，不用装 Pigeon。代价是要在本机 Codex 里建一条“中继站”对话，每次转发跑一轮模型；设置方法见[使用说明](docs/GUIDE.md#跨电脑设置中继站)。接入页的“用量”能看 Claude Code 和 Codex 今天、近 7 天各用了多少 token（读的是本机的对话记录）。

## 安装和第一次派活

**要先有：** macOS 14 或更新（Apple 芯片和 Intel 通用，Intel 上还没实测）；[Node.js](https://nodejs.org)（建议 22.15 或更新）；Claude Code；Codex（ChatGPT 桌面应用，或 `codex` 命令行，登录过）。DeepSeek Harness、Antigravity 可选，装了的话第一次打开时会自动加进接入页；别的 agent 之后点“添加 agent”接。

1. 从[发布页](https://github.com/polang233/pigeon/releases/latest)下载 `Pigeon-<版本>.dmg`，把 Pigeon 拖进“应用程序”。
2. 第一次打开会被拦，因为安装包没有经过 Apple 公证。弹框里点“完成”，再到 **系统设置 → 隐私与安全性**，在“安全性”下面 Pigeon 那一行点 **仍要打开**，输入开机密码。只要一次。dmg 里的《打不开时看这里 Read Me First》写了每一步；会用终端的，第一次打开前运行 `xattr -dr com.apple.quarantine /Applications/Pigeon.app` 也行。
3. 打开 Pigeon 的“接入”页，照最上面的检查清单做。装 Claude Code 插件是在 Claude Code 里贴两条命令：

   ```
   /plugin marketplace add /Applications/Pigeon.app/Contents/Resources
   ```

   ```
   /plugin install pigeon@pigeon
   ```

4. 新开一个 Claude Code 对话，说：“帮我给这个项目画一张 README 头图”。Claude 会按分派规则交给 Codex，指挥台和刘海上能看到这件活，图存在项目的 `assets/generated/`。

哪里没接上、想卸载干净、想从源码构建，见[使用说明里的详细步骤](docs/GUIDE.md#安装和第一次派活)。

## 更多文档

- [使用说明](docs/GUIDE.md)：命令行、跨电脑设置、各家 agent 的细节、消息的状态、限制和还没做的事
- [开发](docs/DEVELOPMENT.md)：从源码构建、测试、目录结构、重截这些图
- [路线图](docs/ROADMAP.md) · [更新记录](CHANGELOG.md) · [接口约定](docs/CONTRACT.md) · [界面方案](docs/DESIGN.md)

## 许可和致谢

[MIT](LICENSE)。Claude Code 的像素动画来自 [clawd-tank](https://github.com/marciogranzotto/clawd-tank)（MIT）；其他第三方和演示形象的说明见应用里“设置 → 关于”和 [docs/TODO.md](docs/TODO.md)。
