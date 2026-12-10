<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon 图标">
</p>

<h1 align="center">Pigeon（信鸽）</h1>

<p align="center">
  多 agent 协作工具：主 agent 按你的分派规则规划、拆活，<br>
  经 Pigeon 把任务交给这台 Mac 或另一台电脑上的其他 agent，做完把结果带回来。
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
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-347d39"></a>
</p>

<p align="center">
  <img src="docs/images/stage.png" width="860" alt="Pigeon 的指挥台：Claude Code 当指挥，Codex、Cursor、DeepSeek Harness、Antigravity 挂在它下面，鸽子在连线上送信，屏幕顶上是收起的刘海面板">
</p>

上面是指挥台：指挥在左边，接活的 agent 挂在它下面，正在送的活是一只在连线上飞的鸽子。每个对话此刻是在干活、在等你、空闲还是出错，一眼能看到；点一个对话，右边列出它派出去和收到的每件活。

同时开着 Claude Code、Codex 好几个 agent 时，它们各干各的；一旦让它们互相交活，你很快就不知道哪件活去了谁那、做完没有，往另一台电脑发的东西也没人先问你一声。

Pigeon 让它们照你的规矩协作。你定好分派规则（哪类活交给谁），Pigeon 把规则写进主 agent（Pigeon 里叫“指挥”）的提示词，再经 Claude Code 插件或 Pigeon MCP 给它一条派活的路。指挥照规则规划、拆活，把任务经 Pigeon 发给其他 agent，不管对方是别家工具还是另一台电脑上的对话；Pigeon 跟着每一件，等对方做完把回信取回来。每件活去了哪、做到哪，你都看得见；发到别的电脑之前，先问你。

