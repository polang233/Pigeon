# 第一次贡献 Pigeon

从仓库根目录运行下列命令。先看[使用说明](docs/GUIDE.md)了解要改的操作，再按[目录表](docs/DEVELOPMENT.md#目录)找到实现。

## 构建和测试

准备 Node.js 22.15 或更新版本。只改网页时，运行 `python3 tools/serve.py 5189`，打开终端打印的地址。这里的派活、登录和额度都用示例数据。

- Mac 用 Swift 6。运行 `mac/scripts/build-app.sh` 会替换 `build/Pigeon.app`。已有同名开发包时，先按[构建说明](docs/DEVELOPMENT.md#从源码构建)换输出目录。
- Windows x64 用 PowerShell，按[构建和复验](docs/WINDOWS.md#构建和复验)测试刚生成的安装包。
- 按改动运行[对应测试](docs/DEVELOPMENT.md#测试)。修复问题时，尽量把复现步骤写成测试。改了分派或打码逻辑，检查 `tests/fixtures/` 的共用用例和各端实现。测试使用临时用户目录、独立回环端口和模拟客户端，避开日常配置和端口 `47321`。

## 改代码和界面文字

- 网页纯逻辑放在 `web/src/core/`，界面放在 `web/src/views/`，应用与演示的数据接入放在 `web/src/backend/`。渲染用户内容用 `html` 模板转义。详见[网页约定](web/README.md#约定)。
- 改跨模块字段时，对照[接口约定](docs/CONTRACT.md)检查发送方和接收方。改频道归类时先看[现行规则](docs/CHANNELS.md#现在怎么归2026-12-22-起)。
- 网页和原生界面共用 `web/i18n/`，命令行用 `plugin/i18n/`。同一个键补齐简中、繁中和英文，保留占位符。按[加一句话](docs/i18n.md#加一句话)检查词表。

## 提交改动和报告问题

提交前用 `git diff` 核对内容，用 `git diff --check` 检查空白错误。只暂存本次修改，检查 `git diff --cached` 后提交。在拉取请求里写明改了什么、如何复现、跑过哪些检查、哪些没测。界面改动可附脱敏截图。请分开说明模拟测试和真实客户端结果。

报告问题时，在仓库的 [Issues](https://github.com/polang233/pigeon/issues) 里写出系统、Pigeon 和相关客户端版本、复现步骤、预期与实际结果。附上必要的错误片段，遮掉账号、密钥、私人路径和对话内容。
