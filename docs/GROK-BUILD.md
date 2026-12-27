# Grok Build 与 Pigeon

Pigeon 继续用 `cursor` 标识 Cursor / Grok Build。macOS 正式版的新装应用叫 `Grok Build.app`，原地升级可以保留 `Cursor.app`，正式版 bundle ID 都是 `com.todesktop.230313mzl4w4u92`。Pigeon 也识别 `Cursor.app` 包内的 `Contents/Resources/app/bin/grok-build` 启动器，以及官方列出的两个 Nightly 包名和 Nightly bundle ID。原地升级路径已在 3.35.11 核对。 [更名公告](https://forum.cursor.com/t/cursor-is-now-grok-build/179623) · [macOS 部署说明](https://docs.grok.com/build/agents-window/enterprise/deployment-patterns) · [桌面命令入口](https://formulae.brew.sh/cask/grok-build-app)

## 桌面应用经 MCP 派活

正式版沿用 `~/.cursor/mcp.json`。在 Pigeon 接入页手动添加 MCP，或先用 `pigeon agents plan cursor --places config` 查看预览。原有 Pigeon 项继续使用 `--client cursor --place config`，其他 MCP 项照原样保留。Grok Build 终端版也支持读取 Cursor 的 MCP 配置，同时有自己的 TOML 配置入口。Nightly 在这次改动里只做安装和运行检测。 [Agents Window 的 MCP 配置](https://docs.grok.com/build/agents-window/mcp)

## 本机通过 ACP 接活

| 本机入口 | Pigeon 开发预览行为 |
| --- | --- |
| 原版 `cursor-agent acp` | 用户手动开启 `acp` 后可接活。原版与新版共存时优先用原版。 |
| 统一 Grok Build CLI 2.x | 只有可识别的新版时，单独启用 `grok-acp` 后可经本机 stdio 接一轮任务。 |
| 旧 Grok CLI、来源未确认的 `grok` 或 `cursor-agent` 别名 | 只显示诊断。 |

本机已有原版 `cursor-agent` 时，使用 `pigeon agents add cursor --places acp`，再用 `pigeon agents test cursor --places acp` 检查 stdio 握手。原版自测只发送 `initialize`。

仅安装统一 CLI 时，先在账户中确认已关闭自动充值和按需用量，并确认允许消耗的订阅用量或已购积分。`grok-acp` 是单独的接活授权，使用固定的第一方 Grok 4.7。Pigeon 无法从 ACP 查看账户的充值和额外用量开关。已有原版 `acp` 授权时需要重新选择。新版启用后若原版入口重新出现，接活会停下，直到明确选回原版。 [用量与额外收费](https://docs.grok.com/build/agents-window/help/account-and-billing/overages) · [Grok 4.7 模型](https://docs.grok.com/build/agents-window/models/grok-4-7)

```sh
pigeon agents plan cursor --places grok-acp
pigeon agents add cursor --places grok-acp
pigeon agents test cursor --places grok-acp
```

新版自测检查 ACP 初始化返回的认证方式是否包含可用的 `cached_token` 选项。它不执行登录检查或认证，也不发送任务。关闭新版接活用 `pigeon agents remove cursor --places grok-acp`。正式版 MCP 接入仍用 `--places config`。

### 版本、认证与权限

- 桌面包里的 `grok-build` 是桌面启动器。统一终端 CLI 的 `grok` 来自单独安装，旧 `xai-grok-shell` 也有 `agent stdio`。Pigeon 筛选 `$GROK_HOME/downloads`（默认 `~/.grok/downloads`）下官方 `agent-host-2.x` 布局的 `grok` 链接，再以 `--no-auto-update --version` 核对版本和文件名。只有一个候选通过时才接入。官方安装器生成的 `cursor-agent` 别名按其实际目标识别。 [官方安装说明](https://docs.grok.com/build/agents-window/help/getting-started/install) · [统一 CLI 版本识别](https://docs.grok.com/build/whats-new) · [统一 CLI 安装器](https://x.ai/cli/unified/install.sh)
- 新版 CLI 以 `--no-auto-update --permission-mode default --no-subagents agent --no-leader --model grok-4.7 stdio` 启动。接入列表只检查入口。启用和实际接活时通过 `grok --no-auto-update whoami --format json` 核对当前登录与令牌状态标记，Pigeon 不打开凭据文件，也不记录身份信息。子进程使用精简环境，禁用 API 密钥认证。实际接活时以 `initialize` 开始，再用 `cached_token` 和 `_meta.headless: true` 执行 `authenticate`。凭证值由 CLI 自己使用。自定义计费、端点、模型覆盖和检测到的受管文件会让 Pigeon 停下。 [Headless 与 ACP](https://docs.grok.com/build/cli/headless-scripting) · [认证与凭证优先级](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/02-authentication.md) · [ACP 运行参数](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md)
- 认证成功后只建一个会话。确认第一方模型与返回的速度档后才发正文。Pigeon 拒绝收到的 ACP 权限请求，Grok 已有的工具允许规则仍由 CLI 执行。子进程配置请求零次推理重试。遇到认证、额度或模型错误时，Pigeon 结束这轮，不自动重发，也不回退到其他模型、API 密钥或云端。模型推理使用 Grok 服务，本机 stdio 路由与云端任务入口分开。 [推理重试设置](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/26-config-reference.md) · [Grok 权限规则](https://docs.grok.com/build/features/permissions) · [云端会话入口](https://docs.grok.com/build/features/cloud-send)

## 能在 Grok Build 里用 Magpie 的其他模型吗

先确认你在用哪个入口。能列出模型、能实际推理、是否计费，需要分别确认。

| 使用位置 | 适用范围 |
| --- | --- |
| 统一版 Grok Build CLI 2.x | 支持 [自定义模型](https://docs.grok.com/build/settings/reference)。本地运行时可以使用 Magpie 的 OpenAI 兼容地址。 |
| 标准桌面版 | [自备密钥](https://docs.grok.com/build/agents-window/help/models-and-usage/api-keys)只覆盖支持的聊天模型。请求仍经过服务端。在设置里看到 API Key 不代表能连到你电脑上的 `127.0.0.1`。Magpie 的 [Cursor Private Inference 教程](https://usemagpie.ai/docs/cursor-private-inference)针对专用构建。 |
| 云端 macOS | 云机上的 `localhost` 指向那台云机。不要公开本机网关、上传登录目录或假设计费由本地订阅承担。先在界面核对云端可选模型和用量。 |
| Pigeon 的 `grok-acp` | 只接第一方 Grok 4.7。侦测到自定义模型或计费配置时会停止。Pigeon 读取 Magpie 模型列表不会自动改动任何客户端。 |

### 本机终端用自定义模型

在「频道 → Pigeon → Grok Build」展开「在本机 Grok CLI 用 Magpie 模型」，选择本机 Magpie 列出的模型，预览并复制配置片段。这里复用「设置 → Magpie」已经允许读取的模型列表。关闭 Magpie 会清空列表。片段只含模型 ID、本机端口和密钥变量名，不会安装 CLI、写入文件或请求模型。

如需单独试用，给这个终端会话使用独立的 `GROK_HOME`，保留原来的官方 CLI 登录目录。下面是放在该目录 `config.toml` 中的示例。模型名按 Magpie 的模型列表原样填写，端口用本机 Magpie 显示的值，密钥通过该进程的环境变量提供。不要把真实密钥写进项目。

```toml
[model.magpie_local]
name = "Magpie local"
model = "<Magpie 中的完整模型 ID>"
base_url = "http://127.0.0.1:3425/v1"
env_key = "MAGPIE_API_KEY"
api_backend = "chat_completions"
max_retries = 0
supports_backend_search = false
```

先运行 `grok --no-auto-update models` 检查是否列出 `magpie_local`。确认目标模型的收费方式、工具调用支持和预算后，才能用 `grok --no-auto-update --model magpie_local` 开始会话。同一次提问可能产生多次推理请求。它消耗的是实际模型提供方的额度或费用。

### 云端 Mac、Windows 与实时画面

在「频道 → Pigeon → Grok Build」选择系统和验收对象。默认选择「安装包」，只附上对应平台的安装包和摘要。要检查测试集时选择「源码」，只使用审阅过的源码归档。打开 Grok Build，在「从头开始 → 云端」选 [macOS](https://docs.grok.com/build/agents-window/cloud-agent/macos) 或 [Windows](https://docs.grok.com/build/agents-window/cloud-agent/windows)。查看模型和费用后才发送，在「应用 → 桌面」看实况。云机里的本机回环地址指向云机自己。Pigeon 没有取得云端账号、云机或 [Cloud Agents API](https://docs.grok.com/build/agents-window/cloud-agent/api/endpoints) 密钥。

### 测试覆盖

- 实际验证了原版 `cursor-agent acp` 和官方 Grok Build 2.0.25 的未登录 ACP v1 初始化。后者返回未登录，不能冒充已经认证。
- 统一版 CLI 2.0.25 在隔离目录中成功列出自定义模型，向本地测试服务发送了 OpenAI 兼容流式请求并读到预期回复。一次提问观察到两次请求。没有使用真实 Magpie 密钥、转发真实任务或验证真实账单。
- 接活成功、认证拒绝、模型变更、工具权限拒绝和回执由测试替身覆盖。云端桌面已独立测试，不能由此推断本机 ACP 认证、计费或各家 Agent 账号可用。