> 本页截图是演示页的示例数据。图里有几样还没做：Cursor 接活、“拆活前问你”、经那台电脑的 Codex 带起别的 agent。现在做到哪，见[使用说明](docs/GUIDE.md#第一版做到的范围)和[路线图](docs/ROADMAP.md)。

## 分派规则：哪类活交给谁

<img src="docs/images/rules.png" width="860" alt="分派规则页：指挥连到七条规则，再连到各个 agent，右边是各家的订阅额度">

规则写进指挥每一轮的提示里；你的话命中某条规则的关键词时，再点名交给谁。每条可以选“建议”（由指挥判断）或“照做”。第一次打开自带七条，比如生图交给 Codex，做声音交给 Antigravity（Claude 听不见自己做出来的声音），复审交给 DeepSeek Harness。

每条规则还能写一个备选：首选那家额度不够时改交给谁。本机装了 [magpie](https://usemagpie.ai/) 的话，右边那一列就是各家订阅还剩多少。下面能“试一句”，看这句话会走哪条规则。

## 接入各家 agent

<img src="docs/images/connect.png" width="860" alt="接入页：顶上是“添加 agent”和选指挥，每个添加过的 agent 一张卡片，写着它怎么接进来，下面每台设备一行管模型和开关">

在接入页点“添加 agent”，挑一家，确认后它才出现在页面上。Claude Code 靠插件，别家接的是 Pigeon MCP。添加过的都能当指挥，指挥可以同时选好几个；一个都不选也行，你随时能在 Pigeon 的刘海或频道里直接派。

| | 当指挥、往外派活 | 接活 |
|---|---|---|
| Claude Code | 装插件 | 还不行 |
| Codex（应用和命令行） | 添加，接 Pigeon MCP | 本机，以及 Codex 里连好的别的电脑 |
| DeepSeek Harness | 不用设置：Pigeon 起它时自带 Pigeon MCP | 本机，可以只读跑 |
| Antigravity | 添加，接 Pigeon MCP | 本机 |
| Cursor | 添加，接 Pigeon MCP | 还不行 |
| Pigeon（你自己派） | 在刘海或频道里派 | — |

Gemini CLI、Windsurf、GitHub Copilot、Cline、Claude 桌面应用也在“添加 agent”的列表里，不过只照它们的公开文档写了配置位置，还没在真机上试过。别的支持 MCP 的客户端，把接入页给出的几行放进它的配置就行。

往别的电脑发，走的是 Codex 自己的远程连接：那台电脑在 Codex 里连好就行，不用装 Pigeon，也不用配 SSH。代价是要在本机 Codex 里建一条“中继站”对话，每次转发跑一轮模型；设置方法见[使用说明](docs/GUIDE.md#跨电脑设置中继站)。

## 频道：看一场协作的现场

<img src="docs/images/channels.png" width="860" alt="频道页：一件派活一张卡片，带进度条和正在做的那一步；右边是这个频道的成员">

一个项目一个频道，跨工具、跨电脑的往来都在里面。每件派活一张卡片，进度条走到哪段亮到哪段，发出去的内容和完整回信都能看。点开“过程”，看接活的一方读了哪些文件、跑了什么命令、改了什么，在做的每几秒刷新一次（本机 Codex、DeepSeek Harness、Antigravity 命令行有过程；经 Antigravity 应用和发到别的电脑的只有进度）。在输入框里 @ 谁就派给谁，不 @ 就交给指挥。

## 刘海面板：不开窗口也知道

<p>
  <img src="docs/images/notch-overview.png" width="49%" align="top" alt="刘海面板展开：3 件等你处理，正在进行的 8 件活">
  <img src="docs/images/notch-compose.png" width="49%" align="top" alt="刘海里的快速派活：选本机或远程的 agent、模型和思考强度">
</p>

一个不抢键盘焦点的原生小面板，贴在刘海下沿；没有刘海的屏幕贴在菜单栏下沿居中，新款小圆孔的 MacBook Pro 和外接屏可以用悬着的“灵动岛”外形。收起时只是一条胶囊，写着几件在做、几件等你；鼠标移上去展开总览，回信到了会提示。

按 `⌥ 空格`（设置里能重录）呼出快速派活：选 agent、模型和思考强度，写一句话就发出去。不想要刘海就关掉，同一个面板改从菜单栏图标展开。

## 放行和拦下

<p align="center">
  <img src="docs/images/notch-approve.png" width="440" alt="刘海里等你处理的一队：一件转派展开着，下面有拦下和放行">
</p>

往另一台电脑发消息之前，Pigeon 默认先在刘海里问你：谁要发、发给谁、发什么。鼠标停在面板上时，回车放行，删除键拦下；内容里有像密钥的字符串（npm token、GitHub token、API key 之类）会标出来，可以打码后再放行。90 秒没点就不发。经 Pigeon MCP 接进来、又不是指挥的 agent 想往外转派，默认也排进这一队等你（每家可以改成直接派或不行）。

还有两道闸：agent 之间来回超过上限（默认 10 次）就拒发，免得无限传话；“全部暂停”一键让所有消息先排着，继续之后再送。

## 改别人的配置，先给你看

<img src="docs/images/changes.png" width="860" alt="Pigeon 改过的文件：Cursor 的 mcp.json 展开着对比，原来的注释和别的服务都在，只多了 pigeon 这一项">

添加一个 agent 要改它的配置文件。Pigeon 先给你看会改哪个文件、加哪几行，你确认了才写；只加指向 Pigeon 的那一项，注释、缩进、键的顺序都照原样，移除后文件和加之前一字不差。

每次改之前，原文先存进 `~/.config/pigeon/changes`。“Pigeon 改过的文件”里能看对比、一键还原；你后来自己又改过那个文件的，还原时只撤掉 Pigeon 那几行。哪天不用了，**设置 → 数据** 列出 Pigeon 在这台 Mac 上留下的全部文件和改动，确认后一并清理并退出。

## 细节

- **内容留在本机。** 发出去的正文、回信和过程存在 `~/.config/pigeon/` 下，只有你自己能读，7 天后自动清掉。想放到别的盘，在接入页“会在哪留下文件”里一步搬过去。
- **读别家的对话默认不行。** 打开了也只给最近 20 条你说的话和回答，不含工具输出，疑似密钥一律打码，每读一次都记下来。
- **刘海的灯效能选。** 分段横条、流光、像素流光，或者关掉；哪些 agent 上灯、什么颜色、排第几都能改。都闲着时是一张不动的图。
- **三种语言。** 简体中文、繁體中文（台湾用语）、English，默认跟随系统，在设置里选了马上换，不用重开。

## 安装和第一次派活

**要先有：** macOS 14 或更新（Apple 芯片和 Intel 通用，Intel 上还没实测）；[Node.js](https://nodejs.org) 22.15 或更新（没装的话，接入页会告诉你怎么装）；一个当指挥的 agent 和至少一个接活的 agent。下面的例子用 Claude Code 当指挥、Codex（ChatGPT 桌面应用或 `codex` 命令行，登录过）接活；装了 DeepSeek Harness、Antigravity 的话，第一次打开时会自动加进接入页。

1. 从[发布页](https://github.com/polang233/pigeon/releases/latest)下载 `Pigeon-<版本>.dmg`，把 Pigeon 拖进“应用程序”。
2. 第一次打开会被拦，因为安装包没有经过 Apple 公证。弹框里点“完成”（不要移到废纸篓），再到 **系统设置 → 隐私与安全性**，在“安全性”下面 Pigeon 那一行点 **仍要打开**，输入开机密码。只要一次。dmg 里的《打不开时看这里 Read Me First》写了每一步；会用终端的，第一次打开前运行 `xattr -dr com.apple.quarantine /Applications/Pigeon.app` 也行。
3. 第一次打开会直接到“接入”页。最上面的连接检查列着还差哪几步：装 Node.js、装 Claude Code 插件、登录 Codex、选指挥（默认 Claude Code，不用动）。每一步都给了能复制的命令，做完点“重新检查”。装 Claude Code 插件是在 Claude Code 里贴两条命令，一次一条：

   ```
   /plugin marketplace add /Applications/Pigeon.app/Contents/Resources
   ```

   ```
   /plugin install pigeon@pigeon
   ```

4. 清单的最后一步给了一句能直接复制的话。新开一个 Claude Code 对话贴进去：“帮我画一个 64×64 的像素风小鸽子图标，存到这个项目里”。Claude 会按分派规则把画图交给 Codex，频道里能看到进度和画好的图。图复制进项目的 `.local/generated/`（Pigeon 新建这个目录时顺手放一个 `.gitignore`，草稿不会被误提交），Pigeon 自己也留一份，默认 30 天。

哪里没接上，在终端里跑一次自检，它会说是哪一项、该怎么办：

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

卸载干净、从源码构建，见[使用说明里的详细步骤](docs/GUIDE.md#安装和第一次派活)。

## 更多文档

- [使用说明](docs/GUIDE.md)：命令行、跨电脑设置、各家 agent 的细节、消息的状态、限制和还没做的事
- [开发](docs/DEVELOPMENT.md)：从源码构建、测试、目录结构、重截这些图
- [路线图](docs/ROADMAP.md) · [更新记录](CHANGELOG.md) · [接口约定](docs/CONTRACT.md) · [界面方案](docs/DESIGN.md)

## 许可和致谢

[MIT](LICENSE)。Claude Code 的像素动画来自 [clawd-tank](https://github.com/marciogranzotto/clawd-tank)（MIT），DeepSeek 的鲸鱼是照它的动作重画的；其他第三方和演示形象的说明见应用里“设置 → 关于”和 [docs/TODO.md](docs/TODO.md)。
