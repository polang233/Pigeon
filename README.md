<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon 图标">
</p>

<h1 align="center">Pigeon（信鸽）</h1>

<p align="center">
  <b>给你常用的 agent 配几个帮手。</b><br>
  在 Claude Code 或 Codex 里交代一句，Pigeon 把活派给别家，做完送回原对话。
</p>

<p align="center">
  <a href="https://pigeonai.dev/"><b>官网</b></a>
  ·
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>下载 macOS 版</b></a>
  ·
  <a href="docs/WINDOWS.md">Windows 版（预览）</a>
  ·
  <a href="#安装">安装</a>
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
  <a href="#安装"><img alt="Node.js 22.15+" src="https://img.shields.io/badge/Node.js-22.15%2B-35734e?logo=nodedotjs&logoColor=white"></a>
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-347d39"></a>
</p>

<p align="center">
  <img src="docs/images/stage.png" width="960" alt="指挥台：Claude Code 和 Codex 把活派给 Cursor、DSH、Antigravity、MiniMax 和另一台电脑，右侧时间线显示转派和交回">
</p>

比如在 Claude Code 里说：

> 给咖啡店做个新品页。主图让 Codex 画，文案让 Antigravity 写，页面让 DeepSeek 搭，做完你来拼。

三家各自开工，结果回到这个对话里。你不用切窗口，也不用复制粘贴。发起任务的这一家叫**指挥**，负责拆活和核对结果。

## 特点

- **不用换软件。** 继续用你习惯的那个 agent。接活的各家也在自己的环境里跑，用自己的登录、额度和权限。
- **按规则分活。** 默认生图交给 Codex、声音交给 Antigravity，都能改。可以指定备用，额度低了换一家，也可以直接点名。
- **换一家复查。** 让另一家模型再看一遍，容易发现原来那家漏掉的问题。
- **只交接需要的背景。** 指挥发目标、材料和验收要求，对方不用读完你的整段对话。
- **看得见，拦得住。** 谁接了、做到哪、还在等谁，都在一条时间线上。发往别的电脑、接活的再转派、Claude Code 改文件，默认先问你。跨设备按原文发送，请在放行前核对。
- **跨电脑。** 接着用 Codex 里连好的电脑，或经你已有的 SSH，把活派给另一台上的 agent。
- **记录留在本机。** 没有 Pigeon 账号，也没有 Pigeon 的云端。改别人的配置前先给你看差异，随时能还原。

## 界面

### 频道：从派出到交回，一条线看完

<img src="docs/images/channels.png" width="960" alt="账单频道：Codex 把复查转派给两家，收到结果后交回修改，下一项测试正在进行">

一段对话派出去的活都归在同一个频道里。展开回信能看到改了哪些文件，核对后记下通过或退回。

### 分派规则：哪类活交给谁

<img src="docs/images/rules.png" width="960" alt="分派规则页：指挥连到各条规则，再连到各个 agent，右边是各家的额度">

每条规则可选“建议”或“照做”，也可以指定一家备用。没有规则命中时，Pigeon 会按特长、额度和近期结果给出参考，由指挥决定。

### 刘海：不开窗口也知道

<p>
  <img src="docs/images/notch-overview.png" width="32%" align="top" alt="刘海总览：正在进行的任务和它们的上下级关系">
  <img src="docs/images/notch-compose.png" width="32%" align="top" alt="快速派活：选 agent、模型和思考强度">
  <img src="docs/images/notch-approve.png" width="32%" align="top" alt="等你处理：放行或拦下一件转派">
</p>

鼠标移上去看进度，按 `⌥ 空格` 快速派活，要你点头的事在这里放行或拦下。没有刘海的屏幕，面板贴在菜单栏下面。

### 扩展：给 agent 换个样子，找点好用的（1.2.0 新增，Mac 版）

<img src="docs/images/ext-themes.png" width="960" alt="扩展页：预览并启用 Claude 主题">

<p>
  <img src="docs/images/ext-pets.png" width="49%" align="top" alt="扩展页的 Codex 宠物">
  <img src="docs/images/ext-plugins.png" width="49%" align="top" alt="扩展页的 DeepSeek Harness 插件">
</p>

给 Claude Code 桌面版换背景，15 个主题直接启用，随时停用，要先装好 Pigeon 插件。宠物、插件、Skills、状态栏和 MCP 看图来挑，点图去项目主页安装。

### 用量和配置改动

