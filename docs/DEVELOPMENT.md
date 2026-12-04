# 开发

从源码构建、跑测试、仓库里各目录放的是什么。怎么用 Pigeon 见 [README](../README.md) 和 [使用说明](GUIDE.md)；应用、网页、刘海、插件之间的接口见 [CONTRACT.md](CONTRACT.md)，界面方案见 [DESIGN.md](DESIGN.md)。

## 从源码构建

需要 Xcode 命令行工具（Swift 6）和 Node.js（建议 22.15+；读取 DeepSeek Harness 的 zstd 对话记录需要 22.15+）。

在仓库目录下构建应用，产物是 `build/Pigeon.app`：

```bash
mac/scripts/build-app.sh
```

```bash
open build/Pigeon.app
```

要生成可分发的安装包（`build/Pigeon-<版本>.dmg`：带箭头和中英提示的安装窗口，加一份 `打不开时看这里 Read Me First.rtf`）：

```bash
mac/scripts/build-dmg.sh
```

默认编 Apple 芯片和 Intel 的通用二进制，ad-hoc 签名，不公证。有 Apple Developer 账号时，设 `PIGEON_SIGN_IDENTITY`（Developer ID Application 证书的名字）和 `PIGEON_NOTARY_PROFILE`（先用 `xcrun notarytool store-credentials` 存好的凭据名）再跑，脚本会签名、公证、staple（这条路还没在有证书的机器上跑过）。`PIGEON_BUILD_DIR` 能把产物放到别的目录。

只想看画面、不开 Mac 应用：在仓库目录下运行

```bash
python3 tools/serve.py 5190
```

再用浏览器打开它打印的地址（`http://127.0.0.1:5190`）。页面读不到应用，会进入演示模式：用示例数据，页面里画一个假的菜单栏和刘海，侧栏底下标"演示"。本机装了 magpie 时，额度会读真的。直接双击 `web/index.html`（`file://`）不再能用。想不开 Mac 应用看真数据那一套的界面，可以用 `node tools/fake-hub.mjs 47421`，它是一个假的本机服务（数据是编的），见 [web/README.md](../web/README.md)。

开发时也可以不打包，直接跑：

```bash
cd mac && swift run
```

