# Pigeon 的网页界面

Mac 的 WKWebView 和 Windows 的 WebView2 都加载这套页面。桌面应用通过本机 HTTP 接口读写数据，通过 SSE（`/events`）接收更新。平台差异见 [Windows 说明](../docs/WINDOWS.md)。

## 预览双指挥协作

在仓库根目录运行 `python3 tools/serve.py 5189`，打开[本机示例](http://127.0.0.1:5189/?workspace=1)。这里的客户端和任务都是模拟的。下面是手动检查步骤。

1. 点 Codex，再点画布空白处。确认两位指挥都连到可接活的对象。在“布局”中切换四个预设与三种线型，确认居左时没有指挥间的外侧线，其余预设只显示一条指挥线。拖动后切换预设再切回来，确认手动位置保留。
2. 拖动右栏左边缘，依次检查完整详情、仅时间线和折叠。双击恢复宽度。
3. 在频道点交回行，检查回信出现在同一行下方。选新对话、模型和思考强度，再通过 `@` 添加另一位接收人。
4. 点击 Pigeon 名称或信鸽。开启减少动态效果时应保持静止。

## 两种模式，一套代码

显式预览参数 `?workspace=1`、`?fresh=1`、`?guide=1` 和离线包直接进入演示模式。其他情况下由 [probeLive()](src/backend/live.js) 请求 `GET /api/lofts`，最多等待 10 秒。

- **应用模式**：读得到（回的是 `{ lofts: [...] }`）。使用服务返回的数据，后端是 `src/backend/live.js`。没有假的菜单栏、刘海和窗口按钮，页面铺满应用的窗口（刘海是原生的，见 `mac/Notch/`）。
- **演示模式**：读不到。示例数据（`src/data/mock.js`），后端是 `src/backend/demo.js`，网页里画一个假的菜单栏和刘海演示交互，侧栏底下写明“演示”。

### 怎么看

演示（在仓库根目录）：

```bash
python3 tools/serve.py 5189      # 打开 http://127.0.0.1:5189
```

`tools/serve.py` 只在本机提供网页和公开素材。演示数据、额度刷新、登录状态及客户端配置都在页面中模拟，不会代读本机 Magpie，不会启动真实任务。

用 `node tools/preview.mjs` 可生成 `.local/workspace-preview/Pigeon预览.html`。双击这个文件即可离线试用双指挥、交接路径、用量和设置。它只内联公开资源，不读取用户头像和本机存储，刷新会复原。源码里的 `web/index.html` 仍需要本机服务。

地址后面加 `?workspace=1&example=export` 可以复现 README 里的 CSV 导出任务，包含两项并行复查、逐层交回和正在执行的回归测试。加 `&lang=en` 切换为英文。

地址后面加 `?workspace=1` 可以预览双指挥。Claude Code 和 Codex 都有派发记录，点 MiniMax 可看单轮回信和工作目录。布局里的行列数和头像大小保存在当前浏览器。频道默认显示时间线，右侧频道列可拖动、收起或用方向键调宽。接入页支持搜索、推荐和模拟确认，演示不会写入客户端配置。

用 `?fresh=1` 看缺少 Node、Claude Code 插件和 Codex 登录的状态。用 `?guide=1` 从 Node 已就绪的状态试走引导。两套演示分别保存浏览器设置。

不开 Mac 应用看应用模式：

```bash
node tools/fake-hub.mjs 47421    # 打开 http://127.0.0.1:47421
```

`tools/fake-hub.mjs` 是一个假的应用服务（不依赖别的包），在内存中模拟部分接口和 SSE，数据是编的（一台远程设备、几种状态的任务、一件带倒计时的待确认任务……）。它还有几个调试地址：`/__fake/fail?path=/api/pause` 让下一次请求回错（看错误提示），`/__fake/magpie?on=0` 让 magpie 回 502，`/__fake/drop` 断开 SSE（看重连），`/__fake/usage?on=0` 让用量回空（看接入页用量的空状态），`/__fake/setup?plugin=none|installed|ok&node=ok|missing|old&codex=ok|login|missing` 改连接检查里各步的状态（`/__fake/setup?fresh=1` 模拟全新安装：三项都没好；点“重新检查”或刷新后看），`/__fake/hook` 推一条 Claude Code 的 hook（插件装好后第一次连上，清单那一步自己变好），`/__fake/ask` 来一件跨设备的事，`/__fake/run` 来一件 pigeon run，`/__fake/state` 看存下的设置和最近一次 `PUT /api/dispatch`。不要用 47321 端口，那是真应用的。

页面用的是 ES 模块，要经 HTTP 打开，双击 `index.html`（file://）打不开。

### 测试

```bash
node --test web/test
```

纯逻辑的测试：三份词表的键和占位一致、代码里写的键都在词表里、选语言（`tests/fixtures/lang-cases.json`）、取词和换语言；接入页用量的占比和数字写法、规则匹配和共用用例（`tests/fixtures/` 里分派、诊断脱敏两份，应用和插件跑同样的）、额度改派、排布、形象动作、额度卡映射、转义；store 里的等你的一队、暂停、重发、派活、换指挥、移除设备；应用模式的适配（接口的数据 → 界面的状态）、规则命中次数、设置的读改写（不认识的字段原样留着）；刘海的外形、两侧、灯效和横条 `perch.bars`（数和规矩跟原生 `mac/Notch` 的测试对得上）。打包进应用时不带 `test/`。

## 文件

| 文件 | 内容 |
|---|---|
| `index.html` | 页面骨架：假的菜单栏和刘海（应用模式下拿掉）、窗口、侧栏。先加载 `art/` 下的三个普通脚本，最后 `<script type="module" src="src/main.js">` |
| `app.css`、`src/*.css` | 基础样式和明暗两套主题。指挥台、任务详情、频道和接入页的专用样式按页拆分 |
| `assets/agent-logos.svg` | 各家 agent 和 magpie 的实际标志，刘海读这一份。取自 [Lobe Icons](https://github.com/lobehub/lobe-icons) 的 `@lobehub/icons-static-svg` 1.107.0（MIT，许可在文件里），Factory Droid 的取自 [ACP 登记处](https://cdn.agentclientprotocol.com/registry/v1/latest/factory-droid.svg)。用 `tools/agent-logos.mjs` 重新生成 |
| `assets/antigravity.png` | 上面那份里的 Antigravity，用浏览器渲染成 96×96，只给刘海用 |
| `src/agent-logos.js` | 同一次生成的网页版本，由 `src/icons.js` 直接内联 |
| `i18n/` | 三种语言的词表：`zh-Hans.json`（源语言）、`zh-Hant.json`、`en.json`。原生（`mac/Notch` 的 `L10n.swift`）也读这三份。怎么加一句话、术语表见 [`docs/i18n.md`](../docs/i18n.md) |
| `src/i18n.js` | 多语言：`t(键, 变量)` 取词（`{名字}` 变量、按 `n` 分单复数、缺词退回简体），`tk` + `lazy` 给加载时就建好的说法表用，`pickLang` 按设置和系统语言挑语言，`fmtTime`、`fmtDay`、`fmtDate`、`fmtNum`、`fmtList` 照当前语言写日期和数字。加载时读好三份词表 |
| `src/main.js` | 启动：看是谁打开的页面、读浏览器里存的外观设置、定界面语言（设置里的 `lang`，跟随系统时应用模式问 `GET /api/lang`，演示看浏览器）、建 store（带对应的后端）、注册各页、挂事件、第一次绘制；切页。换语言时换词表、填 `index.html` 里标了 `data-i18n` 的字、把当前页重新挂一遍、发 `lang` 话题；演示模式下把示例数据里没动过的字也换成新语言的。还挂了 `window.PigeonApp.open(page)`：原生刘海面板的“在窗口里看”调它让页面翻到某一页，`page` 是 `stage`（指挥台）、`tasks`（频道）、`rules`（分派规则）、`devices`（接入）、`settings`（设置页） |
| `src/store.js` | 唯一的状态对象和改它的方法，`on()` 订阅、`set()` 改界面状态。话题列表写在文件开头。只管界面状态，“真的去做”的方法来自后端 |
| `src/backend/demo.js` | 演示后端：在内存里模拟派活、放行、超时、暂停、改名…… 方法马上返回结果 |
| `src/backend/live.js` | 应用后端：经 HTTP 读写、经 SSE 收更新，方法返回 Promise；接口回错就交给页面提示，不假装成功。也管 `PUT /api/dispatch` |
| `src/backend/adapt.js` | 应用接口的数据 → 界面的状态（`mapLive`），消息和 pigeon run 的合并，规则在设置里的样子，规则命中次数。纯函数 |
| [src/backend/settings.js](src/backend/settings.js) | 排队合并更新，先 GET 完整设置，再将差异 PATCH 到 `/api/settings`。对象递归合并，`null` 删除键，数组整体替换 |
| `src/actions.js` | 动作注册表：`register('名字', 处理函数)`，document 上一个委托的 click / dblclick / input / change / keydown 监听按 `data-action` 分发；全局按键用 `onKey` |
| `src/html.js` | `` html`` `` 标签模板：插值默认转义（包括属性），`raw()` 放可信的标记，`bool()` 写 `"true"`/`"false"` |
| `src/dom.js` | `$`、`$$`，`patch()` 局部重画并把焦点还回去，`part()` 换掉一块 `data-part` |
| `src/icons.js` | 线条小图标 `IC`、`svg()`、`icon()`，各家标志 `brand()` |
| `src/data/` | `mock.js` 的 `createMock()` 生成演示数据，`agents-demo.js` 和 `ssh-demo.js` 模拟接入和 SSH 设备 |
| `src/data/magpie.js` | 根据开关读取本机服务代转的 Magpie 状态、模型和额度，反重力由用户打开接入页读一次，也可手动刷新。演示只读样例 |
| `src/core/` | 纯函数，不碰 DOM：`labels.js` 固定说法，`names.js` 查找和起名，`route.js` 分派规则怎么判（含契约里 `suggest` 的样子）和写进提示的原文（没有一条开着、能交出去的规则时原文是空串，应用不往指挥的提示里写；指挥是你自己时没有提示可写），`pages.js` 指挥台一页有哪些节点，`layout.js` 排布和连线形状，`notch.js` 刘海收起时的外形、两侧多宽、灯效怎么亮、横条（`perch.bars`）的规整、排序和颜色（和原生刘海同一套规矩，改一边要改另一边），`quota.js` 额度卡对上 agent，`usage.js` 接入页用量的占比，`time.js` 时间说法，`secrets.js` 用于诊断和预览脱敏，`release-notes.js` 提取更新内容，`setup.js` 连接检查（哪几步必须、哪几步可选、还差几步，打开时先到哪一页） |
| `src/views/` | 各块界面：`stage.js` 指挥台，`faces.js` 头像，`channels.js` 频道、`channel-composer.js` 输入框、`timeline.js` 时间线、`tasks.js` 全部任务、`guide.js` 首次引导、`assistant.js` 配置助手，`route.js` 分派规则，`conn.js` 接入（最上面的连接检查、指挥、每个 agent 的接入方式和设置、设备、添加设备、用量），`hud.js` 网页画的刘海（只在演示模式），`notchparts.js` 刘海收起时那一排的标记（假刘海和设置页的预览共用），`settings.js` 设置页（左边分类：外观、快捷方式、通知、Magpie、数据、关于，右边卡片；外观最上面切“界面”和“刘海”，切到哪记在 `ui.set.cat`、`ui.set.tab`；刘海那一半带预览和“横条”一组；关于里是版本、更新内容、仓库、反馈、许可），`datapanel.js` 设置页“数据”一类的内容（导出 `dataHTML()`、`initData(store)`），`shared.js` 几页共用的动作和倒计时，`nav.js` 侧栏，`tooltip.js`、`toast.js`（含 `after()`）、`rename.js`、`parts.js` |
| `src/skins/` | 指挥台的三种实验样式：`manor.js` 洋馆、`office.js` 办公室、`loft.js` 屋顶，`common.js` 它们共用的。选了才按需加载 |
| `test/` | `node --test` 的测试，`helpers.mjs` 是测试用的状态；`index.js` 只是让 `node --test web/test` 能找到它们 |
| `art/brand.js` | 各家 agent 真实标志的像素版和送信的鸽子：`pigeon(颜色, 样子)` 返回一张自己会动的 SVG |
| `art/loft-art.js` | “屋顶”样式的屋顶和鸽子（上一版界面留下的画法） |
| `art/manor/`、`art/manor.js` | 洋馆样式用的图（Codex 画的，原图在仓库的 `assets/manor/`），和图片缺失时用的像素画 |
| `art/crew/` | DeepSeek 的像素鲸鱼，由 `tools/crew_svg.py` 生成，不要手改；重新生成后把 `src/views/faces.js` 里的 `CREW_V` 加一 |
| `art/clawd-tank/` | Claude Code 的 SVG 动画，取自 clawd-tank（MIT），许可证和改动见目录里的 README；改过后把 `CLAWD_V` 加一 |
| `art/local/` | 不提交（在 .gitignore 里），也不该打包。放 Codex 应用自带的宠物图 `codex-pet.webp`，版权归 OpenAI；没有这个文件时 Codex 退回标志 |
| `assets/` | 图标 |

仓库根目录的 `tools/`：`serve.py`（演示服务）、`fake-hub.mjs`（假的应用服务）、`crew_svg.py`（生成 `web/art/crew/`）、`slice_sheet.py`（需要 Pillow，把 3×3 动作表切成九张：`python3 tools/slice_sheet.py <动作表.png> <输出目录>`）。

## 约定

- **本机 id。** 本机是哪台一律读 `store.state.home`（core 里的函数读 `st.home`），不写死。示例数据里本机叫 `mac`，应用里叫 `local`；`IC.mac`、`os: 'mac'` 是系统图标，跟设备 id 无关。
- **叫法。** 接口里的 `loft`（设备）在界面里叫 `dev`，`deepseek` 叫 `dsh`，只在 `src/backend/adapt.js` 里换（`fromWire`、`toWire`、`keyFromWire`、`keyToWire`）。界面上的字用设备、消息、任务、对话、编号；队列和任务页里的按钮叫“放行”“拦下”（不叫“放飞”）；状态见[消息状态表](../docs/CONTRACT.md#消息的状态)。
- **界面上的字。** 不写死在代码里，一律 `t('键')`（加载时就建好的表用 `tk` + `lazy`），句子里要嵌标记用 `html.js` 的 `fill()`，不要把一句话拆开取词。`index.html` 里的字写 `data-i18n`。用户的内容（对话标题、消息、规则里用户写的字）、写进给模型看的提示的文字不翻。见 [`docs/i18n.md`](../docs/i18n.md)。
- **转义。** 拼页面一律用 `` html`` ``，数据里来的字符串（标题、回信、设备名、用户输入、规则文字）直接插，包括写在 `data-tip`、`value` 这些属性里的，都会转义。图标、嵌套的 `` html`` `` 结果原样放；别的可信标记用 `raw()` 包。不要把数据拼进字符串再交给 `innerHTML`。
- **动作注册。** 能点、能输入的元素写 `data-action="名字"`，参数放在别的 `data-*` 上；处理函数在各页的 `init*()` 里用 `registerAll` 注册，调 store 的方法改数据，不直接改 state。后端的方法可能马上返回、也可能返回 Promise，一律用 `toast.js` 的 `after(结果, 拿到以后做什么)`，失败时它把错误说出来。
- **两种模式。** 只在演示里有的按钮（演示断开、来一件转派、一键接入……）由页面按 `state.mode` 决定画不画；应用模式下没有后端的功能置灰并写一句原因，或者不显示，不假装成功。界面上不写“原型”“示例”。
- **颜色只有一份。** 色值只写在 `app.css` 的变量里，JS 要实色时读 CSS 变量；刘海永远是黑底。
- **局部重画。** 每页分几块（`data-part`），各自订阅关心的话题，只重画受影响的那块。应用推来的新数据整份换过，只发真的变了的话题；正在改名、在本机 Codex 的设置或设置面板里打字时，先不重画，离开输入框再画。

## 应用模式用到的接口

[live.js](src/backend/live.js) 负责应用模式的 HTTP 请求和 SSE 更新。先看 [接口约定](../docs/CONTRACT.md)，按功能查对应实现。

- [设置](../docs/CONTRACT.md#设置)的变更由 `settingsWriter` 合并。页面订阅的事件见[推送给页面](../docs/CONTRACT.md#推送给页面)。
- 新建、续聊和重发消息都用 [POST /api/send](../docs/CONTRACT.md#应用自己派活指挥是你)。`pigeon run` 重发用 `POST /api/runs/<编号>/resend`。频道归类见 [CHANNELS.md](../docs/CHANNELS.md)。

## 存在浏览器里的东西

应用模式把语言存进应用设置的 `language`。演示模式把 `lang` 存进浏览器的对应设置项。

[main.js](src/main.js) 按模式给 `localStorage` 的键加前缀。应用模式用 `pigeon`，普通演示用 `pigeon-demo`。首次安装、引导、双指挥分别用 `pigeon-fresh`、`pigeon-guide`、`pigeon-workspace`。指定示例后用 `pigeon-export` 或 `pigeon-conversation`。

例如 `pigeon-settings` 保存本机外观，`pigeon-open` 保存展开的设备。要重置某套演示，在浏览器中清除对应前缀的键再刷新。离线包使用内存，刷新即复原。