<table>
<tr>
  <td width="50%" valign="top"><img src="docs/images/usage.png" alt="用量：各家收发数量、本机 token 和订阅余量"><br><b>用量</b><br>各家收发了多少活、本机用了多少 token、能查到的额度还剩多少。</td>
  <td width="50%" valign="top"><img src="docs/images/changes.png" alt="Pigeon 改过的文件：Cursor 配置的前后对比"><br><b>配置改动</b><br>改过哪些文件、加了哪几行，一键还原。</td>
</tr>
</table>

> 截图用的是示例数据。扩展页的图片来自各个项目。

## 接入各家 agent

发件和收件分别开启，在 **接入 → 添加 agent** 里选。

| | 往外派活 | 接活 |
|---|---|---|
| **Claude Code** | ✓ 插件 | ✓ 只收文字，或带项目目录（默认只读） |
| **Codex** 应用和命令行 | ✓ MCP | ✓ 本机，和 Codex 里连好的别的电脑 |
| **DeepSeek Harness** | ✓ 由 Pigeon 启动时自带 | ✓ 可以只读 |
| **Antigravity** | ✓ MCP | ✓ 命令行或应用，可以续聊 |
| **Cursor / Grok Build、Gemini CLI** | ✓ MCP | ✓ 单轮 |
| **GitHub Copilot** | ✓ VS Code 和命令行 | ✓ 命令行，单轮 |
| **Cline CLI、Qwen Code、Kilo Code CLI** ¹ | ✓ MCP | ✓ 单轮分析 |
| **Kimi Code、Qoder CLI、CodeBuddy Code** ¹ | ✓ MCP | ✓ 单轮分析 |
| **Goose、Mistral Vibe** ¹ | — | ✓ 单轮分析 |
| **OpenCode** | — | ✓ 默认单轮，可以开启续聊 |
| **MiniMax CLI** | — | ✓ 单次文本 |
| **Windsurf、Kiro CLI ¹、Factory Droid ¹、Claude 桌面应用、Cline 的 VS Code 插件** | ✓ MCP | — |

¹ 还没用真实账号派过活。各家的权限和续聊条件见[使用说明](docs/GUIDE.md#通过-acp-接活)。

## 安装

需要 macOS 14 或更新版本，以及 [Node.js](https://nodejs.org) 22.15 或更新版本。Windows 预览版见[单独的说明](docs/WINDOWS.md)。

1. 从[发布页](https://github.com/polang233/pigeon/releases/latest)下载 `Pigeon-<版本>.dmg`，拖进“应用程序”。
2. 安装包没有经过 Apple 公证，第一次打开会被拦下。先双击打开一次并点“完成”，确认来源可信后，再到“系统设置 → 隐私与安全性”点“仍要打开”。[每一步怎么点](docs/GUIDE.md#装应用)
3. 跟着引导选一个指挥和一家接收方，派出[第一单](docs/GUIDE.md#验证第一单)。这一单会消耗真实额度。

环境有问题时运行：

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

## 先知道这些

- **指挥理解错了，后面会跟着错。** 接收方通常只看得到指挥写的任务。遇到网络梗、特定形象，让指挥照抄你的原话并附上参考图。[一个真实的例子](docs/GUIDE.md#什么时候不适合派出去)
- **小活不必派出去。** 派活和验收也要花时间和额度，一家就能做好的事直接找那一家。
- **派出的内容会到对方手里。** 任务正文会交给你选的客户端，可能由它的模型服务处理。Pigeon 默认不读别家的对话。
- **还没验证的：** Intel Mac、两台真实电脑之间的 SSH 派活、Claude Code 带项目目录接活、没有规则时的自动建议、用真实新版本走完整的应用内更新。见[实测记录](docs/VM-TESTS.md)。

## 更多

[使用说明](docs/GUIDE.md) · [更新记录](CHANGELOG.md) · [路线图](docs/ROADMAP.md) · [贡献指南](CONTRIBUTING.md) · [从源码构建](docs/DEVELOPMENT.md#从源码构建) · [卸载](docs/GUIDE.md#不用了或者想从头再来)

有问题或想法，欢迎[提 issue](https://github.com/polang233/Pigeon/issues)。

## 代码签名政策

Windows 安装包目前没有数字签名，正准备申请 SignPath Foundation 的免费签名。签名范围、审批人和隐私说明见[代码签名与隐私](docs/CODE-SIGNING.md)。

## 许可和致谢

[MIT](LICENSE)。Claude Code 的像素动画来自 [clawd-tank](https://github.com/marciogranzotto/clawd-tank)（MIT），DeepSeek 的鲸鱼照它的动作重画。Claude 主题的画面来自 [BackdropKit](https://github.com/winchxyz/backdropkit)。其他第三方素材见应用里的“设置 → 关于”和 [docs/TODO.md](docs/TODO.md)。
