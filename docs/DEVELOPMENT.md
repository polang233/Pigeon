# 开发

第一次贡献请先看[贡献指南](../CONTRIBUTING.md)。这里列出构建、测试、截图和目录。接口见 [CONTRACT.md](CONTRACT.md)，界面设计沿革见 [DESIGN.md](DESIGN.md)。

## 从源码构建

以下命令从仓库根目录执行。Windows 见[构建和复验](WINDOWS.md#构建和复验)。Mac 需要 macOS 14 或更新版本、Xcode 命令行工具（Swift 6）和 Node.js 22.15+。只改网页可以先用[演示模式](../web/README.md#怎么看)。

构建脚本会替换输出目录中的 `Pigeon.app`。默认产物是 `build/Pigeon.app`，可先用 `PIGEON_BUILD_DIR` 指定其他目录。

```bash
mac/scripts/build-app.sh
```

下面的命令会打开应用，默认使用当前用户的配置。只跑测试无需打开。

```bash
open build/Pigeon.app
```

要生成可分发的安装包（`build/Pigeon-<版本>.dmg`：带箭头和中英提示的安装窗口，加一份 `打不开时看这里 Read Me First.rtf`）：

```bash
mac/scripts/build-dmg.sh
```

默认编 Apple 芯片和 Intel 的通用二进制，ad-hoc 签名，不公证。有 Apple Developer 账号时，设 `PIGEON_SIGN_IDENTITY`（Developer ID Application 证书的名字）和 `PIGEON_NOTARY_PROFILE`（先用 `xcrun notarytool store-credentials` 存好的凭据名）再跑，脚本会签名、公证、staple（这条路还没在有证书的机器上跑过）。`PIGEON_BUILD_DIR` 能把产物放到别的目录。

要和正式版同时开着试，打隔离测试版。它有自己的名字、端口和主目录，不会动真实的设置和 agent 配置，各家命令行在里面是没登录的状态：

```bash
mac/scripts/build-test.sh
```

安装包带有 `PIGEON_PACKAGED` 编译标记，不写入源码目录。`build-app.sh` 会检查程序里有没有这台电脑的路径，有就停止打包。

网页预览用 Python 3。下面的命令启动一个只提供公开素材的演示服务。

```bash
python3 tools/serve.py 5189
```

用浏览器打开终端打印的地址。页面使用示例数据。首次引导、模拟本机服务和离线预览见[网页说明](../web/README.md#怎么看)。

开发时也可以不打包，直接跑：

```bash
(cd mac && swift run)
```

应用默认监听 `127.0.0.1:47321`。调试时用 `PIGEON_PORT` 另选空闲端口。`PIGEON_HOME` 只重定向数据和入口目录，Mac 应用仍读写 `HOME` 下的设置。要隔离验证，优先用[测试](#测试)或 [Apple 芯片 Mac 验证脚本](CLOUD-MACOS.md#运行)。详见[环境变量](CONTRACT.md#环境变量)。

原生刘海面板的代码在 `mac/Notch/`（单独的 Swift 包 `PigeonNotch`），应用经 `mac/Sources/Pigeon/NotchBridge.swift` 把本机服务的数据交给它。

### 核心脚本

`plugin/scripts/` 下的 `.mjs` 都由 TypeScript 生成。改文件头指向的 `core/src/**/*.mts`，相对导入写运行时的 `.mjs` 路径。新增模块时，在 `core/modules.json` 登记产物路径和权限，普通文件用 `644`，可执行入口用 `755`。

用户直接运行插件里的脚本即可。`core/` 和开发依赖只在开发、构建和校验时使用。

```bash
cd core
npm ci --ignore-scripts  # 首次开发或锁文件变更后
npm run typecheck       # 只查类型
npm run build           # 重新生成，连同源码一起提交
npm run check           # 比对清单、内容和执行权限，不改仓库
npm test                # 构建校验、独立入口和预加载测试
```

`smart-rank` 同时生成插件和网页两份。删除模块时一并删除源码、清单项和对应产物。生成命令不会清理多余文件。

### 测试

按改动选测试。下面每行都从仓库根目录独立运行。检查输出中的用例数和跳过数。若从 agent 会话运行插件测试，继承的会话身份可能触发审批。Apple 芯片 Mac 可用 `/bin/bash -p tools/verify-macos.sh --only plugin` 从空环境验证。

```bash
node tools/i18n.mjs check      # 三语词表
node --test tools/preview.test.mjs  # 离线预览
node --test web/test          # 网页的纯逻辑
node --test plugin/tests      # 插件和命令行
PIGEON_TEST_CLAUDE=<claude 的路径> node --test plugin/tests/theme.test.mjs  # 换主题的插件，claude 在 PATH 里时不用写路径，都没有就跳过
(cd mac && swift test)        # 应用的本机服务
(cd mac/Notch && swift test)  # 原生刘海面板
(cd mac && swift build) && node --test tests/e2e  # 真实本机服务和 CLI，模拟接收方
```

只测[首单接力](../tests/e2e/verified-handoff.test.mjs)，在仓库根目录执行。源码模式没有调试二进制时会跳过，先构建：

```bash
(cd mac && swift build) && node --test tests/e2e/verified-handoff.test.mjs
```

**验打包产物**时直接指向本次构建的 `.app`，检查包内的应用、网页、插件和生成的 MCP 入口。执行测试无需先安装或打开应用。

```bash
mac/scripts/build-app.sh && PIGEON_TEST_APP="$PWD/build/Pigeon.app" node --test tests/e2e/verified-handoff.test.mjs
```

测试使用临时 HOME、独立回环端口和无界面模式。模拟 Codex 客户端从空配置选指挥，走实际 MCP 入口调用 `pigeon_whoami`、`pigeon_verify`、`pigeon_wait` 和 `pigeon_read`。模拟的 `cursor-agent acp` 检查空工作目录并回显口令。测试还检查人工验收的同源限制和应用重启后的验收记录、正文与回信。它不调用真实模型，也不覆盖客户端自己的审批界面或各家 CLI 的真实登录。

规则匹配（`tests/fixtures/dispatch-cases.json`）和诊断脱敏（`tests/fixtures/secrets-cases.json`）各有一份共用用例，几处实现都要跑过。这些测试都不碰真的 Codex 应用，也不替代在真机上试。

### 发布说明里的更新内容

在 GitHub Release 正文开头放下面的块，换成实际改动。每种语言写一到五条，每条一行，尽量短。块要放在正文前 16 KiB 内。启动提示只用第一条，关于页每条最多显示 100 字。

```markdown
<!-- whatsnew:zh-Hans -->
- 任务多时，打开任务列表更快。
- 修复回信偶尔显示不全的问题。
<!-- /whatsnew -->

<!-- whatsnew:zh-Hant -->
- 任務多時，開啟任務列表更快。
- 修正回覆偶爾顯示不全的問題。
<!-- /whatsnew -->

<!-- whatsnew:en -->
- Long task lists open faster.
- Fixed replies that sometimes appeared incomplete.
<!-- /whatsnew -->
```

优先用界面语言。繁中缺失时先找简中，再找英文，最后用任意可用块。没有可用块时从普通列表提取，跳过安装、校验等小节。预览只显示文字，完整说明仍在发布页。演示页打开「设置 → 关于」，点「检查更新」即可预览。

### README 的截图

文档截图放在 `docs/images/`。`tools/shots.mjs` 从演示页生成中英文截图，例如 `stage.png` 和 `stage.en.png`。Windows 项目选择的两张图不在脚本的截图清单里。先开演示服务，再在另一个终端运行截图命令。示例及语言参数见[网页预览](../web/README.md#怎么看)。

```bash
python3 tools/serve.py 5189
```

```bash
node tools/shots.mjs http://127.0.0.1:5189/
```

```bash
node tools/shots.mjs http://127.0.0.1:5189/ docs/images stage,channels,rules,connect,usage,changes,ext-themes,ext-pets,ext-plugins,notch-overview,notch-approve,notch-compose --lang=en
```

`tools/shots.mjs` 默认用无界面的 Microsoft Edge（可用 `PIGEON_SHOTS_BROWSER` 指向已安装的 Chromium 或 Headless Shell 可执行文件）打开演示页、点几下、存成 PNG（窗口截图缩到 1600 宽），默认写进 `docs/images/`；第三个参数能只截其中几张，比如 `node tools/shots.mjs http://127.0.0.1:5189/ docs/images stage,rules`；`--lang=en`（或 `--lang=zh-Hant`）让演示页以为系统是这种语言，文件名后面带上语言。`relay` 只用在中文的使用说明里，英文不用截。`layout` 截取布局菜单，`notch-bars,notch-aurora,notch-pixel,notch-off` 生成使用说明里的四种灯效图。`ext-themes,ext-pets,ext-plugins` 截扩展页，图片从各项目的网站取，要联网。提交前检查图片中的文字、裁切和隐私信息。

## 目录

| 路径 | 内容 |
|---|---|
| `windows/` | Windows 宿主、安装器、Node 本机服务和集成测试，见 [WINDOWS.md](WINDOWS.md) |
| `mac/` | Mac 应用：窗口、内置本机服务（`127.0.0.1:47321`）、菜单栏、连接检测、等你处理的一队、把消息交给自带的 `pigeon.mjs` 发出、读 magpie、打包脚本 |
| `mac/Notch/` | 原生刘海面板，单独的 Swift 包 `PigeonNotch`：库、演示程序 `PigeonNotchDemo`、测试 |
| `web/` | 应用窗口里的界面（指挥台、频道、分派规则、接入、设置）：`index.html`、`app.css`、`src/`、`art/`、`test/`；同一套代码在没有应用时进演示模式。说明见 [web/README.md](../web/README.md) |
| `core/` | 核心脚本的 TypeScript 源码、模块清单和构建工具 |
| `plugin/` | Claude Code 插件与统一 CLI / MCP：`hooks/`、`pigeon-post` 和 `codex-delegation` 两个 skill、命令入口 `scripts/pigeon.mjs`、`scripts/mcp.mjs`、转发脚本；也会被打进应用 |
| `tools/` | 开发工具：`verify-macos.sh`（隔离验收）、`preview.mjs`（离线预览）、`serve.py`（演示服务）、`fake-hub.mjs`（假的本机服务，开发网页用）、`shots.mjs`（给 README 截图）、`i18n.mjs`（三种语言的词表并排看、加句子、检查）、`crew_svg.py`、`slice_sheet.py`（生成和切分美术图） |
| `tests/` | 跨模块的测试：`fixtures/` 里是几处实现共用的用例（分派规则、诊断脱敏），`e2e/` 使用真实本机服务和命令行，模拟 Codex、ACP 等接收方 |
| `assets/brand/` | 矢量品牌标志（`pigeon-logo.svg`）、圆角应用图标与 `make-brand.swift` / `make-icon.swift` 生成产物 |
| `assets/manor/` | 洋馆样式的原图（动作表和大厅），切好的在 `web/art/manor/` |
| `docs/GUIDE.md` | 使用说明：每样功能做到哪、命令行、跨电脑设置、限制 |
| `docs/DEVELOPMENT.md` | 这一页 |
| `docs/images/` | README 和使用说明里的截图（`*.en.png` 是英文界面的） |
| `docs/i18n.md` | 多语言：词表在哪、怎么加一句话、术语表 |
| `docs/ROADMAP.md` | 产品定位、P0–P4 阶段路线图与工程验收基准 |
| [DESIGN.md](DESIGN.md) · [CHANNELS.md](CHANNELS.md) | 界面设计沿革、频道归类与早期方案 |
| [VM-TESTS.md](VM-TESTS.md) · [first-run-2026-12-01.md](first-run-2026-12-01.md) | 虚拟机验收清单与记录、早期首装实测 |
| [GROK-BUILD.md](GROK-BUILD.md) · [CLOUD-MACOS.md](CLOUD-MACOS.md) | Grok Build 接入、云端 Mac 安装包与源码验收 |
| `docs/CONTRACT.md` | 应用、网页、刘海、插件之间的接口约定 |
| `docs/TODO.md` | 细项待办清单与后续小改进 |
| `README.md`、`README.en.md` | 中文和英文的介绍页 |
| `CHANGELOG.md` | 每个版本改了什么 |
| `LICENSE` | MIT 开源协议 |
