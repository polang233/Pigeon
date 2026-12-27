# 在 Grok Build 云端验证 Pigeon

在 Agents Window 选 **Cloud → macOS**。官方镜像运行在 Apple silicon 上，提供 macOS 26、Xcode、Node.js、Bash 3.2 和远程桌面。Hosted Cloud Agents 的 MCP 来自云端和团队设置，本机全局 MCP 配置留在本机。这套验证只需终端。 [macOS Cloud Agents](https://docs.grok.com/build/agents-window/cloud-agent/macos) · [MCP 配置](https://docs.grok.com/build/agents-window/mcp#configuration-locations)

## 先选验收对象

「频道 → Pigeon → Grok Build」默认生成安装包验收说明。要核对用户下载后的体验，附上单一 DMG 或仅含它的 ZIP 与 SHA-256。源代码测试使用独立归档。两次结果分别记录，避免把源码测试当成实际安装。

- 先核对附件，再只读挂载、复制到临时用户的 Applications，卸载镜像后核对签名、架构、版本和 build。`codesign --verify --deep --strict` 可验证文件完整性，Gatekeeper 评估单列。系统拒绝时保留结果，停止安装流程，勿修改安全设置。
- 在允许启动的隔离环境中，记录**第一次**打开接入页的结果和等待时间。空的客户端目录不表示已登录。用模拟 VS Code 服务核对 Copilot CLI 的添加、停用、重启和移除，再确认原服务未改动。
- 记录实际账号任务和模拟客户端各自的覆盖范围，分开记录 GUI 打开、服务接口和系统安装许可。只清理这次启动的进程、挂载和临时目录。

## 运行

在含有 `tools/verify-macos.sh` 的 Pigeon 源码根目录运行。可以使用已连接仓库的工作区，也可以在空白 Mac VM 上使用解压后的干净源码归档（含 `mac/`、`web/`、`plugin/`、`windows/`、`tests/`、`tools/` 和 `.claude-plugin/`）。脚本使用镜像已有的原生 arm64 Node.js 22.15+ 和 Xcode。源码到位后，验证只需 `127.0.0.1` 回环网络。Swift 包依赖来自仓库，应用使用本地 ad-hoc 签名。Pigeon、模型和 MCP 都无需账号、API key 或额外工具。Grok Build 启动 VM 本身仍遵循平台的联网要求。 [云端 Mac 镜像与网络要求](https://docs.grok.com/build/agents-window/cloud-agent/macos#secrets-and-network)

```bash
/bin/bash -p tools/verify-macos.sh
/bin/bash -p tools/verify-macos.sh --quick
/bin/bash -p tools/verify-macos.sh --only notch
```

默认顺序为 `web`、`plugin`、`swift`、`notch`、`package`、`e2e`。快速模式运行三语词表校验、Web 单元测试和离线预览测试。`--only` 可选任一项，其中 `--only e2e` 会先构建应用包。各项都有结果行，失败会返回非零退出码。打包检查 `Pigeon.app` 的 arm64 架构、ad-hoc 签名和资源。e2e 使用本轮应用包的二进制，安装与交接测试同时使用包内 Web 和插件资源。

脚本从空环境启动验证进程，每项使用独立的空 `HOME` 和 `TMPDIR`。Git 工作区会复制指定源码目录的当前内容，包含未提交的源码改动和未被忽略的新文件。源码归档按公开源码目录复制。源码副本、构建产物和测试夹具都在 `.local/cloud/macos/verify.*`，本轮目录在正常退出、失败和常规中断时会清理。测试中出现的账户、设置、接单程序和对话都由夹具生成。HTTP 验证只用回环端口，避开 `47321`。如果系统级 agent CLI 可能被兼容查找路径命中，相关套件会停在启动前。

## 可复制给 Grok Build 的任务

```text
在 Grok Build 云端 Apple silicon macOS 的终端验证我提供的 Pigeon 源码。使用当前源码版本。若任务给的是干净源码归档，在解压后的源码根目录运行同一命令。

运行 /bin/bash -p tools/verify-macos.sh，等全部项目结束。已提供源码即可离线运行，只需保留本机回环网络。使用镜像自带的工具。不要登录 Pigeon 或任何模型账号，不要添加 secrets、安装工具、挂载本机配置、连接额外 MCP 或走平台 API 派活。

按脚本的隔离规则执行。不要打开应用界面、启动正式 Pigeon 服务、使用 47321、读取机器上的用户配置、修改源码或云环境配置，也不要提交、推送或发布。只允许脚本在 .local/cloud/macos/ 下写入临时验证目录。遇到失败保留退出码，记录已脱敏的首条有效错误和相关测试名，不修改项目来让检查通过。

请将完整输出临时保存在本轮目录，结束后删掉。用简体中文回报
1. 源码版本（Git 短提交号或归档名称）、macOS 版本、架构、Node 和 Xcode 版本
2. 使用的命令、总退出码，以及 web、plugin、swift、notch、package、e2e 的通过、失败或未运行状态
3. 打包架构、签名验证结果、e2e 是否使用本轮应用包，以及本轮 verify.* 目录是否已清理
4. 每个失败项的测试名、文件行号和首条脱敏错误，任何未覆盖的项目

报告只贴必要的脱敏日志，不包含账号、凭据、私有路径、配置或对话内容。
```
