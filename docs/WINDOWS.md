# Windows 可行性与原型验收

**推荐保留 `web/`、本机 HTTP 接口和 Node 插件，在 Windows 上用 WebView2 加载网页，另实现本机服务。** 要用 Windows 用户已登录的 CLI 和本机 magpie，执行端也得在 Windows 上。Mac 的服务只监听本机回环地址。仓库目前没有 Windows 宿主、安装包或真机验收结果。

## 为什么先沿用现有架构

[NSH（Native Shell）](https://nsh.dev/docs/windows/) 能做 Windows 原生界面和安装包，也能嵌入 WebView2。嵌入现有网页仍需提供本机服务，改用原生控件则要重写 DOM 和 CSS 界面。NSH 的[标准模块](https://nsh.dev/modules/standard-modules/)能按授权启动子进程，但没有完整的 Node.js 兼容层。沿用插件仍需 Node，换壳也解决不了各家 CLI 的发现、登录和权限问题。等有跨平台原生界面的明确需求，再评估 NSH。

## NSH 界面原型的进度

已用 Native Shell 0.10.0 和原生 TSX 做出独立的 macOS 交互样例。频道和指挥台可切换，能选任务、查看两条分支和展开回信。原型只使用示例数据，没有接入真实派单服务，也没有随本版发布。

## Claude Code 登录也需要 Windows 宿主配合

Mac 主窗口用 `WKScriptMessageHandlerWithReply` 发起单一登录操作。Windows 宿主应为前端提供相同的“请求登录并返回状态”能力，通过 WebView2 的 `WebMessageReceived` 接收。按[微软安全建议](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security)核对顶层文档、消息来源、本机端口和固定参数，在原生确认前后复查来源与收件开关，导航或取消时中止。宿主只启动可信的 `claude.exe auth login --claudeai`，由默认浏览器完成授权。丢弃登录输出，用 `auth status --json` 复查。网页不能指定路径、参数或读取凭据。

验收时分别覆盖独立 CLI、只安装桌面版、未登录、授权取消和宿主缺少登录接口。没有原生接口就展示独立 CLI 的登录办法，缺少可执行程序时引导安装。桌面版当前登录状态和 WSL 里的账号均不能代替本机 CLI 登录。

## 现有代码与 Windows 缺口

| 环节 | 已有实现 | Windows 要补的部分 |
| --- | --- | --- |
| 窗口与服务 | [网页](../web/src/backend/live.js)通过 `/api/lofts` 判断应用模式，用 `/events` 收 SSE。[Swift Hub](../mac/Sources/Pigeon/Hub.swift) 用 Network 提供回环服务，[窗口](../mac/Sources/Pigeon/WindowChrome.swift)用 AppKit 和 WKWebView。 | 按[接口约定](CONTRACT.md)实现服务，保留 Host、Origin 校验和确认队列。先用系统标题栏和托盘处理待确认任务。[页面适配](../web/src/backend/adapt.js)已认远端盘符，本机仍写死为 Mac。 |
| 打包与入口 | [打包脚本](../mac/scripts/build-app.sh)把网页和插件复制进 `.app`，[发件端](../mac/Sources/Pigeon/Sender.swift)另找系统 Node。[MCP 入口](../plugin/scripts/lib/connect.mjs)生成 `/bin/sh` 脚本，[Claude 钩子](../plugin/hooks/hooks.json)也调用 shell。 | 安装包检查 [WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) 和仓库要求的 Node.js 22.15+。MCP 优先用绝对路径 `node.exe` 和独立脚本参数，另适配钩子、升级和卸载。 |
| 配置与数据 | [Paths.swift](../mac/Sources/Pigeon/Paths.swift) 和 [common.mjs](../plugin/scripts/lib/common.mjs) 默认从 `~/Library/Application Support/Pigeon/settings.json` 读设置，数据默认在 `~/.config/pigeon`，支持 XDG 和数据迁移。 | 宿主、CLI、MCP 统一用户目录和覆盖规则，区分固定入口与可迁移数据。逐项核对[客户端配置](../plugin/scripts/lib/catalog.mjs)，尤其 Claude、VS Code 的 Mac 路径。 |
| 启停与记录 | [命令探测](../plugin/scripts/lib/acp-agents.mjs)按冒号拆目录，[停止任务](../plugin/scripts/lib/proc.mjs)依赖 `ps` 和进程组，[变更摘要](../plugin/scripts/lib/changes.mjs)写死 `/usr/bin/git`。 | 识别盘符、分号和可信安装目录。区分 `.exe` 与[批处理入口](https://nodejs.org/api/child_process.html#spawning-bat-and-cmd-files-on-windows)（`.cmd`、`.bat`），禁止把正文拼进 shell。按任务管理进程树，单独探测 Git。 |

## 各条接入路径要分开验

- **本机派活。** MCP 让指挥调用 Pigeon，[ACP](../plugin/scripts/lib/acp.mjs)让 Cursor、Gemini CLI、Copilot CLI、OpenCode 在本机接一轮，沿用各自的登录和项目权限，拒绝额外授权请求。Claude Code 插件负责派活，[命令行收件](../plugin/scripts/lib/claude.mjs)另行启用，用 `auth status --json` 和 `-p` 验证单轮文字。Windows 需独立发现可信的 `claude.exe` 并实测登录，不能沿用 Mac 桌面版附带路径。[DSH、Antigravity](../plugin/scripts/lib/agents.mjs) 分别核对 `dsh headless` 的 MCP 补丁、`agy` 与应用接口。[MiniMax](../plugin/scripts/lib/login.mjs) 用 `mmx auth status` 检查登录，接活仅限单次文本。
- **Codex 与跨电脑。** [登录检查](../mac/Sources/Pigeon/CodexLogin.swift)先看 `OPENAI_API_KEY` 或 `CODEX_HOME/auth.json`，缺少时才查 `codex login status`。这些信号不能证明桌面中继可用。[中继](../plugin/scripts/lib/post.mjs)还依赖桌面进程检测、[sqlite3 只读会话](../plugin/scripts/lib/codex-state.mjs)、`codex queue` 和[中继对话里的远程工具](../plugin/scripts/lib/relay.mjs)，每次转发要跑一轮模型。现有路径只通远端 Codex。远端其他 CLI、SSH、经 magpie 派活都未实现。
- **本机 magpie。** [现有代理](../mac/Sources/Pigeon/Magpie.swift)只读 `/api/hello`、`/v1/models` 和 `/v1/magpie/quotas?kept=1`，按白名单返回并遮盖邮箱。端口先看 `MAGPIE_PORT`，再读[官方配置](https://usemagpie.ai/docs/integrate)的 `port`，最后用 3425。Windows 默认在用户目录下的 `.config/magpie/settings.json`，设置了 `XDG_CONFIG_HOME` 则从该目录下找。能读额度不代表 CLI 已登录。

## Windows 真机原型通过条件

1. 用隔离用户目录和随机回环端口，从安装包启动，确认进入应用模式、SSE 断线能恢复、异源请求被拒。用假 CLI 和假网关覆盖中文及空格路径、缺依赖、未登录、超时、取消和邮箱打码。停止一单不留子进程，也不影响并行任务。
2. 先验 [Windows 原生 Codex](https://developers.openai.com/codex/windows/) 经 MCP 派活、[Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) 经 [`copilot --acp --stdio`](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) 接活。两家都有 Windows 安装说明，接收命令也与仓库一致，ACP 仍处于公开预览。用专用测试身份，按[首单规则](../plugin/scripts/lib/verification.mjs)由原指挥取回随机口令，只有 `verification.matched === true` 才通过。记录版本、安装来源和执行环境，其他组合与 WSL 分开验。
3. 验证 magpie 自定义端口、断开和恢复，未安装时仍能独立派活。跨电脑另用两台测试机验证放行、拦下和回信。需要确认时，应用不可达、超时或看不全正文都不得发送，不能依赖 Mac 的 [osascript 回退](../plugin/scripts/lib/confirm.mjs)。
