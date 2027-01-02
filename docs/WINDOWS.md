# Windows 版（预览）

Windows x64 宿主复用 `web/`、Node 插件和[回环接口](CONTRACT.md)。当前支持本机安装、系统托盘、配置预览与撤销、项目频道、本机派活、OpenCode 续聊、待确认队列和任务记录。安装包尚未签名（[签名政策草稿](CODE-SIGNING.md)），每次由 GitHub Actions 从源码编译并自动验收。

## 安装与退出

需要 Windows x64、.NET Framework 4.8、[Node.js](https://nodejs.org/) 22.15 或更新版本以及 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。安装器检测 Node，把绝对路径写入安装目录。宿主使用系统 WebView2，缺少运行时时会停止并提示检查依赖。

运行 `PigeonSetup.exe`，程序装到当前用户的 `%LOCALAPPDATA%\Programs\Pigeon` 并创建开始菜单快捷方式。关闭标题栏窗口后，服务留在托盘中。双击托盘图标可重新打开，右键选「退出」停止服务。正常运行时只监听 `127.0.0.1:47321`。

## 从空白目录发第一单

1. 打开「频道」并点「选择项目」。桌面窗口使用 Windows 系统文件夹对话框。选择器不可用时可以手动输入本机完整路径，回环网页也支持输入路径。取消不会新建频道。登录占用窗口时，先完成或取消登录。只接受存在的本机目录，拒绝根目录、共享路径和相对路径。选目录不会派活。没有任务的临时频道只保留到页面关闭，发过任务的频道从本机记录恢复。
2. Node 和 WebView2 能启动应用。要接活，还需要安装并登录对应的本机 CLI，在「接入」选择它并启用接收。只有 Node 和 WebView2 时，频道会显示接入入口。安装 CLI、权限和账号由用户管理。
3. 回到项目频道，选择 Agent 和「新开对话」，核对项目目录后点击「发出」或按 Ctrl+Enter。同名项目共用频道历史。空输入框从指挥台指定接收方并重新选目录时，任务绑定到本次选择。已有草稿与新选择冲突时，保留文字，重新选择收件人与目录后才可发出。Claude Code 单次文本不带项目文件或目录。
4. 如需在 OpenCode 续聊，先开启「允许频道续聊」。只有此后由本机界面发出、已回信且支持加载的原任务才能在收件人列表中手动续聊。网页把原始 `b-…` 和明确的续聊选项交给服务，服务复查应用发起人、接入和目录绑定，再由插件加载。加载失败不会另开一单。

切换目录后，频道会保留草稿，等你重新确认收件人和目录再发出：

<img src="images/windows-project-draft.png" width="49%" alt="Windows 频道保留草稿并提示重新选择收件人与项目"> <img src="images/windows-project-reloaded.png" width="49%" alt="Windows 频道显示选定项目的回信时间线">

Magpie 默认只读。使用文字顾问时，需分别开启顾问和 Magpie 选项，经预览确认后再发送。端口以服务进程读取的本机配置为准。默认启动后自动查询一次 GitHub 最新正式版（设置的「关于」里可关），有新版只提示，不会下载或安装。

## 用 Claude Code 当指挥

在引导或「接入」里复制两条命令，到 Claude Code 里一次运行一条：先 `/plugin marketplace add <安装目录>`，再 `/plugin install pigeon@pigeon`，然后新开一个对话。Pigeon 收到插件的首个 `SessionStart` 或 `UserPromptSubmit` 事件就算连上。

Windows 安装包带的是[专用 hooks](../windows/hooks.json)，直接用 `node` 启动，有没有 Git Bash 都能跑，所以 `node` 要在 PATH 里。插件从安装目录读取，卸载 Pigeon 前先在 Claude Code 里运行 `/plugin uninstall pigeon@pigeon` 和 `/plugin marketplace remove pigeon`，否则安装器会停下并提示。

## 升级、修复和卸载

**再次打开新版安装包默认升级或修复。** 先结束正在执行和排队的任务，再从托盘退出。卸载可以在系统的“设置 → 应用 → 已安装的应用”里点，也可以给安装包传入 `--remove`。以下命令都可加 `--silent` 跳过对话框，静默安装后不会自动启动。

```powershell
.\PigeonSetup.exe
.\PigeonSetup.exe --recover
.\PigeonSetup.exe --remove
```

- **升级**在同一磁盘上解包，核对原安装目录后再切换。应用路径不变，原有 MCP 配置继续使用。新版清单记录文件 SHA256。缺失的普通文件会补齐，已修改的文件、额外文件、目录联接、手动安装目录和未知清单都会阻止操作。请先备份后核对，别把用户文件放在安装目录中。
- **从正式版升级**：1.0.0 起的安装目录都带 SHA256 清单，再次运行新版安装包走上面的逐文件核对，不需要额外识别版本。旧版仍在运行时安装器拒绝升级且不打扰它；从托盘退出后升级，设置、任务记录、MCP 配置和开始菜单快捷方式原样保留，快捷方式的归属记录随新清单延续，卸载时一并移除。
- **旧预览包**只记录文件名。安装器另核对整包文件摘要与 Node 路径。只识别已核对过的原始旧预览版。其他自行编译的旧版请先移出原安装目录并保留副本。旧版或手动创建的开始菜单快捷方式缺少归属记录，卸载时会保留。
- **失败恢复**以安装目录旁的 `Pigeon.pending` 作为未完成标记。安装器先把维护进程加入 Windows 作业，再通过管道允许它开始操作。安装器被强制关闭时，维护进程随之退出。一般错误会立即回滚。中断后重新运行安装器会先恢复旧目录并结束，这时再运行一次才会升级。也可使用 `--recover` 单独恢复。操作前后如果出现未能核实的文件变化，保留 `Pigeon.work-*`、安装目录和恢复记录，先备份再排查。请勿直接删除恢复记录。安装已提交时恢复不会撤销这次升级。
- **应用列表**的登记写在当前用户的注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Pigeon`。卸载程序是安装包的原样副本，放在 `%LOCALAPPDATA%\Pigeon\PigeonSetup.exe`，这样签名不变，也不会挡住安装目录的移动。每次安装、升级或修复都会更新。从这份副本卸载时，它会把自己移到临时目录。登记失败不影响安装，会提示改用 `--remove` 卸载。
- **卸载**前先在接入页移除本应用写入的 MCP 项，手动配置请先切换入口。安装器检查当前环境下客户端目录中的脚本引用，仍有引用会提示对应客户端并停止。移除其他客户端配置、手动安装或历史数据都需要用户自行决定，安装器不会写入这些配置。自定义客户端、其他用户目录或不同环境变量下的入口需要另行核对。卸载保留设置、任务记录、WebView2 缓存和已经改动过的快捷方式。

安装、恢复和卸载均需要 Node。使用脚本时建议等待安装器进程结束并检查退出码。

| 退出码 | 处理 |
| --- | --- |
| 0 | 操作完成，或已经处于目标状态 |
| 1、2 | 依赖或启动失败、参数错误或已取消 |
| 10 | 应用、作业或任务仍在运行，或维护锁与文件系统不可用 |
| 11 | 原安装目录的内容无法核实，原文件保留 |
| 12 | 仍有客户端引用当前 MCP 脚本，先处理接入 |
| 13 | 数据、配置或文件操作失败，检查存储状态 |
| 14 | 发现中断后的额外变化，需要先备份并核对现场 |
| 15 | 上次操作已恢复，本次没有继续升级或卸载 |
| 16 | 请求恢复时没有未完成记录，未改动安装目录 |

## 构建和复验

在源码根目录用 Windows PowerShell 运行以下命令。
在源码根目录用 Windows PowerShell 构建，再把这次生成的安装包路径交给验收脚本。省略 `-SetupPath` 会重新构建。
```powershell
$setup = .\windows\build.ps1 | Select-Object -Last 1
.\windows\verify.ps1 -SetupPath $setup
```

[构建脚本](../windows/build.ps1)使用系统 Framework64 编译器，从 NuGet 获取 WebView2 SDK 1.0.3537.50 并核对 SHA256。两个脚本都可用 `-SdkPackage` 指定已下载的 nupkg。每次在 `.local\windows\` 的独立目录生成安装包，构建脚本最后一行输出路径。三个程序的产品名和版本号在构建时写入，版本取自 `plugin.json`。

[验收脚本](../windows/verify.ps1)隔离用户目录、命令入口和回环端口，应用列表用随机的 `Pigeon-lab-*` 键名，不碰本机已安装的那一份。脚本构建后静默安装，再从已安装的目录加载[服务](../windows/server.mjs)执行[集成测试](../windows/test.mjs)。窗口验收要求网页已进入应用模式，且页面控制器已加载。脚本模拟标题栏关闭、确认回环仍响应，再强制结束这次的宿主，核对服务退出和重启后的设置恢复。最后用应用列表登记的命令卸载，保留构建目录以便诊断。

传入 `-SetupPath` 可直接测试已有安装包，不会重新编译。也可以传 `-PreviousSetupPath` 指向旧安装包，在临时目录先装旧包，再升级。旧包必须命中[验收脚本](../windows/verify.ps1)中的 SHA256 清单。旧包是正式版时，脚本先启动旧版写入设置，确认新安装包拒绝升级运行中的旧版；退出后再写入任务记录和 MCP 配置，升级后核对安装目录与新包内容逐文件一致、清单可信、版本号来自新包，设置、记录、MCP 配置和快捷方式不变，新宿主能读到旧设置，最后照常跑完全部维护和卸载验收。[工作流](../.github/workflows/windows.yml)从 Release 下载工作流指定的旧版，核对固定的 SHA256 后跑这一轮。发布新正式版后把它的 SHA256 加进脚本的表，并更新工作流里的下载地址和摘要。脚本还会测试修改文件、额外文件、活动任务和未撤销的 MCP 阻止维护，验证被迫中断后恢复、第三方配置和个人文件保留。[维护测试](../windows/maintenance.test.mjs)使用独立子进程模拟备份、切换、快捷方式写入三个断点，故障注入只在测试目录生效。

没有图形桌面时 `-NoWindow` 只验安装、服务和卸载。使用微软签名的固定版运行时可在测试进程内设置 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER`，指向 `msedgewebview2.exe` 所在目录。不要用真实账号目录、登录凭据或正式服务端口做测试。

## Windows 对接范围

| 环节 | 实现和限制 |
| --- | --- |
| 宿主和本机服务 | [WinForms 与 WebView2](../windows/Pigeon.cs)通过父子进程管道确认服务已就绪。限制导航、弹窗、下载和网页权限。HTTP 检查 Host、Origin 和浏览器请求来源。正文不全、超时、窗口退出导致服务断开时，待确认任务不能放行。 |
| 清晰度和缩放 | [清单](../windows/Pigeon.manifest)和[应用配置](../windows/Pigeon.exe.config)声明按显示器缩放绘制，窗口大小按屏幕缩放换算。Ctrl+滚轮、触控板捏合和 Ctrl+加减号不缩放界面。 |
| 数据和恢复 | 设置默认放在 `%APPDATA%\Pigeon\settings.json`。数据默认在 `%USERPROFILE%\.config\pigeon`，沿用 `XDG_CONFIG_HOME`、`PIGEON_HOME` 和 `PIGEON_SETTINGS_FILE` 的覆盖规则。WebView2 缓存位于 `%LOCALAPPDATA%\Pigeon\WebView2`。重启时检查失去看护进程的任务，不自动重发。 |
| MCP 和 ACP | MCP 配置使用绝对路径 `node.exe` 和独立的 `mcp.mjs` 参数。更新和删除前同时比对两者。按[固定安装目录](../plugin/scripts/lib/windows.mjs)识别原生 EXE 和支持的 npm 入口。对 `.cmd`、`.ps1` 只读取对应包的入口信息，不执行任意批处理。固定目录里找不到时再按 `PATH` 找，跳过网络路径和相对路径。DSH 认 npm 包 `@deepseek-ai/dsh`，反重力只用命令行 `agy`（`%LOCALAPPDATA%\agy\bin`），不经桌面应用。ACP 不允许任务指定程序，拒绝额外授权。 |
| 取消与隔离 | [作业对象](../windows/Job.cs)在启动 CLI 前建立，按任务隔离后代进程，标准输入输出按字节转发。外部停止前核对作业宿主路径和登记的启动时间。 |
| Magpie | [只读代理](../windows/magpie.mjs)限制三个接口、端口、响应大小和超时，屏蔽敏感字段。关闭集成时拒绝读取。 |
| 反重力额度 | [agy 读取](../windows/agy.mjs)运行 `agy usage --json`，只返回两组额度和重置时间，不带账号和原始报错。 |

每个安装包都在 GitHub Actions 的 Windows 机器上自动验收全新安装、从指定的旧版升级、服务测试、WebView2 应用模式、托盘、重启和卸载。目录选择器、顾问接口和续聊还没有在 Windows 实机上单独验收。官方 Codex CLI 0.179.0 已能读取 MCP 配置，Copilot CLI 1.0.129 已完成无登录 ACP v1 初始化。同连接随机口令往返使用测试替身，真实账号推理、Claude 浏览器授权、真实 Magpie、跨电脑和 WSL 仍需分别验证。当前 Windows 版未提供开机启动、自动下载安装新版、原生 hook 安装和完整的数据迁移界面。

## 为什么先沿用现有架构

[NSH（Native Shell）](https://nsh.dev/docs/windows/) 能做 Windows 原生界面和安装包，也能嵌入 WebView2。嵌入现有网页仍需提供本机服务，改用原生控件则要重写 DOM 和 CSS 界面。NSH 的[标准模块](https://nsh.dev/modules/standard-modules/)能按授权启动子进程，但没有完整的 Node.js 兼容层。沿用插件仍需 Node，换壳也解决不了各家 CLI 的发现、登录和权限问题。等有跨平台原生界面的明确需求，再评估 NSH。

## NSH 界面原型的进度

已用 Native Shell 0.10.0 和原生 TSX 做出独立的 macOS 交互样例。频道和指挥台可切换，能选任务、查看两条分支和展开回信。原型只使用示例数据，没有接入真实派单服务，也没有随本版发布。

## Claude Code 登录也需要 Windows 宿主配合

Mac 主窗口用 `WKScriptMessageHandlerWithReply` 发起单一登录操作。Windows 宿主提供“请求登录并返回状态”操作，通过 WebView2 的 `WebMessageReceived` 接收。按[微软安全建议](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security)核对顶层文档、消息来源、本机端口和固定参数，在原生确认前后复查来源与收件开关，导航或取消时中止。宿主只启动可信的 `claude.exe auth login --claudeai`，由默认浏览器完成授权。丢弃登录输出，用 `auth status --json` 复查。网页不能指定路径、参数或读取凭据。

验收时分别覆盖独立 CLI、只安装桌面版、未登录、授权取消和宿主缺少登录接口。没有原生接口就展示独立 CLI 的登录办法，缺少可执行程序时引导安装。桌面版当前登录状态和 WSL 里的账号均不能代替本机 CLI 登录。

## 各条接入路径要分开验

- **本机派活。** [ACP 接收方与命令](GUIDE.md#通过-acp-接活)按入口独立测试。Claude Code 的插件派活和[命令行收件](GUIDE.md#接入-claude-code)分别启用。Windows 使用独立的 `claude.exe`，也会查找官方 npm 包内的程序。DSH 复核 `dsh headless` 的 MCP 补丁，反重力只测 `agy`。MiniMax 用 `mmx auth status` 检查登录，接活限单次文字。
- **Codex 与跨电脑。** Windows 当前的 `/api/setup` 检查本机能否找到 Codex，登录状态尚未确认时显示待核实。[Mac 登录检查](../mac/Sources/Pigeon/CodexLogin.swift)使用环境变量中的非空密钥信号或 `codex login status` 的明确结果，保留的配置目录和认证文件无法单独证明当前登录状态。这些信号不能证明桌面中继可用。Windows 接入页提供 [SSH 派活](GUIDE.md#跨电脑ssh-派活)，隐藏 Codex 应用内中继入口。Mac 的[中继](../plugin/scripts/lib/post.mjs)还依赖桌面进程检测、[sqlite3 只读会话](../plugin/scripts/lib/codex-state.mjs)、`codex queue` 和[中继对话里的远程工具](../plugin/scripts/lib/relay.mjs)，每次转发要跑一轮模型。经中继只能派给远端的 Codex。SSH 在 Windows 上还没用两台真机试过。经 magpie 派活未实现。
- **本机 Magpie。** [Windows 只读接口](../windows/magpie.mjs)与 [Mac 只读接口](../mac/Sources/Pigeon/Magpie.swift)读取 `/api/hello`、`/v1/models` 和 `/v1/magpie/quotas?kept=1`，按白名单返回并遮盖邮箱。端口先看 `MAGPIE_PORT`，再读[官方配置](https://usemagpie.ai/docs/integrate)的 `port`，最后用 3425。Windows 默认在用户目录下的 `.config/magpie/settings.json`，设置了 `XDG_CONFIG_HOME` 则从该目录下找。能读额度不代表 CLI 已登录。

## 正式版前的复验清单

1. 用隔离用户目录和随机回环端口，从安装包启动，确认进入应用模式、SSE 断线能恢复、异源请求被拒。用假 CLI 和假网关覆盖中文及空格路径、缺依赖、未登录、超时、取消和邮箱打码。停止一单不留子进程，也不影响并行任务。
2. 先验 [Windows 原生 Codex](https://developers.openai.com/codex/windows/) 经 MCP 派活、[Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) 经 [`copilot --acp --stdio`](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) 接活。两家都有 Windows 安装说明，接收命令也与仓库一致，ACP 仍处于公开预览。用专用测试身份，按[首单规则](../plugin/scripts/lib/verification.mjs)由原指挥取回随机口令，只有 `verification.matched === true` 才通过。记录版本、安装来源和执行环境，其他组合与 WSL 分开验。
3. 验证 magpie 自定义端口、断开和恢复，未安装时仍能独立派活。跨电脑另用两台测试机验证放行、拦下和回信。需要确认时，应用不可达、超时或看不全正文都不得发送，不能依赖 Mac 的 [osascript 回退](../plugin/scripts/lib/confirm.mjs)。