应用启动后会在本机 `127.0.0.1:47321` 开一个只给本机用的小服务。要换端口，用环境变量 `PIGEON_PORT`。开发时想不碰自己真的数据，再设 `PIGEON_HOME` 指到别的目录。别的环境变量（`PIGEON_SETTINGS_FILE`、`PIGEON_CODEX_BIN`、`PIGEON_WEB_ROOT` 等）列在 [CONTRACT.md 的“环境变量”](CONTRACT.md#环境变量)。

原生刘海面板的代码在 `mac/Notch/`（单独的 Swift 包 `PigeonNotch`），应用经 `mac/Sources/Pigeon/NotchBridge.swift` 把本机服务的数据交给它。

### 测试

```bash
node --test web/test          # 网页的纯逻辑
node --test plugin/tests      # 插件和命令行
cd mac && swift test          # 应用的本机服务
cd mac/Notch && swift test    # 原生刘海面板
node --test tests/e2e         # 真的本机服务加真的命令行加假的 codex，要先 cd mac && swift build
```

规则匹配（`tests/fixtures/dispatch-cases.json`）和查密钥（`tests/fixtures/secrets-cases.json`）各有一份共用用例，几处实现都要跑过。这些测试都不碰真的 Codex 应用，也不替代在真机上试。

### README 的截图

README 和使用说明里的图都在 `docs/images/`，是演示页（上面的 `tools/serve.py`）用示例数据截的，深色界面。简体界面截的叫 `stage.png` 这样，给 `README.en.md` 用的英文界面截的叫 `stage.en.png`。界面改了以后重截：

```bash
python3 tools/serve.py 5189
```

```bash
node tools/shots.mjs http://localhost:5189/
```

```bash
node tools/shots.mjs http://localhost:5189/ docs/images stage,channels,rules,connect,changes,notch-overview,notch-approve,notch-compose --lang=en
```

`tools/shots.mjs` 用无界面的 Microsoft Edge 打开演示页、点几下、存成 PNG（窗口截图缩到 1600 宽），默认写进 `docs/images/`；第三个参数能只截其中几张，比如 `node tools/shots.mjs http://localhost:5189/ docs/images stage,rules`；`--lang=en`（或 `zh-Hant`）让演示页以为系统是这种语言，文件名后面带上语言。`relay` 只用在中文的使用说明里，英文不用截。截出来的图一张三四百 KB，进仓库前压成 256 色（每张一百 KB 以内），要装了 Pillow 的 Python（`pip3 install Pillow`）：

```bash
python3 -c "import sys; from PIL import Image; [Image.open(f).convert('RGB').quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(f, optimize=True) for f in sys.argv[1:]]" docs/images/*.png
```

进仓库前看一眼：演示页的额度读的是本机 magpie，`serve.py` 会把账号邮箱换掉，仍要确认图里没有个人信息；`web/art/local/` 里的 Codex 宠物是 OpenAI 的素材，不能出现在进仓库的图里（这个目录不提交，干净的检出里没有它，演示页会用别的形象）。

## 目录

| 路径 | 内容 |
|---|---|
| `mac/` | Mac 应用：窗口、内置本机服务（`127.0.0.1:47321`）、菜单栏、连接检测、等你处理的一队、把消息交给自带的 `pigeon.mjs` 发出、读 magpie、打包脚本 |
| `mac/Notch/` | 原生刘海面板，单独的 Swift 包 `PigeonNotch`：库、演示程序 `PigeonNotchDemo`、测试 |
| `web/` | 应用窗口里的界面（指挥台、频道、分派规则、接入、设置）：`index.html`、`app.css`、`src/`、`art/`、`test/`；同一套代码在没有应用时进演示模式。说明见 `web/README.md` |
| `plugin/` | Claude Code 插件与统一 CLI / MCP：`hook`、`pigeon-post` 和 `codex-delegation` 两个 skill、命令入口 `pigeon.mjs`、`mcp.mjs`、转发脚本；也会被打进应用 |
| `tools/` | 开发工具：`serve.py`（演示服务）、`fake-hub.mjs`（假的本机服务，开发网页用）、`shots.mjs`（给 README 截图）、`i18n.mjs`（三种语言的词表并排看、加句子、检查）、`crew_svg.py`、`slice_sheet.py`（生成和切分美术图） |
| `tests/` | 跨模块的测试：`fixtures/` 里是几处实现共用的用例（分派规则、查密钥），`e2e/` 是真的本机服务加真的命令行加假的 codex |
| `assets/brand/` | 矢量品牌标志（`pigeon-logo.svg`）、圆角应用图标与 `make-brand.swift` / `make-icon.swift` 生成产物 |
| `assets/manor/` | 洋馆样式的原图（动作表和大厅），切好的在 `web/art/manor/` |
| `docs/GUIDE.md` | 使用说明：每样功能做到哪、命令行、跨电脑设置、限制 |
| `docs/DEVELOPMENT.md` | 这一页 |
| `docs/images/` | README 和使用说明里的截图（`*.en.png` 是英文界面的） |
| `docs/i18n.md` | 多语言：词表在哪、怎么加一句话、术语表 |
| `docs/ROADMAP.md` | 产品定位、P0–P4 阶段路线图与工程验收基准 |
| `docs/DESIGN.md` | 界面方案：页面、层级、样式、刘海交互、接入打算、做到哪了、检查过什么 |
| `docs/CONTRACT.md` | 应用、网页、刘海、插件之间的接口约定 |
| `docs/TODO.md` | 细项待办清单与后续小改进 |
| `README.md`、`README.en.md` | 中文和英文的介绍页 |
| `CHANGELOG.md` | 每个版本改了什么 |
| `LICENSE` | MIT 开源协议 |
