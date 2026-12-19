# 接口约定

Mac 应用（`mac/`）、前端（`web/`）和插件（`plugin/`）之间只靠下面这几条接口沟通。各自改实现都没关系，只要接口不变。

应用内置一个只监听本机的小 HTTP 服务：`127.0.0.1:47321`。它不是单独的网关进程，随应用启动、随应用退出。

## 静态页面

| 请求 | 说明 |
|---|---|
| `GET /` 和 `GET /<path>` | 返回打包进应用的 `web/` 目录里的文件（打包时去掉 `web/test/`、`web/README.md`、`web/art/local/`）。窗口里的 WKWebView 加载 `http://127.0.0.1:47321/`，浏览器打开同一个地址也能看。 |

## 接收 Claude Code 的 hook

| 请求 | 说明 |
|---|---|
| `POST /ev` | 请求体是 Claude Code hook 通过 stdin 传来的原始 JSON，不做改写。应用收到后立刻回 `204`，再异步广播。 |

hook JSON 里会用到的字段：`hook_event_name`（`PreToolUse` / `PostToolUse` / `SubagentStop` / `UserPromptSubmit` / `Notification` / `Stop`）、`message`、`notification_type`（`permission_prompt` / `idle_prompt` / `elicitation_dialog`）、`session_id`、`cwd`、`tool_name`、`tool_use_id`、`tool_input`、`tool_response`。

## 推送给页面

| 请求 | 说明 |
|---|---|
| `GET /events` | Server-Sent Events。每条消息是一行 `data: <json>`。连上时先推一条 `detect`。 |

消息格式（`hook` 只转网页用得到的 `PigeonNote`、`PigeonRun`；Claude Code 自己的 hook 和 Codex 的 hook 只在应用里用，不经 `/events` 转出去）：

```json
{ "type": "hook",   "ts": 1730000000000, "payload": { ...原始 hook JSON... } }
{ "type": "detect", "ts": 1730000000000, "agents": { ...见下... } }
{ "type": "usage", "usage": { ...见用量统计... } }
{ "type": "settings", "settings": { ...完整设置... } }
{ "type": "lofts", "lofts": { ...和 GET /api/lofts 一样... } }
{ "type": "queue", "items": [ ...等你处理的一队... ] }
```

`lofts` 和 `queue` 两种见后面「等你处理的一队」和「对话：`GET /api/lofts` 现在带状态」。

## 检测 agent 是否在线

| 请求 | 说明 |
|---|---|
| `GET /api/detect` | 立即检测一次，返回 `agents` 对象。 |
| `POST /api/detect` | 同上，并通过 `/events` 广播一条 `detect`。 |

```json
{
  "claude": { "installed": true,  "running": true,  "detail": "收到过 hook" },
  "codex":  { "installed": true,  "running": true,  "detail": "ChatGPT 应用内置 Codex" },
  "cursor": { "installed": true,  "running": false, "detail": "已安装，没打开" },
  "deepseek":    { "installed": true, "running": false, "detail": "已安装，没打开" },
  "antigravity": { "installed": true, "running": true,  "detail": "Antigravity 正在运行" }
}
```

检测规则：

- **codex**：`installed` = PATH 里有 `codex`，或 `/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework` 存在，或 `/Applications/Codex.app` 存在；`running` = bundle id 为 `com.openai.codex` 的应用在运行（本机的 ChatGPT.app 就是这个 id），或有 `codex` CLI 进程在跑。
- **cursor**：`installed` = `/Applications/Cursor.app` 存在或 PATH 里有 `cursor`；`running` = 有 bundle id `com.todesktop.230313mzl4w4u92` 的应用在运行（用 `NSWorkspace.runningApplications`）。
- **claude**：`installed` = PATH 里有 `claude`，或 `/Applications/Claude.app` 存在；`running` = 最近 10 分钟内收到过 hook，或 bundle id 为 `com.anthropic.claudefordesktop` 的应用在运行。
- **deepseek**：`installed` = `/Applications/DeepSeek Harness.app` 存在；`running` = bundle id `com.deepseek.dsh` 的应用在运行。
- **antigravity**：`installed` = `/Applications/Antigravity.app` 存在；`running` = bundle id `com.google.antigravity` 的应用在运行。给它派活要它开着。
- `detail` 是给人看的一句中文。

## 页面没有应用时

网页启动时读一次 `GET /api/lofts` 来判断是谁在服务它：

- 读得到，并且回的是 `{ "lofts": [...] }`：当作应用在服务，用真数据（应用模式），经 HTTP 读写、经 `/events` 收更新。
- 读不到（页面是 `python3 tools/serve.py` 或别的静态服务放出来的，`/api/*` 回 404），或回的不是这个形状：进入演示模式，用示例数据，页面里画一个假的菜单栏和刘海，侧栏底下标"演示"。演示模式不报错，也不往任何服务写东西。

源码 `web/index.html` 使用 ES 模块，需要 HTTP 服务。另有 `node tools/preview.mjs` 生成的独立离线演示，可直接从本地文件打开。

## 设置

设置由应用保存在 `~/Library/Application Support/Pigeon/settings.json`。插件里的包装层和页面都通过接口读写；应用没开时，包装层直接读这个文件，读不到就用内置默认值。

| 请求 | 说明 |
|---|---|
| `GET /api/settings` | 返回完整设置。文件不存在时返回 `{}`（默认值由读取方补齐）。 |
| `PUT /api/settings` | 请求体是完整设置 JSON 对象，原样保存（写临时文件再改名），回 `200` 和保存后的内容，并通过 `/events` 广播 `{"type":"settings","settings":{...}}`。非对象回 `400`。 |
| `PATCH /api/settings` | 请求体只写要改的那几处：对象逐层合并，值为 `null` 是删掉这一项，数组整个换。读、合并、写都在应用里一次做完，所以页面、菜单栏、刘海、命令行同时改不会互相盖掉。回 `200` 和保存后的完整设置，照样广播 `settings`。页面存设置都用它；`PUT` 留给要整个换掉的场合。非对象回 `400`。 |
| `GET /api/codex/models` | 读 `~/.codex/models_cache.json`，返回 `[{"slug","name","efforts":[...]}]`；读不到返回 `[]`。 |

设置结构（`notify` 是系统通知，由应用读取；`codex` 给包装层用，以后加其他 agent；`post`、`perch` 和 `scene.theme` 是 Pigeon 新增的，见"设置新增的字段"；`scene` 是旧界面的，现在不用，见"场景设置（旧界面）"）：

```json
{
  "version": 1,
  "language": "system",
  "notify": { "done": true, "failed": true, "waiting": true, "turnEnd": true, "turnMinSec": 60, "noteHome": true, "noteLost": true },
  "scene": {
    "theme": "loft",
    "seats": 3,
    "showSubLabels": true,
    "hoverCards": true,
    "layout": { "main": "claude", "seats": ["codex", "cursor", "deepseek"] }
  },
  "codex": {
    "preferForImages": true,
    "imageMode": "builtin",
    "imageModel": "gpt-image-2",
    "imageQuality": "medium",
    "imageAspect": "square",
    "imageTransparent": false,
    "imageDir": ".local/generated",
    "imageCopy": true,
    "sessionMode": "keep",
    "routeAll": true,
    "openWhen": "end",
    "model": "",
    "effort": "",
    "sandbox": "auto",
    "timeoutMin": 0,
    "maxConcurrent": 2,
    "summaryChars": 300
  },
  "post": { "relayThread": "", "maxHops": 10, "waitTimeoutMin": 10, "confirmRemote": true },
  "storage": { "dataDir": "", "keepDays": 7, "tmpDir": "" },
  "outputs": { "keepDays": 30, "keepRaw": false },
  "perch": { "enabled": true }
}
```

`storage`：数据与临时文件位置、保留天数。

- `storage.dataDir`：数据目录路径（支持 `~` 展开；留空用默认目录）。默认目录是 `~/.config/pigeon`，设了 `XDG_CONFIG_HOME`（绝对路径）时是 `$XDG_CONFIG_HOME/pigeon`；0.5.x 及以前是 `~/.pigeon`，升级后第一次运行自动迁过去（见「默认目录和自动迁移」）。优先级：`PIGEON_HOME` 环境变量 > `storage.dataDir` > 默认目录。入口脚本（`pigeon-mcp`、`codex-hook.sh`）、DSH 的补丁文件（`dsh-mcp.patch.yml`）和全局搬家标记（`.pigeon-moving.json`）固定留在默认目录（下面叫“入口目录”；设了 `PIGEON_HOME` 时是它），不随数据目录搬走。
  - **路径校验（Node 与 Swift 共用 `tests/fixtures/storage-path-cases.json`）**：只接受空串、绝对路径或 `~/` 开头（首尾空白裁剪与 Node `String.prototype.trim()` 完全一致：去 `U+FEFF`、不去 `U+0085`）；对字面路径和已存在前缀的真实路径（跟随符号链接）用同一套规则判两次。拒绝相对路径、`~user/`、`/`、系统顶层目录、`HOME` 及常用顶层文件夹本身（含 `~/Library`）、`~/.codex`、`~/.claude`、`~/.cursor`、`~/.gemini`、`~/Library/Application Support/Pigeon` 及其下任意路径，以及 `/Volumes/<盘名>` 盘根本身（其下子目录允许）。目录存在但不可读/无权限时统一返回 `code: "io"`。
  - **目录标记（`.pigeon-data`）**：Pigeon 在自己的数据目录（含默认目录）里写 `.pigeon-data`。已有且非空的目录只凭 `.pigeon-data` 接受（默认目录（现在的 `~/.config/pigeon`，或者还没迁走的旧 `~/.pigeon`）凭 `journal.json` 或 `dispatch.json` 认一次并自动补上标记；不再凭 `runs`/`models`/`tmp` 这类常见子目录名认）。目录里只剩 `.pigeon-moved` 与 Pigeon 自己的锁/临时文件时按空目录放行（可搬回以前用过的目录）；目标明确写默认目录且里面只有入口脚本（`pigeon-mcp`、`codex-hook.sh`、`dsh-mcp.patch.yml`）及全局搬家标记时同样放行；迁走以后只剩转发脚本的旧 `~/.pigeon` 不再是默认目录，不能当数据目录。自定义目录下，过期清理（`pruneArtifacts`）与重置动手前都会检查 `.pigeon-data`，缺少标记则什么都不删并报告。
  - **跳转标记（`.pigeon-moved`）与改回默认目录**：设置（`storage.dataDir`，空串表示默认目录）明确指向哪个目录就用哪个目录，不被该目录里的旧 `.pigeon-moved` 带走；`.pigeon-moved` 只用于搬家期间拿着旧路径的并发进程。`pigeon data use-default`、`POST /api/storage/reset-dir` 以及经设置接口把 `storage.dataDir` 改回空串或新路径时，会顺手清掉目标目录（或默认目录）里的 `.pigeon-moved`。
  - **外接盘未挂载**：`storage.dataDir` 落在 `/Volumes/<盘名>/…` 且该盘未挂载时，绝不在 `/Volumes` 下新建假目录，也不悄悄退回默认目录。命令行直接报清盘名、提示接上再试或运行 `pigeon data use-default` 改回默认目录；网页“会在哪留下文件”一节显示同样提示及“改回默认目录”按钮（只改设置不搬数据，原数据仍留在原盘）。
  - **一步换目录并搬数据**：由 `POST /api/storage/move` 或 `pigeon data move --to <目录>` / `--default` 发起（不再接受 `--from`，来源固定为当前数据目录）。搬之前写全局标记 `<入口目录>/.pigeon-moving.json`（含进程号、UTC 进程启动时间 `pidStartAt`、POSIX `gethostname` 主机名、令牌、阶段与进度），并写一次性计划与追加日志 `<入口目录>/.pigeon-moving-<token>.log`（O(N) 追加写入，避免平方级重写），同时锁住源目录的 `journal.json`、`lofts.json`、`running`；有在路上的任务则拒绝。搬清单内的全部 Pigeon 数据及 `journal.json.bad-*`、`lofts.json.bad-*`（搬运途中单个源文件若恰好 `ENOENT` 不再存在则跳过该文件，不整次回滚）。搬家进程在进入 `saving_settings` 前和提交（`committed`）前都会核对标记仍在且令牌仍属于自己，否则立即停止并按失败如实报告，绝不报成功。搬运期间 Node 与 Swift 写入方、`pruneArtifacts`、`liveRuns`、`releaseSlot`、`Ledger.tracked`（先确认台账可写再改别人配置）以及清理重置（`pigeon data --reset` / `POST /api/data/reset`）均先看全局搬家标记（等待或拒绝；`mcp.mjs` 握手记录 `recordSeen` 遇搬家直接跳过不阻塞）。请求只要带了 `X-Pigeon-Move-Token` 头，就必须存在活标记、令牌相同且阶段为 `saving_settings`，否则一律回 `409`（挡住超时回滚后迟到的 PATCH）。若提交设置的 `PATCH /api/settings` 超时未收到明确结果，先切离 `saving_settings` 再重读设置：已写入则向前提交，未写入则回滚；回滚有任何一项未成功时，保留标记（写 `stopped: true`）与日志交由恢复逻辑接管并继续拦截后续写入。全部搬完才改设置，并在旧目录留 `.pigeon-moved` 跳转标记、顺手清理旧目录 `running/` 里已死进程的残留槽位；等锁进程拿到锁后重新核对数据目录或看到 `.pigeon-moved` 就放掉旧锁切去新目录重写，长驻 `mcp.mjs` 也会自动改盯新目录的 `dispatch.json`。网页轮询 `GET /api/storage/move` 若因应用重启拿不到 `result`，会重读 `/api/storage` 按实际目录状态判断成败。
  - **崩溃自动恢复、存活判定与放弃出路**：Node 与 Swift 均用 POSIX `gethostname` 且不分大小写比主机名；同机存活判定遵循“拿不准按活处理、绝不误恢复”——`pid <= 1` 与 `ESRCH` 判死，`EPERM`（如沙箱拒绝发信号）按进程存在处理，再靠 `startedAt` 早于本次开机时间和 `pidStartAt` 与实际进程启动时间（Node 侧 `TZ=UTC` 跑 `ps -o lstart=` 按 UTC 解析，不受时区变更影响）的比对排除 PID 复用。命令启动时只试一次恢复锁（拿不到立即跳过，不卡住 `pigeon help` 等命令），等待留给真正写数据目录的路径；删标记前核对 `token`。恢复前确认新旧目录可达：若未提交且新目录不存在但所在卷已挂载，直接清标记照旧目录继续；若处于 `moving`/`saving_settings`/`verifying_settings`/`rolling_back` 阶段却读不到完整计划（日志缺失或计划行损坏），不猜 0 个文件，照搬家清单扫描新目录把“目标在、源不在”的项搬回，遇到扫描失败或同名冲突无法判断则保留标记报错。恢复失败时，`data storage --json` 与 `GET /api/storage` 暴露 `interruptedMove`（含 `from`/`to`/`reason`），报错文案明确区分“正在搬”和“上次中断恢复失败”，`pigeon data use-default` 亦拒绝并指向 `pigeon data move --abandon`。用户可运行 `pigeon data move --abandon`（或网页点击“放弃”）在搬家进程已死时显式放弃：仅删标记与日志，不删任何数据文件，并列出新旧目录里当前各自的文件；也可在网页点“再试一次”（`POST /api/storage/recover`）。应用后台恢复失败后退避 30→60 秒再试，且 `ensureDataDir` / `PUT /api/dispatch` 明确报告恢复失败而非一直提示“正在自动恢复”。
- `storage.keepDays`：任务记录（`journal.json`）、发出的正文（`bodies/`）、回信（`answers/`）、过程（`trails/`）与 Codex 派活日志（`runs/`）的保留天数，默认 `7`（范围 `1`–`365`）。
- `storage.tmpDir`：临时文件目录（支持 `~` 展开；留空默认 `<dataDir>/tmp`），目前用于保存 Mac 应用打开 `agy` 终端对话时的 `agy-resume.command` 脚本。

相关接口：

| 请求 | 说明 |
|---|---|
| `GET /api/storage` | 返回当前生效的数据目录、临时目录、保留天数、`PIGEON_HOME` 是否覆盖、外接盘是否未挂载（`volumeUnmounted`/`volume`/`unavailableError`）、正在进行的搬家进度（`moving`）、上次被打断且尚未恢复的状态（`interruptedMove`，含 `from`/`to`/`reason`），以及各类文件的路径、大小与保留周期（与 `pigeon data storage --json` 同源）。还有 `defaultDataDir` / `defaultDataDirDisplay`（默认目录）、`entryDir` / `entryDirDisplay`（入口目录）、`dshPatch`（DSH 补丁文件的位置），以及和旧默认目录有关的三样（没有就不带）：`legacyPending`（`{ dir, display, targetDir, targetDisplay }`：还在用 `~/.pigeon`，没迁成）、`legacyDirRemaining`（多一个 `items`：新目录已经在用，旧目录里还有没迁走的数据或真的入口脚本）、`legacyPathRefs`（`[{ kind, agent, place, label, file, command }]`：别的应用的配置里还指着旧目录入口脚本的几项）。 |
| `POST /api/storage/move` | 请求体 `{"to":"…"}`（空串表示搬回默认目录；带 `from` 回 `400`）。在后台启动 `pigeon data move`（不受 60 秒命令超时限制），立即返回 `202 {"ok":true,"running":true,"jobId":"…"}`；已有搬家进行中回 `409`。 |
| `GET /api/storage/move` | 轮询搬家进度与结果：进行中返回 `{"ok":true,"running":true,"phase":"…","done":…,"total":…}`；完成后返回 `{"ok":true,"running":false,"status":…,"result":{…}}`（`result` 原样包含 `moved` 或失败时的 `inNewDir`/`inOldDir`/`rollbackErrors`）。 |
| `POST /api/storage/reset-dir` | 只将设置里的 `storage.dataDir` 改回空串（默认目录），不搬运文件（与 `pigeon data use-default --json` 同源）。搬家进行中或存在未恢复中断标记时回 `409`。 |
| `POST /api/storage/recover` | 手动重试恢复上次中断的数据目录搬家（立即尝试，不受 30–60 秒退避限制），返回 `{"ok":true,"recovered":true|false,"storage":{…},"error"?:…}`。 |
| `POST /api/storage/abandon` | 放弃上次中断且未恢复的数据目录搬家（与 `pigeon data move --abandon --json` 同源，仅在搬家进程已死时可用）；只清标记与日志、不删任何数据文件，返回 `inOldDir`/`inNewDir` 等详情。 |

`language`：界面语言。`"system"` 跟随系统（默认，没写或写了不认识的值也当它），或者 `"zh-Hans"`、`"zh-Hant"`、`"en"`。网页、原生的刘海面板、菜单栏、应用菜单、通知、提示框、命令行 `pigeon` 给人看的输出都跟着它（见 [i18n.md](i18n.md)）。跟随系统时按系统的语言列表找第一个认得的（`zh-Hant` / `zh-TW` / `zh-HK` / `zh-MO` 是繁体，别的 `zh` 是简体，`en` 开头是英文），一个都不认得用英文；三处实现跑同一份用例 `tests/fixtures/lang-cases.json`。网页设置页改它用 `PATCH /api/settings`，应用收到后马上换。

`codex.imageDir`、`codex.imageCopy`、`outputs`：生图的产出放哪、留多久，见「派活产出」。

`codex.timeoutMin`：`pigeon run` 的超时（分钟）。0 或没写时按任务类型：写代码（`code`）、审查（`review`）30 分钟，生图（`image`）和其他（`general`）10 分钟（`plugin/scripts/lib/common.mjs` 的 `TIMEOUT_BY_KIND`）；写了正数就所有类型都用它。0.5.0 之前默认是所有类型 10 分钟，存过自定义值的照旧。

## Pigeon 配置助手（0.9.1 测试）

`GET /api/magpie/models` 在模型数组之外返回 `localPort`，取实际连接的本机端口，忽略上游同名字段。配置片段固定使用回环地址，模型必须来自当前列表；关闭集成、端口非法或模型消失时不可复制。该片段只用于独立的 Grok CLI 配置，不参与本机 ACP 接活。

常驻频道的内部标识为 `assistant:pigeon`，不接受外部收件，不把助手问答写入任务列表。默认按本机状态显示操作。两个专用接口都只接受同源 JSON POST，限制字段和请求大小。助手不提供任意命令、路径或配置补丁入口。

- `/api/assistant/images` 接受 `{ "action": "preview" }`，返回 `operation`、`keywords` 和基于变更前后设置的 `token`。确认时发送 `action`（`add` 或 `remove`）和该 `token`。设置发生变化时返回 409，必须重新预览。只在末尾追加本机 Claude 插件指挥交给本机 Codex 的 `pigeon-image` 规则，或移除完整匹配的原规则。其他规则优先，用户编辑过的规则不会被移除。
- `/api/assistant/advice` 需开启 `advisor.enabled`。只收单条 `message`、`agent`、`lang`、受限的 `facts` 以及 MiniMax 的可选 `model`。检查接收能力、登录与暂停状态，拒绝疑似凭据。并发只允许一次请求。结果中的 `text` 一律作为纯文本，`intent` 只用于选择本机已有面板。模型输出不能确认或执行动作。
- 预览接入复用 `/api/agents/plan`。页面将返回的 `preview` 随 `/api/agents/add` 提交，配置文件或登记状态变化时放弃写入。独立选项 `grok-acp` 属于 `cursor`，不写 MCP 配置，保存为 `added.places` 的 `acp` 和 `added.acpProvider` 的 `grok-build`。
- 发送或重发遇到网络中断、HTTP 408、5xx、明确的 `uncertain` 或缺少有效回执时，前端保留未确认状态。频道按收件人区分，任务卡按原任务号区分。核对按钮只解锁重发，不主动补单。这一保护仅对当前窗口有效，不能代替服务端幂等。

## 包装层上报的 Codex 事件（`pigeon run`）

包装层（`pigeon run`）把 Codex 的执行过程也发到 `POST /ev`，`hook_event_name` 固定为 `PigeonRun`。任务 id 前缀是 `pg-`：

```json
{ "hook_event_name": "PigeonRun", "phase": "start",    "task_id": "pg-…", "title": "…", "kind": "image", "prompt": "…", "cwd": "…", "model": "gpt-6.1-sol", "retry_of": "pg-…" }
{ "hook_event_name": "PigeonRun", "phase": "thread",   "task_id": "pg-…", "thread_id": "…" }
{ "hook_event_name": "PigeonRun", "phase": "activity", "task_id": "pg-…", "activity": "run", "detail": "npm test" }
{ "hook_event_name": "PigeonRun", "phase": "end",      "task_id": "pg-…", "status": "done", "summary": "…", "files": ["…"], "outputs": ["…"], "copied": ["…"], "raw": [], "out_dir": "…", "thread_id": "…", "usage": {…}, "last_steps": [{ "k": "cmd", "text": "npm test" }] }
{ "hook_event_name": "PigeonRun", "phase": "files",    "task_id": "pg-…", "files": ["…"], "outputs": ["…"], "copied": ["…"], "raw": [], "out_dir": "…" }
```

`end` 和 `files` 里的产出字段见「派活产出」。`files` 是跑完以后又复制到项目（`pigeon outputs copy`）时补报的，只换产出，不改状态；页面没见过这件活时不凭空建一件。

`end` 的 `status` 取三个值：`done` 做完了、`failed` 出错或超时、`stopped` 被停下了（`pigeon stop`、应用里点“停止”、派活的命令自己收到 SIGTERM / SIGINT / SIGHUP，或者派活的命令被强行杀掉后由收尸那一步停掉）。`stopped` 不是失败，界面上叫“已停止”，不发失败的通知。`retry_of` 只在重发出来的那件（`pigeon resend`）上有，值是原来的编号。

`last_steps` 是最后几步（最多 5 条，旧的在前）：`{ "k": "cmd", "text": "<命令>" }` 跑了什么命令，`{ "k": "edit", "text": "a.js, b.js" }` 改了哪些文件（相对 `cwd`，多于 4 个写成 `+N`）。超时、停下时 `summary` 写成“超时（N 分钟）：最后在做 跑 … → 改了 …；它最后说：…”、“已停止（做了 …）：最后在做 …”，不再只有一句“N 分钟内没完成”。

### 管住派出去的活：进程组、停下、重发

- `pigeon run` 起的 Codex、看护进程起的 `codex exec`（本机新开对话、接着 run 开的对话说）、`dsh`、`agy` 都用 `detached` 起，各自成一个进程组（组号就是这个子进程的 pid）。停的时候整组一起停（先 SIGTERM，几秒后还在就 SIGKILL），它们起的孙进程（`vite` 这类占端口的）也不留；它们自己正常退出后也把组里剩下的收掉。
- run 的组号记在 meta 的 `pgid`，派活命令自己的 pid 记在 `pid`；消息的记在任务记录 `track.pgid`（看护进程的 pid 照旧是 `track.watcher`）。
- `pigeon run` 和看护进程收到 SIGTERM / SIGINT / SIGHUP 时：停掉自己起的进程组，记成已停止（run 的 meta `status: "stopped"`，消息 `state: "stopped"`），放掉并发位（`running/` 里的占位），上报；这时 `pigeon run` 的退出码是 5（还在排队就被停下的也是 5，没有派出去）。派活进程被强制结束后，`liveRuns` 和 `pigeon _reap` 只清理本机的残留占位。新记录通过 `host` 区分主机，旧记录缺少该字段时沿用本机判断。清理子进程组前检查启动时间，无法确认归属就不发信号。
- 发信号之前先核对：发件命令、看护进程、run 的 pid 必须还活着，而且命令行是 `pigeon.mjs`（pid 可能被别的进程复用了）。
- 派活原文：`pigeon run` 的任务说明和参数存成 `runs/<编号>.order.json`，`pigeon send` / `pigeon new` 的正文和参数存成 `bodies/<编号>.order.json`（自动打码或选择打码放行时保留打码后的版本）。只有自己能读（`0600`），跟着各自目录按 `storage.keepDays` 清。内容 `{ v: 1, id, at, cmd: "run" | "send" | "new", text, args: {…} }`，`args` 是重发时要带上的参数（send 的 `to` 是解析好的 `对话 id@设备`）。`pigeon resend` 和应用里的“重发”都从这里读，不管活是应用、命令行还是别的 agent 派的，应用重启以后也能重发。

命令行：

| 命令 | 说明 |
|---|---|
| `pigeon stop <编号> [--json]` | 停下还没结束的活。`pg-…` 是 run：先给那件 `pigeon run` 发 SIGTERM 让它自己收拾，10 秒内没收拾完（或它已经不在了）就按 `pgid` 自己停、自己记、放掉它的占位、补报 `end`。`b-…` 是消息：先记成 `stopped`（`error` 里写撤没撤回），再停发件命令（还在等你确认、还没交出去的）、看护进程和 `track.pgid`。`--json` 回 `{ ok: true, id, status, summary }`（run）或 `{ ok: true, id, state: "stopped", outcome, detail, killed }`（消息）；失败 `{ ok: false, code, error }`，`code` 是 `not_found`、`ended`（已经结束了）、`elsewhere`（别的电脑上发的）。退出码：停下了 0，没停（没有、已结束）1，用法不对 64 |
| `pigeon resend <编号> [--json] [--background]` | 照存下的派活原文再派一次，新的一件带 `retry_of`（run 的在 meta 和 `start` 事件里，消息的在任务记录里）。消息照常走放行、暂停这些规矩，输出和 `send` / `new` 一样；run 默认在前台跑，输出和 `pigeon run` 一样；`--background` 在后台起一件 `pigeon run`，马上回 `{ ok: true, id: "<新编号>", retry_of, state: "running" }`（应用用）。没有原文回 `{ ok: false, code: "no_order", error }`，退出码 1。被拦下、没人理、没回音的活仍然不自动重发：用户点“重发”或明确要求时才用 |
| `pigeon run … --task-id <编号> --brief-order <编号> --retry-of <编号>` | 只给 `pigeon resend --background` 用：先定好新编号、原文从派活原文里读（不出现在命令行上）、记下重发自哪件 |

消息停下时的 `outcome`（`detail` 是给人看的那句话）：

| `outcome` | 情况 |
|---|---|
| `withdrawn` | 还没交出去（等你确认、暂停排着、还没排上），撤下了，对方收不到 |
| `killed` | Pigeon 自己起的进程（本机新开对话、接着 run 的对话说、DSH、agy 命令行、MiniMax CLI、ACP），整组停了，做了一半的改动留在原处 |
| `queued_codex` | 已经排进本机 Codex 的队列：Pigeon 撤不回（`codex` 命令没有撤销排队的办法），说清楚去 Codex 里删掉排队的消息或点停止；Pigeon 不再跟进 |
| `relay` | 已经经中继站转给别的电脑：撤不回，去那台的 Codex 里停 |
| `agy_app` | 已经交给 Antigravity 应用：撤不回，去 Antigravity 里停 |

## 派活产出

`pigeon run --kind image` 生的图不让 Codex 自己往项目里写：Pigeon 给每件活开一个收件箱，Codex 只把成品放进去；跑完由 Pigeon 复制到项目、按设置在 Pigeon 里留一份，界面上直接看得到。

设置（`PATCH /api/settings` 改，网页在接入页 Codex 卡片的“设置”里的“生图”一块，和“会在哪留下文件”一节的“存哪、留多久”）：

| 键 | 默认 | 说明 |
|---|---|---|
| `codex.imageDir` | `.local/generated` | 相对项目根。复制到项目时放这里，重名时加 `-2`、`-3`。目标在 `<项目>/.local/` 下、且 `.local` 是 Pigeon 新建的，往里放一个内容为 `*` 的 `.gitignore` |
| `codex.imageCopy` | `true` | 跑完把成品复制到项目的 `imageDir`。关掉就只留在 Pigeon 里，要用时在任务卡片上点“复制到项目” |
| `outputs.keepDays` | `30` | Pigeon 自己留的那份保留几天；`0` 不留（复制到项目后就删收件箱），`-1` 永久。`imageCopy` 是 `false` 时 `0` 当 `30`（不然图就没了），网页上也不让这样选 |
| `outputs.keepRaw` | `false` | Codex 缓存里的原图草稿（`~/.codex/generated_images/<会话>/`）也留一份，放在收件箱的 `raw/` |

目录：收件箱 `<数据目录>/outputs/<任务编号>/`，原图草稿 `<数据目录>/outputs/<任务编号>/raw/`，项目里的副本 `<cwd>/<imageDir>/`。换数据目录时 `outputs/` 跟着搬（在搬家清单里），设置 → 数据 → 清理时算 Pigeon 自己的数据。

run 的结果字段（`<任务编号>.meta.json`、`PigeonRun` 的 `end` 和 `files` 事件、`pigeon run --json` 的输出都带；没有的旧记录按空的算）：

| 字段 | 说明 |
|---|---|
| `files` | 给人用的那份：复制到项目了就是项目里的副本，没复制就是收件箱里的。保持原有含义，旧界面照样能用 |
| `outputs` | 收件箱里的成品绝对路径（不留时为空数组） |
| `copied` | 复制进项目的绝对路径（没复制为空数组） |
| `raw` | 留下的原图草稿绝对路径（没留为空数组） |
| `out_dir` | 收件箱目录 |

命令行（插件）：`pigeon outputs copy <任务编号> [--json]` 把收件箱里的成品复制到项目（规则同上），更新 meta 的 `copied` 和 `files`，并补报一条 `PigeonRun` 的 `files` 事件；`--json` 输出 `{ ok, copied: [...], files: [...] }`，失败 `{ ok: false, error }`。`pigeon outputs [list] [--json]` 列出 Pigeon 留着的产出。

应用接口（任务编号要是 `pg-` 加 6–24 位小写字母数字，不对回 `400`；runs 目录里没有这件的 meta 回 `404`）：

| 请求 | 说明 |
|---|---|
| `GET /api/runs/<任务编号>/full` | 读 runs 目录里的 meta、`.brief.md`、`.last.md`，回 `{ ok, id, title, kind, status, cwd, thread, brief, answer, summary, files, outputs, copied, raw }`。`brief` 是完整的任务说明，`answer` 是 Codex 的完整回复（各最多读 2 MB，没有就是空串）。频道和任务详情里“读全文”对 `pg-` 开头的编号走这里 |
| `GET /api/runs/<任务编号>/file?p=<绝对路径>` | 只有这个路径一字不差地出现在这件 meta 的 `files` / `outputs` / `copied` / `raw` 里、而且是普通文件（不跟符号链接，最大 64 MB）时才回文件内容，否则 `404`。按扩展名给类型：图片照常，`txt`/`md`/`csv`/`log` 纯文本、`json` JSON，别的（含 `html`、`js`）一律 `application/octet-stream`；都带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff` 和带 `sandbox` 的 `Content-Security-Policy`。缩略图和大图用它 |
| `POST /api/runs/<任务编号>/reveal` | 请求体 `{ "path": "<绝对路径>" }`。同样只认 meta 里列着的路径（外加收件箱目录 `out_dir`），文件不在了也是 `404`；在访达里选中它（`open -R`），回 `{ ok: true }` 或 `{ ok: false, error }` |
| `POST /api/runs/<任务编号>/copy` | 跑 `pigeon outputs copy <编号> --json`（和 `GET /api/notes/<编号>` 一样找 node 和脚本目录，最多等 60 秒），原样回它最后一行 JSON：退出码 0 回 `200`，用法错误 `400`，别的失败 `409` |
| `POST /api/runs/<任务编号>/stop` | 跑 `pigeon stop <编号> --json`（最多等 30 秒），原样回它最后一行 JSON：停下了 `200`，已经结束了 `409`，没有这件 `404` |
| `POST /api/runs/<任务编号>/resend` | 没有派活原文回 `400`；有就跑 `pigeon resend <编号> --background --json`，原样回 `{ ok, id: "<新编号>", retry_of, state: "running" }`。活在后台照常做、照常上报 |

方法不对回 `405`；`/api/runs/<编号>/` 后面不是这六个的回 `404`。

`GET /api/runs` 回 `{ runs: [...] }`（runs 目录里的 meta，最新的在前，最多 100 件）。记着“在跑”却已经没人占位的（派活命令被强行停掉、来不及收拾）改成 `status: "stopped"`、`summary` 说派活的命令中途被停掉了，写回本机 meta。读取历史不向进程发信号，子进程可能仍在运行。异机记录和占位保持不变。留着派活原文的多一个 `retryable: true`。

存储（`GET /api/storage` 的 `items`）：多一项 `{ id: "outputs", path: "<数据目录>/outputs", keep: "days", keepDays: <outputs.keepDays> }`；原来的 `images` 只统计各件 meta 里 `copied` 的路径（没有 `copied` 字段的旧记录仍按 `files` 算）。

## Codex 自己的 hook

Codex 原生 hook 也通过 `POST /ev` 和 SSE `hook` 发送，`payload.source` 固定为 `"codex"`。字段包括 `hook_event_name`（`SessionStart` / `UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `PermissionRequest` / `Stop` / `SubagentStart` / `SubagentStop`）、`session_id`、`turn_id`、`cwd`、`model`、`tool_name`、`tool_input`、`tool_response`、`prompt`、`last_assistant_message`、`pigeon_task_id`。最后一个字段仅包装层派活时有值，否则为空串。

新界面里，这些事件由页面和应用按下面的规则处理（旧前端 `web/js/store.js` 里按任务展示这些事件的那套逻辑已经删除，不再是约定）：

- 页面（`web/src/backend/adapt.js` 的 `mergeRun`）：把 `PigeonRun` 的 `start`、`thread`、`activity`、`end`（和后补的 `files`）合并成一件"交给 Codex 的活"，和 `PigeonNote` 的消息一起放进任务列表。
- 应用（`mac/Sources/Pigeon/Sessions.swift`）：按 `payload.source` 区分 Codex 和 Claude Code 的 hook，算出每个对话的 `state`、`activity`（见「对话的状态和在做什么」）；`PermissionRequest` 让对话变成 `wait`、`activity` 是 `waiting`。
- `pigeon_task_id` 仅在 `pigeon run` 派活时有值，用来把 Codex 的事件对上那件活。

## Codex hook 开关

| 请求 | 说明 |
|---|---|
| `GET /api/codex/hooks` | 返回 `{installed, working, detail}`。`installed` 表示已安装（`~/.codex/hooks.json` 里有指向入口目录里 `codex-hook.sh` 的 hook；迁移前指着 `~/.pigeon/codex-hook.sh` 的也算），`working` 表示已收到事件，`detail` 是给人看的中文状态。 |
| `POST /api/codex/hooks` | 请求体 `{"enable":true}` 或 `{"enable":false}`，立刻安装或停用，返回更新后的同结构状态。会修改本机 Codex 配置。 |

设置面板每次打开都 GET 状态，开关反映 `installed`，显示 `detail`。切换立即 POST，失败回拨并显示错误；不进入 `settings.json`，也不等“保存”。

## 场景设置（旧界面）

`scene` 与 `codex`、`notify` 平级，是旧界面（像素鸽舍、像素工作室）用的设置：`theme`、`seats`、`showSubLabels`、`hoverCards`、`layout`。新界面不读、不写这些字段，应用和插件也不用。它们仍然可能出现在用户的设置文件里，所以保存设置时要原样保留（新界面的设置面板就是先 GET 完整设置、只改自己关心的字段、再 PUT 回去，不认识的字段原样留着）。新界面的外观设置（明暗、配色、场景、连线、实验样式）只存在浏览器里，不进设置文件，见「第一版重构补充的接口」。

旧界面在页面里暴露过的 `M.settings`、`M.Usage` 这些脚本接口，随旧前端（`web/js/`）一起删除了，不再是约定。

## 用量统计

| 请求 | 说明 |
|---|---|
| `GET /api/usage` | 返回今天和近 7 天的用量摘要；更新通过 SSE `{"type":"usage","usage":{…}}` 推送。 |

```json
{
  "day": "2026-10-24",
  "agents": {
    "claude": {
      "model": "claude-opus-5-5",
      "today": { "input": 228, "output": 100286, "cacheRead": 28879364, "cacheWrite": 548907, "messages": 112 },
      "week": { "input": 680, "output": 380856, "cacheRead": 97425216, "cacheWrite": 1549481, "messages": 336 }
    },
    "codex": {
      "model": "gpt-6.1-sol",
      "today": { "input": 79548, "output": 19940, "cacheRead": 1205632, "cacheWrite": 0, "messages": 1 },
      "week": { "input": 79548, "output": 19940, "cacheRead": 1205632, "cacheWrite": 0, "messages": 1 }
    }
  }
}
```

`agents` 支持 `claude`、`subagent`、`codex`、`gemini`、`antigravity` 等。缺失的周期或指标不补零。Claude Code、Codex、Gemini CLI 读取本机用量。Antigravity 只计本机 Pigeon 通过 agy 成功派活并取得回执的任务，按任务编号去重，以结束日期归入最近七个自然日。`today.totalTokens` 和 `week.totalTokens` 优先于分项，不能外推输出量或把不同模型都算进 Gemini。

`POST /api/antigravity/usage` 只接受来自同源页面的空对象。用户点刷新时用本机 `agy usage --json` 读取一次。并发请求合并，最多等 8 秒。只返回 `ok`、`readAt`、`groups`。每组包含 `id`（`gemini` 或 `3p`）和 `windows`，窗口仅含 `window`（`5h` 或 `weekly`）、`remaining`（剩余百分比）与 `resetsAt`。失败仅返回错误码，不转发原始输出。

页面读用量的做法在 `web/src/backend/live.js`：加载时 GET 一次，之后靠 SSE 的 `usage` 更新。应用没开（演示模式）时用示例数据。

## 送信（Pigeon 新增）

### 端口和环境变量

端口：`127.0.0.1:47321`，环境变量 `PIGEON_PORT` 可以改。包装层上报事件的目标端口按同样的规则取。

### 环境变量

以 `plugin/scripts/lib/common.mjs` 为准，常用的有：

| 变量 | 说明 |
|---|---|
| `PIGEON_PORT` | 应用端口，默认 47321 |
| `PIGEON_HOME` | 数据目录兼入口目录（应用和插件都认）。设了它就完全照它来：不看 `storage.dataDir`，也不做默认目录的自动迁移 |
| `XDG_CONFIG_HOME` | 设了（绝对路径）时默认目录是 `$XDG_CONFIG_HOME/pigeon`，没设是 `~/.config/pigeon` |
| `PIGEON_SETTINGS_FILE` | 指定设置文件，设了就不再找默认位置 |
| `PIGEON_CODEX_BIN` | 指定 `codex` 命令 |
| `PIGEON_WEB_ROOT` | 应用使用的网页目录 |
| `PIGEON_TASK_ID` | `pigeon run` 给 Codex 子进程设置的任务 id |
| `PIGEON_SYSTEM_LANGS` | 命令行当成系统语言列表用的值（逗号分隔，比如 `ja-JP,en`），测试用；不设时读 macOS 的 `AppleLanguages`，再不行看 `LANG` 这类变量 |

`pigeon run` 的并发槽位放在数据目录的 `running/`。

### 本机文件

下面的 `<数据目录>` 默认是 `~/.config/pigeon`（见设置里的 `storage.dataDir`）；`<入口目录>` 是默认目录本身，不随 `storage.dataDir` 变。两个都没改过时是同一个目录。

| 路径 | 说明 |
|---|---|
| `<数据目录>/journal.json` | 任务记录。插件写，应用读。默认保留 `storage.keepDays` 天（7 天）。 |
| `<数据目录>/bodies/` | 发出去的正文（打码后），和派活原文 `<编号>.order.json`（`pigeon resend` 用，见「管住派出去的活」）。保留 `storage.keepDays` 天。 |
| `<数据目录>/answers/` | DeepSeek Harness 与 Antigravity 的回信存档。保留 `storage.keepDays` 天。 |
| `<数据目录>/trails/` | 后台命令行执行的每一步过程（每件最多 4 MB）。保留 `storage.keepDays` 天。 |
| `<数据目录>/lofts.json` | 设备和对话的缓存。插件写，应用读。 |
| `<数据目录>/runs/` | `pigeon run` 的记录：`<任务编号>.meta.json`、`.jsonl`（Codex 的输出）、`.last.md`（Codex 的完整回复）、`.brief.md`（派活时的完整任务说明）、`.order.json`（派活原文，`pigeon resend` 用）。保留 `storage.keepDays` 天。 |
| `<数据目录>/outputs/` | 派活产出的收件箱：一件活一个 `<任务编号>/`，原图草稿在里面的 `raw/`。保留 `outputs.keepDays` 天，见「派活产出」。 |
| `<数据目录>/tmp/` | 临时文件目录（可由 `storage.tmpDir` 修改），目前用于打开 `agy` 终端对话的 `agy-resume.command`。 |
| `<数据目录>/changes/` | Pigeon 改过的别的应用的文件：一笔一个 `<id>.json`，加 `<id>.before`、`<id>.after` 原文（最多留 300 笔）。插件和应用都写，见「Pigeon 改过的文件」。 |
| `<入口目录>/pigeon-mcp` | MCP 入口脚本（`0755`），应用维护，指向“应用程序”里那份 `mcp.mjs`。 |
| `<入口目录>/codex-hook.sh` | Codex 事件回调的转发脚本（`0755`），开了“接收 Codex 自己的事件”时应用写。 |
| `<入口目录>/dsh-mcp.patch.yml` | Pigeon 起 DeepSeek Harness 时用 `--patch` 带上的补丁（`0600`），内容是加一个 `mcp-pigeon` 服务；每次起 DSH 前核对，入口脚本位置变了就重写。见「DeepSeek Harness 和 Antigravity」。 |
| `<数据目录>/mcp-seen.json` | 每家最近一次和 MCP 服务握手：`{ "<agent>": { at, clientName, clientVersion, place, from, protocol } }`，认不出的记在 `_unknown`。MCP 服务写，“试一下”读。 |
| `<数据目录>/reads.jsonl` | 经 MCP 读别家对话的记录，一行一次：`{ at, reader, agent, id, title, count, masked }`。 |
| `<数据目录>/.pigeon-data` | 数据目录标记文件（每个 Pigeon 数据目录内都有，包括默认目录与自定义目录），供路径校验、过期清理与重置确认目录归属。 |
| `<数据目录>/.pigeon-moved` | 数据搬走后留在旧目录里的跳转标记（记录新目录路径），避免并发进程在旧目录新建文件。 |
| `<入口目录>/.pigeon-moving.json` | 全局搬家状态与进度标记（固定留在入口目录，不随数据目录搬走；默认目录从 `~/.pigeon` 迁走的那一次放在 `~/.pigeon` 里），记进程号、启动时间、主机名、令牌、阶段与进度，搭配同目录的 `.pigeon-moving-<token>.log` 追加写日志，供读写互斥与崩溃自动回滚。 |
| `~/.pigeon/pigeon-mcp`、`~/.pigeon/codex-hook.sh`、`~/.pigeon/.pigeon-moved` | 只有从 0.5.x 升上来的才有：迁走以后留在旧位置的两个转发脚本（只 `exec` 新位置的同名脚本）和跳转标记。见「默认目录和自动迁移」。 |
| `~/Library/Application Support/Pigeon/settings.json` | 设置，应用写。 |

`journal.json`：

```json
{
  "version": 1,
  "notes": [
    {
      "band": "b-3f9a02c1d7",
      "chain": "b-3f9a02c1d7",
      "count": 1,
      "kind": "send",
      "reply_to": "",
      "model": "",
      "effort": "",
      "from": { "loft": "local", "agent": "claude", "session": "…", "title": "" },
      "to":   { "loft": "remote-control:env_…", "loft_name": "WIN-WORKSTATION", "agent": "codex", "session": "01a1c898-…", "title": "问候" },
      "via": "relay",
      "state": "home",
      "created": 1794370024000,
      "updated": 1794370045000,
      "fingerprint": "sha256 的前 16 位",
      "error": ""
    }
  ]
}
```

- `band` 是编号，形如 `b-` 加 10 位十六进制。
- `chain` 是链首消息的编号，`count` 是这是链上第几次传递。回信沿用同一条链，`count` 加一；超过设置里的 `post.maxHops`（默认 10）就拒发，状态 `refused`。
- `kind` 是 `send`（给已有对话送）或 `new`（新开对话）；`via` 是 `queue`（本机直接排队）或 `relay`（经中继站）。
- `model` 和 `effort` 是 `pigeon new --model / --effort` 指定的新对话模型和思考强度；没指定是空串，表示用对方的默认设置。本机经 `codex exec` 的 `-m` 和 `model_reasoning_effort` 生效，远程经中继站写进 `create_thread` 的 `model` 和 `thinking` 生效。`send` 给已有对话发时总是空串，已有对话换不了模型。
- `state` 取六个值，见下表。时间戳是毫秒。
- 正文不写进文件。
- `from.cwd`（2026-11-23 起）：发件那个 Claude Code 对话的项目目录。应用按它把消息归进项目频道（见 `CHANNELS.md`）；你自己发的、旧的记录没有这个字段。
- 每条消息还有一个内部用的 `track` 对象（后台进程的截止时间、中继站对话和记录文件的位置等）。它是额外字段，读取方应忽略不认识的字段。
- 给本机 `codex exec` 开的对话（`threads.source` 是 `exec`：`pigeon run --keep`、本机 `pigeon new` 开的）发消息：`via` 照旧是 `queue`，但不走 `codex queue`。实测（2026-12-16）Codex 桌面应用不替这种对话接排队的消息，排进去就一直躺在 `~/.codex/queue_1.sqlite` 里，看起来“进行中”、几个小时没回音。所以由看护进程接着这条对话跑一轮：`codex exec --json --skip-git-repo-check -C <对话的目录> -s <沙箱> resume <对话 id> -`（正文从标准输入给，用那条对话自己的模型；沙箱照开它的那件 run 的类型，审查、其他是 `read-only`，别的 `workspace-write`），`track.method` 是 `resume`，和本机新开对话一样能等到回信、能停，最多跟 4 小时。开它的那件 run 还在跑时不发，马上回“还在跑，等它做完或先 pigeon stop”（退出码 3）。

`lofts.json`：

```json
{
  "version": 1,
  "updated": 1794370000000,
  "lofts": [
    { "id": "local", "name": "这台 Mac", "online": true,
      "sessions": [ { "id": "…", "agent": "codex", "title": "…", "cwd": "…", "updated": 1794370000000, "relay": false } ],
      "projects": [] },
    { "id": "remote-control:env_…", "name": "WIN-WORKSTATION", "online": true,
      "sessions": [ { "id": "…", "agent": "codex", "title": "问候", "cwd": "F:\\Code\\Projects", "updated": 1794366776000 } ],
      "projects": [ { "id": "477552e8-…", "name": "Mac", "path": "F:/Code/Projects" } ] }
  ]
}
```

本机设备的 id 固定是 `local`；远程设备的 id 是 Codex 的主机 id。`relay: true` 标出哪条对话是中继站。

实际文件里还有几个额外字段：顶层的 `remoteUpdated`（上次经中继站读远程的时间），远程会话的 `projectId`。读取方应忽略不认识的字段。

### 默认目录和自动迁移

默认目录从 `~/.pigeon` 换到 `~/.config/pigeon`（设了 `XDG_CONFIG_HOME` 且是绝对路径时用 `$XDG_CONFIG_HOME/pigeon`）。它既是默认的数据目录，也是入口目录。用哪个目录每次都看磁盘决定，不另外记：

- 设了 `PIGEON_HOME`：就是它，下面的都不相干。
- 旧目录 `~/.pigeon` 里还有没迁走的东西（入口脚本还是真的，或者有数据而且没留过跳转标记），新目录又是空的（不存在，或者只有入口脚本、标记、锁）：这会儿照旧用 `~/.pigeon`。
- 别的情况用新目录。

Node（`plugin/scripts/lib/common.mjs` 的 `legacyDirState` / `defaultDirOccupied` / `usesLegacyDefault`）和 Swift（`mac/Sources/Pigeon/Paths.swift` 同名的几个）是同一套规则，改一边要改另一边。

**什么时候迁**：任何 `pigeon` 命令开头、MCP 服务启动、应用启动（应用调 `pigeon data migrate-default --json`）都试一次；`pigeon data --reset`、`pigeon data move --abandon` 不试。迁移只有一份实现（`plugin/scripts/lib/storage.mjs` 的 `autoMigrateDefaultDir`），和 `pigeon data move` 共用搬家那一套：全局标记、追加日志、锁、在路上的活的检查、失败回滚、被打断后的恢复。这一次的标记写在旧目录里（`~/.pigeon/.pigeon-moving.json`，`kind: "default_migrate"`）。

**顺序**（保证任何时刻别的应用的配置都不会指着一个不存在的文件）：

1. `preparing`：写标记和计划，锁住旧目录；有在路上的活就不迁。
2. 把入口脚本抄到新目录（`pigeon-mcp`、`codex-hook.sh`，原样、`0755`）。这时旧位置的还在，两边都能用。
3. `moving`：把数据（和 `pigeon data move` 同一张清单）搬到新目录。设置里的 `storage.dataDir` 指着别处时跳过这一步，数据不动。
4. `updating_configs`：把别的应用的配置里指着旧入口脚本的路径改成新位置的（见下）。
5. `writing_stubs`：旧位置的两个入口脚本换成转发脚本，删掉旧位置的 `dsh-mcp.patch.yml`（下次起 DSH 时在新位置重写）；旧目录留跳转标记 `.pigeon-moved`，新目录写 `.pigeon-data`。
6. `committed`：清标记。

第 4 步之前失败或被打断：搬回去（数据回旧目录，新目录里这次写的入口脚本删掉，这次新建的目录删掉），和没迁过一样，下次再试。到了第 4 步以后被打断：下次恢复时接着做完（补改配置、补写转发脚本）。

**不迁的情况**：

| 情况 | 结果 |
|---|---|
| 设了 `PIGEON_HOME` | 什么都不迁（`skipped` / `env_override`） |
| 没有旧目录，或者已经迁过 | 什么都不做（`skipped`） |
| 新旧两边都有东西 | 不合并、不删，用新目录，说一句旧目录还在（`both_exist`） |
| 有在路上的活（没结束的消息、占着槽位的 `pigeon run`） | 这次不迁，照旧用 `~/.pigeon`，下次再试（`deferred` / `busy`） |
| 别的进程正在搬、上次搬家被打断还没恢复、数据盘没接着、搬的时候出错 | 同上（`deferred`） |
| 设置里的 `storage.dataDir` 指着别处 | 数据不动，只迁入口脚本和全局标记（`migrated`，`entriesOnly: true`） |

迁不了不算命令失败：照旧用 `~/.pigeon`，在标准错误里说一句（一个进程只说一次），标准输出（包括 `--json`）不受影响。

**改别的应用的配置**：只改 Pigeon 自己加的那一项，而且只换那一个路径字符串——描述（`catalog.mjs`）里每个能自动添加的位置的 `pigeon` 一项的 `command`（Codex 的 `[mcp_servers.pigeon]`，Antigravity、Cursor、Claude 桌面应用、Gemini CLI、Windsurf、VS Code、Cline 的 `<容器>.pigeon`），和 `~/.codex/hooks.json` 里指着 `codex-hook.sh` 的 hook 命令。值不是旧入口脚本路径的（你自己改过的）不动；注释、格式、别的项不动，不做整文件的字符串替换。每改一个文件记一笔台账（`op: "migrate"`、`effect: "edit"`，`value` / `prevValue` 是新旧路径），在“Pigeon 改过的文件”里能看对比、能还原；还原以后配置指回旧路径，靠旧位置的转发脚本照样能用。某个文件读不懂、写不进去时跳过它，别的照改，迁移不因此失败。你手动粘到别处的路径（DSH 桌面应用的 MCP 设置、别的 MCP 客户端）Pigeon 看不到，也靠转发脚本继续能用。

**迁完以后旧目录里**只有三样：`pigeon-mcp`、`codex-hook.sh`（转发脚本：`#!/bin/sh`、一行 `# pigeon-forward-stub`、`exec '<新位置的同名脚本>' "$@"`）和 `.pigeon-moved`。

命令：

| 命令 | 说明 |
|---|---|
| `pigeon data migrate-default [--json]` | 现在就试一次（应用启动时调的就是它）。`--json` 回 `{ ok: true, status: "migrated" \| "deferred" \| "both_exist" \| "skipped", reason?, message?, from, to, fromDisplay, toDisplay, moved?, entriesOnly?, updatedConfigs?, configErrors?, stubErrors?, busy?, usesLegacy }`；`message` 是给人看的那句话，跟着界面语言。迁不了退出码也是 0 |
| `pigeon data fix-paths [--json]` | 配置里还指着旧位置时（迁移时那个文件读不懂、之后还原过、之后又从旧版本添加过）手动再改一次：新位置缺入口脚本就先补上，再照上面的规矩改配置、记台账，最后把旧位置还是真的入口脚本换成转发脚本。不碰数据。回 `{ ok, updated: [{ file, agent, place }], errors: [...], code?, error? }`；还在用旧目录（没迁成）、设了 `PIGEON_HOME`、正在搬家时不做，`ok` 是 `false` 并带原因 |

`pigeon doctor`、`pigeon data`、接入页“会在哪留下文件”显示现在用的目录，并在这三种情况各提示一句：还在用旧目录（`legacyPending`）、两边都有东西（`legacyDirRemaining`）、还有配置指着旧位置（`legacyPathRefs`，提示运行 `pigeon data fix-paths`）。

### 消息的状态

| `state` | 界面上叫 | 旧叫法 | 含义 |
|---|---|---|---|
| `queued` | 排队 | 待飞 | 已经排进队列，对方还没接 |
| `flying` | 进行中 | 飞行中 | 正在送：对方已接手，或中继站正在转发 |
| `delivered` | 已送达 | 已送达 | 对方开始处理 |
| `home` | 已回信 | 已归巢 | 对方这一轮结束，回信已取回 |
| `refused` | 没发出 | 被拒收 | 发送被拒（用户拦下或没人确认、对方不存在、超过往返上限）。原因见下面的 `reason` |
| `lost` | 没回音 | 迷路 | 超时没有结果。不自动重发。经中继站送到了、只是没等到回信的，可以 `pigeon fetch <编号>` 补取，取到后改成 `home` |
| `stopped` | 已停止 | — | 被停下了（`pigeon stop`、应用里点“停止”、看护进程收到停止信号，或看护进程没了、Pigeon 把它起的进程停掉）。不是失败，收尾的状态，之后不再变；`error` 里写撤没撤回。不自动重发 |

"旧叫法"是旧界面和旧文档里的说法，现在只在这里留作对照。第一版另加 `asking`（界面上叫等你确认），见「新界面要的数据」。

### `PigeonNote` 事件

插件发到 `POST /ev`，应用把原文原样经 SSE 广播为 `{type:"hook", payload}`（`PigeonRun` 也一样）：

```json
{ "hook_event_name": "PigeonNote", "ts": 1794370024000,
  "band": "b-3f9a02c1d7", "chain": "b-3f9a02c1d7", "count": 1, "kind": "send", "via": "relay",
  "state": "flying",
  "from": { "loft": "local", "agent": "claude", "session": "…", "title": "" },
  "to":   { "loft": "remote-control:env_…", "loft_name": "WIN-WORKSTATION", "agent": "codex", "session": "…", "title": "问候" },
  "preview": "构建 main 分支，把报错带回来",
  "answer_preview": "",
  "error": "" }
```

- 每次状态变化发一条。
- `preview` 只在第一条里带（最多 80 字）；`answer_preview` 只在 `home` 那条里带（最多 160 字）。
- `new` 类型的消息，`to.session` 在对方对话建好之前是空串，建好后的事件里补上。
- 应用端把超过 2 小时没有任何新消息的消息视为过期，不再计入"进行中"的数字。
- 消息以及 `run` 的启动事件和元数据都携带 `from`，包括 `agent`、`loft`、`session`、`title` 与可选的 `cwd`。MCP 使用独立的客户端身份。应用主动派活显式使用 `you`。直接调用 CLI 时依次检查 `PIGEON_FROM_AGENT`、Pigeon 子进程身份、`CODEX_THREAD_ID` 或 `CODEX_SESSION_ID`、`CLAUDE_CODE_SESSION_ID`，无标识的终端归为 `you`。指挥名单决定权限，不代替发件人。历史记录不按当前指挥重写。
- 子任务用 `parent_id` 指向直接上游，`chain` 指向链首，`count` 逐层递增。由 Pigeon 启动的工作进程携带 `PIGEON_BAND` 或 `PIGEON_TASK_ID`，清掉原发件方的会话和身份。显式 `--parent-id` 要匹配收件方的 agent、设备及双方都已知的会话编号。父任务仍有自己的回程。独立回信或交棒用 `reply_to`，重发用 `retry_of`。快照、SSE 和任务详情保留这些字段。

### 新增的 HTTP 接口

| 请求 | 说明 |
|---|---|
| `GET /api/notes` | 读数据目录的 `journal.json`，返回 `{ "notes": [...] }`，按 `updated` 从新到旧，最多 100 条。文件不存在返回 `{ "notes": [] }`。数据目录里留着派活原文（`bodies/<编号>.order.json`）的消息多一个 `retryable: true`（见「管住派出去的活」）。 |
| `POST /api/tasks/<编号>/review` | 人工验收或撤销，编号为 `b-…` 或 `pg-…`，请求体 `{"accepted":true}` 或 `{"accepted":false}`，返回 `{ ok, id, review: { accepted, updated } }` |
| `POST /api/notes/<编号>/stop` | 跑 `pigeon stop <编号> --json`，原样回它最后一行 JSON：停下了 `200`（`detail` 说撤没撤回），已经结束了 `409`，没有这条 `404`，编号不对 `400` |
| `GET /api/lofts` | 读数据目录的 `lofts.json` 原样返回。文件不存在返回 `{ "version": 1, "updated": 0, "lofts": [ { "id": "local", "name": "这台 Mac", "online": true, "sessions": [], "projects": [] } ] }`。 |

页面加载时用 `GET /api/notes` 恢复最近的任务记录，之后靠 SSE 里的 `PigeonNote` 更新。

### 任务交回、文件变更与人工验收（0.9 起）

- 频道时间线按任务分配分支，参与者按 agent 汇总。用 `parent_id`、`reply_to`、`retry_of`、`chain` 和两端设备、对话还原交接，先解析关联再折叠历史。同一 agent 同时接的多件活分开占线。
- 本机 `run` 和有工作目录的部分看护任务（Codex 执行或恢复、DSH、`agy`、ACP）尝试比较前后 Git 工作树。验证跳过采样。消息或 run 元数据可带 `changes: { state, files, concurrent, truncated }`。状态为 `ok`、`partial` 或 `unavailable`，文件项含 `path`、`kind`（`added`、`modified`、`deleted`）和可选 `preexisting`。`concurrent` 是同一工作树有重叠的任务编号，供页面提示并行和同路径修改。缺失或部分采样不能证明没有变更，前后差异也不证明归属。
- 验收要求本机页面的 `Origin` 与 `Host` 同源，否则返回 403。新验收要求消息为 `home` 或 run 为 `done`，并有非空回信或预览，否则返回 409。验收独立于任务状态、首单匹配和 SSE 进度，撤销不回滚代码。
- `review` 单独写入 `bodies/<编号>.review.json` 或 `runs/<编号>.review.json`，随记录清理。重复设置相同值返回原记录；撤销保留 `accepted: false` 与递增的毫秒时间 `updated`。已有记录在正文过期后仍可撤销。`GET /api/notes` 和 `GET /api/runs` 读回验收记录，页面按时间合并。

### 设置新增的字段

```json
{
  "post":  { "relayThread": "", "maxHops": 10, "waitTimeoutMin": 10, "confirmRemote": true },
  "perch": { "enabled": true },
  "scene": { "theme": "loft" }
}
```

- `post.relayThread`：中继站对话的 id；空串表示没设置。所有远程设备默认共用这条。
- `post.relayByHost`：某台远程设备单独用的中继站，`{ "主机 id": "对话 id" }`。往那台发、在那台新开对话、补取那台的回信都经它；没写的跟着 `post.relayThread`。重读远程设备（`lofts --refresh`）总是用共用的那条。
- `post.relayUsed`：用过的中继站对话 id，最新的在前，最多 20 条。换中继站时换下来的和换上去的都记进来，接入页列出来，能归档、删除。
- `post.maxHops`：一条消息链最多传递几次，默认 10。
- `post.waitTimeoutMin`：等待一张消息的超时，单位分钟，默认 10。
- `post.confirmRemote`：往别的电脑发送或新建前是否让人确认，默认开；只有明确写 `false` 才关。没同意（拦下、`post.crossTimeoutSec` 秒没人点、问不出）时不发，消息状态 `refused`。确认现在先在 Pigeon 自己的面板里问（见"等你处理的一队"），问不出来才退回系统对话框。
- `perch.enabled`：旧版的"是否显示屏幕上沿的提醒条"，默认开。新版用 `perch.notch`（见"设置再新增"）；`perch.notch` 没写过时应用沿用 `perch.enabled`（`mac/Sources/Pigeon/Settings.swift` 的 `notchEnabled()`）。
- `scene.theme`：旧界面的画面主题（`loft`、`pixel-studio`；旧值 `studio`、`illustrated` 映射成 `loft`）。新界面不用，保存时原样保留。
- `notify.noteHome`（已回信，默认开）和 `notify.noteLost`（没发出或没回音，默认开）：消息的系统通知。

这些和现有的 `notify`、`scene`、`codex` 平级。读取方给缺失的字段补默认值，保存时保留不认识的字段。

## 新界面要的数据

2026-11-13 按新界面原型定的，取舍见 `DESIGN.md` 的"重构前定下的事"。第一版已经实现，但哪些真能做以「第一版真的能做的」为准（比如 `relay`、`split` 两类等你处理的事只留了接口，还不会产生）。现有字段不变，下面都是新增。读取方照旧忽略不认识的字段。

### 指挥

设置里支持多个指挥，用数组 `leads` 存（兼容旧的单个 `lead`）：

```json
{ "leads": [ { "agent": "claude", "loft": "local" }, { "agent": "codex", "loft": "local" } ] }
```

- 任何已添加、能发出的 agent 都可以勾成指挥，可以同时有多个；为空数组 `[]` 时没有 agent 指挥。
- 有 `leads` 键就以它为准，格式不对按空数组处理。缺少时兼容旧 `lead`（`kind: "you"` 为空，`kind: "agent"` 迁成一项）。两者都没有时为 `[]`，不默认授予 Claude 指挥权限。可用 `place` 区分入口，例如 Claude 的 `plugin` 和 `desktop`。停用和仅接收的入口不能充当指挥。
- 用户自己永远能经 Pigeon 派活，不需要设为指挥；消息的 `from.agent` 照旧是 `you`，界面上显示为 **Pigeon**，回信进任务页和刘海，不送回任何对话。
- 列表里的每一个指挥往外派活都不用先问（跨设备仍照 `post.confirmRemote` 走），且各自收到对应的分派规则（Claude Code 走插件提示，别家走 MCP 的 `instructions` 和 `pigeon://rules`）。不是指挥的 agent 按它自己的 `agents.<id>.mcp.send`（`ask` / `yes` / `no`）处理。

### 消息的状态和原因

在原来六个状态上加一个 `asking`，没发出（`refused`）加原因：

| `state` | 界面上叫 | 说明 |
|---|---|---|
| `asking` | 等你确认 | 新增。排在等你处理的一队里 |
| `queued` | 排队 | 不变 |
| `flying` | 进行中 | 不变 |
| `delivered` | 已送达 | 不变 |
| `home` | 已回信 | 不变 |
| `refused` | 没发出 | 新增 `reason`：`blocked` 你拦下、`timeout` 没人理、`no_target` 对方不在了、`max_hops` 来回超过上限、`offline` 那台连不上 |
| `lost` | 没回音 | 不变。界面上给"重发"：新消息带 `retry_of`，值是原来的编号 |
| `stopped` | 已停止 | 新增。还没结束的（排队、进行中、已送达）都能停；停了也给"重发" |

- 暂停不是一个状态：消息上 `paused: true`，叠在 `queued` 或 `asking` 上。
- 拦下和超时以前都只是 `refused`，靠 `reason` 分开。

### 为什么给它、交出去多少

消息新增两个对象，派活工具从指挥那里收到：

```json
"why": { "kind": "rule", "rule": "r3", "suggested": { "agent": "codex", "loft": "…" }, "reason": "指挥写的一句理由" },
"ctx": { "tokens": 61000, "window": 200000, "files": ["mac/Sources/Pigeon/Settings.swift"] }
```

- `why.kind`：`rule` 照规则、`quota` 额度不够改派、`override` 指挥没照建议、`lead` 没有规则命中由指挥判断。
- `ctx.tokens` 是估算；装了 magpie 时可以用它的 `/v1/messages/count_tokens` 数。`window` 是对方模型的上下文长度。

### 对话的状态和在做什么

对话（`lofts.json` 的 sessions）新增：

| 字段 | 说明 |
|---|---|
| `state` | `run` 在干活、`wait` 等你、`idle` 空闲、`done` 刚完成，新增 `error` 出错 |
| `error` | 出错时的一句话（连不上、额度用完、进程退出），界面上显示并给"重试" |
| `activity` | 在做什么，给形象挑动作。由应用按 hook 算，不让页面去猜标题 |

`activity` 的取值和来源：

| 值 | 来源 |
|---|---|
| `thinking` | `UserPromptSubmit` 之后、还没调工具 |
| `reading` | 调 Read、Grep、Glob、WebFetch 这类读的工具 |
| `typing` | 调 Edit、Write 这类改文件的工具 |
| `building` | 调 Bash，命令像构建（build、make、cargo、xcodebuild…） |
| `testing` | 调 Bash，命令像测试（test、pytest、jest…） |
| `delegating` | 派活给别的 agent，或开了子代理 |
| `waiting` | 在等你批准或回答 |

### 等你处理的一队

| 请求 | 说明 |
|---|---|
| `GET /api/queue` | `{ "items": [...] }`，按时间从旧到新 |
| `POST /api/queue/<id>` | 请求体 `{ "action": "release" \| "block" \| "release_masked" }`。`release_masked` 是打码后放行 |
| `POST /api/ask` | 插件用：把一件要问的事排进队列，挂着等结果再返回 `{ "action": … }`。应用没开时插件退回系统对话框 |

SSE 新增 `{ "type": "queue", "items": [...] }`，队列一变就推一次。

一条：

```json
{ "id": "q1", "kind": "cross", "band": "b-…", "from": { "loft": "local", "agent": "claude", "session": "…" },
  "to": { "loft": "…", "agent": "claude", "session": "" }, "preview": "…", "rule": "r3",
  "created": 1794370024000, "deadline": 1794370114000, "secrets": ["npm token"] }
```

- `kind`：`cross` 跨设备发送、`relay` 接活的 agent 往下转派、`split` 指挥拆活（带 `parts`：`[{ "to": {...}, "preview": "…" }]`）。
- `deadline` 只有 `cross` 有，默认创建后 90 秒。
- `secrets` 是发送前查到的疑似密钥类别，没有就不带。

### 设置再新增

```json
{
  "post":   { "askRelay": true, "askSplit": true, "crossTimeoutSec": 90 },
  "perch":  { "notch": true },
  "quota":  { "show": "hover", "low": 20 },
  "secrets":{ "mode": "warn" }
}
```

- `post.askRelay`：接活的 agent 往下转派前问不问；`post.askSplit`：指挥一次拆 3 件以上时问不问；`post.crossTimeoutSec`：跨设备发送等几秒没人点就不发。
- `perch.notch`：用刘海还是菜单栏图标。
- `quota.show`：`hover` 悬停时看、`always` 一直显示；`quota.low`：额度改派的阈值。
- `secrets.mode` 支持 `warn` 提醒、`mask` 自动打码、`off` 关闭。跨设备的标题和正文一起检查。选择打码后，先处理完整正文，再从中截取自动标题。显式标题也打码，重发用保留下来的打码版本。

查密钥（`secrets.mode`）有三处实现：网页（`web/src/core/secrets.js`）、命令行（`plugin/scripts/lib/secrets.mjs`）和原生刘海（`mac/Notch` 里的 `Secrets.swift`），三处跑同一份用例 `tests/fixtures/secrets-cases.json`：每条给原文、应有的类别（按出现顺序、去重）和打码后的文字。类别现在有 npm token、GitHub token、API key、AWS 密钥、Slack token、私钥（`-----BEGIN … PRIVATE KEY-----` 到 `END`，没有结尾就到文末）。打码的占位符写成 `‹类别 已打码›`。

## 第一版重构补充的接口

2026-11-14 开始按新界面重构时定的。上一节没写到、四个模块（应用的本机服务、原生刘海、网页、插件）之间又要用的，都在这里。和上一节冲突的地方以这里为准。

### 写法上的统一

- agent 的 id：`claude`、`codex`、`cursor`、`deepseek`，另有 `you`。原型里的 `dsh` 在接口上一律写 `deepseek`。
- "agent@设备"：比如 `codex@local`、`codex@remote-control:env_…`。规则、额度、默认模型、派活对象都用这种键。设备 id 就是 `lofts.json` 里的 id，本机固定是 `local`。
- 正文只在内存里：等确认时的原文、应用自己派出去的活的原文，都不写进任何文件，应用退出就没了。
- 没有后端的功能，界面上置灰并写一句原因，或者不显示；不能假装成功。

### 第一版真的能做的

| 事情 | 当前实现 |
|---|---|
| 指挥 | 你自己，或任何一家已添加、能发出的 agent（Claude Code 经插件；Codex、Antigravity、Cursor、Gemini CLI……经 MCP） |
| 接活 | 本机与远程 Codex，本机 DeepSeek Harness、Antigravity，已启用的 Claude Code CLI 和 MiniMax CLI（本机单次文本），以及已启用 ACP 的 Cursor、Gemini CLI、GitHub Copilot CLI、OpenCode（本机单轮） |
| 等你的一队 | 跨设备发送（`cross`）；经统一 MCP 来、又不是指挥的 agent 派活（`relay`，本机的也问，等待上限同 `crossTimeoutSec`）；`split` 接口留着，还不会产生 |
| 添加设备 | "Codex 应用内"经中继站读取远程电脑；SSH、经 magpie 暂置灰 |

### 设置再新增

```json
{
  "paused":   { "all": false, "lofts": { "remote-control:env_…": true } },
  "devices":  { "names": { "remote-control:env_…": "办公室" }, "hidden": [], "off": { "local": ["cursor"] },
                "models": { "codex@local": { "model": "gpt-6.1-sol", "effort": "medium" } } },
  "dispatch": { "rules": [ { "id": "r1", "when": "生图、改图", "kw": "图 画 icon logo", "to": "codex@local", "fb": "", "ask": false, "on": true } ] }
}
```

- `paused`：全部暂停和每台暂停。暂停时插件不送出：消息记成 `queued` 加 `paused: true`，后台后台进程每 2 秒读一次设置，继续后自己送出。最多排 `post.pauseMaxMin` 分钟（默认 120），到点记成 `refused`、`timeout`；后台进程没了也一样（原文只在它的内存里）。
- `devices.names`：设备的显示名，只改显示。`devices.hidden`：从界面上移除的设备。`devices.off`：每台上关掉的 agent。`devices.models`：Pigeon 派活时默认用的模型和思考强度。
- `devices.customModels`：自己填的模型名，`{ "codex@<主机 id>": ["local/qwen3-coder"] }`。模型列表是从本机 Codex 读的，别的电脑上自定义的模型读不到，可以填在这里；这些模型几档思考强度（`low` 到 `ultra`）都列出来，由对方建对话时校验。
- `dispatch.rules`：分派规则，从上到下第一条命中的算数。`kw` 按空格、顿号、逗号分开，任意一个出现在任务文字里就命中，不分大小写；没写关键词的永远不命中。阈值是 `quota.low`。
- `dispatch.rules[].mode`：`suggest`（默认，只是建议，由指挥判断）或 `must`（照做：用户的话里出现这类活就交给它，除非用户在那句话里明说不要）。两种都只是写进提示的口气不同，Pigeon 不硬拦。
- `dispatch.seeded`：加到了第几版默认规则（现在是 `2`）。网页第一次在应用里打开时加七条：生图、改图交给 `codex@local`（`must`；原来的 `codex.preferForImages` 关着时这条也关着）；做声音（音效、提示音、配乐、配音、语音）交给 `antigravity@local`（`must`）；听音频、分析音频交给 `antigravity@local`；创作内容、设计新东西交给 `antigravity@local`，`fb` 是 `claude@local`；复审、复核交给 `deepseek@local`；简单、要快的小活交给 `deepseek@local`；规划、统筹、拆解任务交给 `claude@local`（后五条 `suggest`）。已经有同一类规则的不重复加。`seeded` 是 `1` 的（加过最早那五条）只补第 2 版新加的创作、规划两条，加在最后，删掉过的旧规则不会回来。加过以后，生图交给谁只看规则，`codex.preferForImages` 不再用。
- 交给的正好是指挥（按当前指挥的 `agent@设备` 判断）：这条的意思是“指挥自己做”。不管在不在 `alive` 里都算数，不问用户；写进提示时写成“你自己做，不用交出去”，`fb` 是指挥时写“它额度不够时你自己做”。`POST /api/dispatch/suggest` 照样回 `suggested` 是指挥，指挥却派了出去就是 `override`。用户自己当指挥时没有这回事。
- 关键词命中时的提醒：插件的 `UserPromptSubmit` hook 读设置里的 `dispatch.rules`，用户这句话命中某条规则的关键词时（最多两条；规则开着、交给的那家在 `dispatch.json` 的 `alive` 里），在这一轮的提示里点名“像是哪类活、交给谁、怎么交”（同一个对象只点名一次，取排在前面的规则；交给指挥自己的不点名）；`must` 写“请交给”，`suggest` 写“建议交给，由你判断”。只在指挥是 Claude Code、`dispatch.seeded` 了的时候。整段“派活建议”照旧来自 `dispatch.json` 的 `text`。
- 配色、明暗、场景、连线样式、实验样式这些纯外观的设置只记在浏览器里，不进设置文件。

### 对话：`GET /api/lofts` 现在带状态

应用把 `lofts.json` 读出来，再叠上从 hook 里算出的状态后返回；`lofts.json` 文件本身不变。每个对话多这些字段，没有就不带：

| 字段 | 说明 |
|---|---|
| `state` | `run`、`wait`、`idle`、`done`、`error`。`done` 是这一轮结束后 10 分钟内，之后回到 `idle`。没收到过 hook 的是 `idle` |
| `activity` | 见上一节的表，只在 `run`、`wait` 时有 |
| `detail` | 在做什么的一句话（工具名、命令的前 80 个字） |
| `error` | 出错时的一句话 |
| `model`、`effort` | 这个对话正在用的模型和思考强度，读得到才有 |
| `parent` | 子对话是从哪个对话拆出来的 |

- 本机的 Claude Code 对话也在里面：`agent: "claude"`，`id` 是它的 `session_id`，`title` 是最近一句用户输入的第一行（没有就用目录名）。只收最近 24 小时内有过 hook 的。它的子代理是 `parent` 指向它的子对话，`id` 是 `<session_id>:<tool_use_id>`。
- 一变就经 SSE 推 `{ "type": "lofts", "lofts": { ...和 GET 一样... } }`，最多每 500 毫秒一次。`queue`、`lofts` 这两种推送和别的一样带 `ts`。刚连上 SSE 时不会先推一份，页面加载时各 `GET` 一次。
- `POST /api/lofts/refresh`：跑一次 `pigeon lofts --refresh`（经中继站重读远程，有 token 成本），回 `{ "ok": true }` 或 `{ "ok": false, "error": "…" }`。
- `GET /api/relay`：跑 `pigeon relay list --json`，回 `{ "shared": "对话 id", "byHost": { "主机 id": "对话 id" }, "warnAt": 150000, "relays": [ … ] }`。`relays` 先列在用的，再列用过的，每条是 `{ id, title, missing, archived, updated, model, effort, tokensUsed, context, window, approval, source, shared, hosts }`：`model`、`effort`、`tokensUsed` 来自 Codex 的对话数据库；`context` 是上一轮读进去的 token 数、`window` 是模型的上下文窗口，从对话记录最后一次 `token_count` 读（Codex 把闲着的记录压成 `.jsonl.zst` 后也读得到），读不到是 `null`；`shared` 是不是共用的那条，`hosts` 是单独用它的主机。`context` 超过 `warnAt` 时界面提醒换一条。
- `POST /api/relay`：请求体 `{ "action": "use" | "archive" | "unarchive" | "delete", "id": "对话 id", "host": "主机 id" }`，跑对应的 `pigeon relay …`。`use` 不带 `host` 换共用的，带 `host` 只给那台换；`id` 为空、带 `host` 表示那台不再单独用。`archive`、`unarchive`、`delete` 只处理 `post.relayUsed` 里的、现在没在用的对话，调 `codex archive|unarchive|delete <id>`；`delete` 是永久删除，界面上要点两次。成功回 `200` 和命令行的 JSON；用法错误 `400`；还在用、Codex 命令失败 `409`，正文 `{ "ok": false, "error": "…" }`。
- 中继站的模型和思考强度改不了：`codex queue` 只能往已有对话里排消息，Pigeon 自己用 `codex app-server` 新建的对话又拿不到 `codex_app` 的工具（2026-11-24 用 codex-cli 0.171 试过），所以中继站对话要在 Codex 应用里建、在 Codex 应用里换模型。

### 等你的一队：补充

- `POST /api/ask` 的请求体：

```json
{ "kind": "cross", "band": "b-…", "from": {…}, "to": {…}, "preview": "最多 80 字", "text": "原文，最多 100000 字",
  "chars": 1234, "files": [], "project": "", "rule": "r3", "secrets": ["npm token"], "timeoutSec": 90 }
```

- 连接一直挂着，直到有结果，回 `{ "action": "release" | "release_masked" | "block" | "timeout" }`。`timeout` 是到点没人理。同一个 `band` 再问一次，接着等原来那条。
- 队列里的每一条比上一节多 `text`、`chars`、`files`、`project`，都只在内存里。
- `text`、`chars` 都按 Unicode 码点计。`text` 最多 100000 个码点，插件超过就只带前面这些；`chars` 是全长（应用按 `max(chars, text 的码点数)` 记）。`chars` 大于 `text` 的码点数就是“截过”：面板里看不全，只给“拦下”，`POST /api/queue/<id>` 放行回 `409`，“以后直接转”也不动。插件这边对超过上限的正文，应用回放行也按拦下处理（旧版应用可能只显示前 4000 字）。
- 暂停时点放行：照样回 `release`，由插件按 `paused` 把消息排着。
- 应用退出、连接断了、回的不是 `200` 或看不懂，插件都当成"弹不出来"，退回系统对话框。所以想拦下时要回 `200` 和 `block`，不能回 404 或 5xx。
- 请求体里的 `to` 还带 `loft_name` 和 `title`，给界面显示用。
- 应用自己派的活（`POST /api/send`）去问时多带一个 `send_id`（应用经环境变量 `PIGEON_SEND_ID` 给命令行的），应用靠它认出是哪一次派活。
- `POST /api/queue/<id>` 回 `{ "ok": true, "action": "…" }`；没有这一条回 `404`，`action` 不对回 `400`。队列里的 id 是 `q1`、`q2`…，应用每次启动从 1 重新数。
- `post.crossTimeoutSec` 界面上最多让填到 100：Claude Code 跑命令默认 120 秒超时，再长命令会先被杀掉（这时消息记成 `refused`、`timeout`）。

### 全部暂停

| 请求 | 说明 |
|---|---|
| `POST /api/pause` | 请求体 `{ "on": true }`（全部）或 `{ "loft": "<id>", "on": true }`（一台）。改 `settings.paused`，广播 `settings`。回 `{ "ok": true, "paused": { "all": …, "lofts": {…} } }`，`paused` 是存下之后的样子 |

### 应用自己派活（指挥是你）

| 请求 | 说明 |
|---|---|
| `POST /api/send` | 请求体见下。应用用自带的 `pigeon.mjs` 去发，发件人是 `you`。回 `{ "ok": true, "band": "b-…" }` 或 `{ "ok": false, "error": "…" }`；不支持的对象回 `501`。重发时请求体只要带 `retry_of`（原来那条的编号），应用跑 `pigeon resend <编号> --json`，原文和参数都从数据目录里的派活原文读；没有原文回 `400`。pigeon run 的活走 `POST /api/runs/<编号>/resend` |
| `POST /api/open` | 请求体 `{ "loft": "…", "agent": "…", "session": "…" }`，跳回那个对话所在的应用。回 `{ "ok": true }` 或 `{ "ok": false, "error": "…" }` |

```json
{ "to": { "loft": "local", "agent": "codex", "session": "" }, "text": "…", "title": "", "project": "",
  "model": "", "effort": "", "why": { "kind": "lead", "reason": "…" }, "retry_of": "" }
```

- 网页提交的 `text` 保留完整正文。`title` 可传短标题。新开任务优先显示 `to.title`。续聊的 `to.title` 通常是历史会话名，只有 `to.explicit_title === true` 表示本次明确给出的标题。其余场景从可显示的预览提取首句。摘要不能代替完整回信。
- 本机频道给 Claude Code 发单可附 `channel`，值为单个项目名，最多 255 个 UTF-16 码元。路径分隔符、控制字符、`.` 和 `..` 不接受。这个字段只用于发件端点 `from.channel` 和本机重发。不能用它改变收件人的工作目录、正文或接收权限。
- `temp: true` 的 Codex 运行可以用线程号关联上下游，不能拿该线程号续聊。没有会话编号时生成的界面占位符也不能用于 `send`。
- `to.session` 为空是新开对话。跨设备的照样经 `/api/ask` 排进等你的一队：这时不等你点完，一排进去就回 `{ "ok": true, "band": "b-…", "state": "asking" }`，之后看消息的状态。
- 命令跑起来了就回 `200`，发没发出看 `ok`；请求体不对、消息是空的、找不到要重发的原文回 `400`；找不到 `node` 或脚本回 `500`。
- Codex 新开对话指定的 `model`、`effort` 本机和别的电脑上都生效：别的电脑上由中继站写进 `create_thread` 的 `model` 和 `thinking`。能选哪些由对方主机决定，不支持的组合在建对话时被拒；`effort` 不是 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra` 之一时插件直接拒（退出码 64，不建消息）。给已有对话发不带这两个字段：已有对话换不了模型，`send` 带了会被拒。
- 原文由插件存在数据目录里（派活原文，见「管住派出去的活」），应用不在内存里留。`GET /api/notes`、`GET /api/runs` 里有原文的多一个 `retryable: true`，界面上才给"重发"：消息再调一次 `/api/send` 带 `retry_of`，run 调 `POST /api/runs/<编号>/resend`。普通任务按留存的原文重发，验证任务须重新发起验证。
- 应用这样调：`node <脚本目录>/pigeon.mjs send --to=<对话 id>@<设备 id> --stdin --json`，新开对话是 `new --loft=<设备 id> --title=<标题> [--project=<项目>] [--model=…] [--effort=…] --stdin --json`；环境变量里不带 `CLAUDE_CODE_SESSION_ID`，所以发件人是 `you`。值一律写成 `--名字=值`：标题取自消息的第一行，可能以 `-` 开头，分开写会被命令行当成另一个参数。
- 应用自带的脚本在 `Pigeon.app/Contents/Resources/plugin/scripts/`；开发时用仓库里的 `plugin/scripts/`；`PIGEON_PLUGIN_ROOT` 可以指到别处。

### 命令行新增的参数

| 参数 | 说明 |
|---|---|
| `pigeon whoami [--json]` | 当前发件人、指挥名单、调用渠道、默认本机权限、已配置的 MCP 位置与最近握手时间 |
| `pigeon verify --agent <id> [--wait] [--json]` | 原指挥向另一家本机接收方发验证任务，见下文“首单验证” |
| `pigeon read <编号> --json` | 读留存的 `b-…` 消息或 `pg-…` run，后者返回 `id`、`status`、`body`、`answer`、`summary` 等；正文与回信各最多读 2 MiB，分别用 `bodyTruncated`、`truncated` 标识截断 |
| `pigeon new --agent cursor --cwd <目录> --title <标题> <正文>` | 本机 ACP 单轮，另支持 `gemini`、`copilot`、`opencode`。不能指定模型或思考强度 |
| `pigeon send/new --parent-id <编号>` | 在收到的任务下另派子任务，MCP 对应字段为 `parent_id`。和 `--reply-to` 互斥 |
| `pigeon new --agent claude --title "…" --stdin` | 需在本机 `agents.claude.added.places` 显式启用 `cli` 并确认登录。只接受本机单轮文本，禁用工具、会话保存和续聊，忽略项目路径和 cwd，拒绝自定义模型与思考强度 |
| `pigeon new --agent minimax [--model <模型>] --stdin` | 只在本机调用 `mmx text chat`，不支持 `--effort` 或续聊。标准输入传单条用户文本。仅保存响应中的文本块 |
| `pigeon send/new/run --reason "<一句理由>"` | 指挥为什么交给它，写进消息的 `why.reason` |
| `pigeon send/new --retry-of <编号>` | 重发，写进 `retry_of`（一般用 `pigeon resend <编号>`，它从派活原文里读原文和参数，自己带上这个） |
| `pigeon send --to pg-…` | 接着那件 `pigeon run` 开的 Codex 对话说（`--keep` 留下的才有；`--temp` 的回 64）。标题沿用 run 的 `--title` |
| `pigeon new --model <模型> --effort <思考强度>` | Codex 新开对话时指定，本机和远程都生效，写进消息的 `model`、`effort`。`send` 不接受这两个参数（退出码 64） |
| `pigeon fetch <编号> [--wait-min 分钟]` | 经中继站送到了、但没等到回信（`lost`）的远程消息：请中继站再等一次、再读一次对方最新一轮。只读，不给对方发东西，所以不问放不放行；取到后改成 `home`。没有 `--json` |
| `pigeon send/new --ctx-files a,b --ctx-tokens 1200` | 交出去的上下文，写进 `ctx`；不给 `--ctx-tokens` 时按原文长度估 |
| `pigeon send/new --stdin` | 正文从标准输入读，不出现在命令行里。应用派活时用 |
| `pigeon send/new --json` | 只往标准输出写一行 JSON：`{ "ok": true, "band": "b-…", "state": "flying" }` 或 `{ "ok": false, "band": "b-…", "state": "refused", "reason": "blocked", "error": "…" }`。暂停中排着的是 `ok: true`、`state: "queued"`、`paused: true` |

### DeepSeek Harness 和 Antigravity

2026-11-24 加上。都只在这台 Mac 上，不经中继站、不问放行，由后台看护进程跑。回信拿到后存一份在数据目录的 `answers/<编号>.md`（只有自己能读；它们的对话记录不像 Codex 那样好按编号找），任务记录里照旧不存正文。线上的 agent 名字是 `deepseek` 和 `antigravity`。

- **DeepSeek Harness（DSH）**：用它自带的命令行 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`（测试时 `PIGEON_DSH_BIN`）。新开对话跑 `dsh headless --patch <入口目录>/dsh-mcp.patch.yml --json -`（正文从标准输入给），接着已有对话加 `--session-id <id>`；`--patch` 紧跟在 `headless --json` 后面，在 `--session-id`、`--permission-mode` 和末尾的 `-` 前面（见下面“DSH 带上 Pigeon MCP”）；`--sandbox read-only|workspace-write` 传成 `--permission-mode`，不写用它自己的默认（能改工作目录）。模型用它自己配的。事件 `session` 给出对话 id，`final` 是回复。对话存在 `$DSH_HOME/sessions/<目录>/<id>/session.v4.jsonl.zstd`（默认 `~/.dsh`，几段 zstd 接在一起），插件从这里列出最近的对话和标题。
- **DSH 带上 Pigeon MCP**：Pigeon 起 DSH 时默认用 `--patch` 给它的 headless 档案加一个 MCP 服务，这样它干活时也能往外派活、读回信，不用改它的任何配置。补丁文件由 Pigeon 生成和维护，放在入口目录（`<入口目录>/dsh-mcp.patch.yml`，`0600`），每次起 DSH 前核对内容，入口脚本位置变了就重写；算在数据清单和清理范围里。内容：

  ```yaml
  - insert:
      - id: mcp-pigeon
        name: '@deepseek-ai/dsh-mcp-client'
        config:
          serverName: pigeon
          transport: stdio
          command: '<入口目录>/pigeon-mcp'
          args: ['--client', 'deepseek', '--place', 'mcp']
  ```

  两种情况不带 `--patch`：设置里 `agents.deepseek.attachMcp` 是 `false`（接入页 DSH 的设置里“让它也能往外派活（带上 Pigeon MCP）”，默认开）；你自己的 headless 补丁 `$DSH_HOME/profiles/headless/cordis.patch.yml` 里已经有 `id: mcp-pigeon`（只读着看一眼，不改它，免得同一个服务加两遍）。补丁文件写不出来时照常起 DSH、不带 `--patch`，在标准错误里说一句。DSH 不在指挥列表里时，它经 MCP 往外派活照样按 `agents.deepseek.mcp.send` 走（默认先问你）。`pigeon agents deepseek` 和接入页的“连接方式”里，“收”是 Pigeon 起它的 headless 档案，“发”是启动时带上的 Pigeon MCP。
- **Antigravity**：新开对话 `agentapi new-conversation --model=<模型 id> --title=<标题> <正文>`，接着说 `agentapi send-message <对话 id> <正文>`（`~/.gemini/antigravity/bin/agentapi`，测试时 `PIGEON_AGY_AGENTAPI`）。`agentapi` 要环境变量 `ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN`，插件从 `~/.gemini/antigravity/daemon/hub_*.json`（测试时 `PIGEON_AGY_HOME`）读它本机服务的端口和令牌，进程不在了就算没开。状态和回复读它本机服务的 `GetAllCascadeTrajectories`、`GetCascadeTrajectorySteps`（令牌经 curl 的标准输入给）：不在跑了、发出之后有了 `PLANNER_RESPONSE`，就是回信。**这是它自己界面用的内部接口，不是公开的，Antigravity 升级可能会变。** 新开的对话不绑目录，要看的文件得写完整路径。它读工作区外的文件时会停下来等用户批准（那一步 `status` 是 `WAITING`、带 `requestedInteraction`）：插件把“在等你批准：…”写进任务的 `error`，对话在 `lofts` 里标 `state: "wait"`，Pigeon 不替你点。
- **Antigravity 命令行 `agy`**（2026-05 出的官方命令行，`~/.local/bin/agy`，测试时 `PIGEON_AGY_BIN`；和桌面应用共用登录，不用开应用）：装了就默认走它。新开对话跑 `agy -p= --input-format stream-json --output-format stream-json [--model <id>] [--mode accept-edits|auto|plan] --print-timeout <分钟>m`，在派活的目录里，正文从标准输入给一行 `{"event":"user","message":{"content":"…"}}`；接着已有对话加 `--conversation <id>`，目录用它原来的。输出一行一个事件：`step_update` 里有 `conversation_id`，`result` 里有 `conversation_id`、`status`（`SUCCESS` 才算回信）、`response`、`usage`；拿到 `result` 就停掉进程。要人批准的操作在这种模式下会跳过（soft-deny），说明在错误输出里，插件把它附在回信末尾；退出码照样是 0，所以只看 `status`。它的对话概况在 `~/.gemini/antigravity-cli/conversation_summaries.db`（测试时 `PIGEON_AGY_CLI_HOME`），插件从这里列出对话，标 `via: "cli"`；这些对话默认不显示在桌面应用里，桌面应用的对话标 `via: "app"`。给已有对话发时跟着它原来在哪。设置 `agents.antigravity.via`：`auto`（默认，装了 `agy` 就用它）、`cli`、`app`；`agents.antigravity.mode` 是命令行的 `--mode`；`agents.antigravity.cwd` 同 DSH 的。模型列表应用没开时用 `agy models` 读。`GET /api/agents/models` 的 `antigravity.cli` 是装没装 `agy`。
- **Antigravity 的模型**：`pigeon models antigravity [--json]` 读它本机服务的 `GetAvailableModels`，按它推荐的顺序列出来：同一系列的几档思考强度并成一个（`{ id: "gemini-4-neon", name, efforts: ["low","medium","high","xhigh"], tag }`），Orchestrator、GPT-OSS 这类不分档的单列；`default` 是它自己的默认（`defaultAgentModelId`，比如 `gemini-4-neon-high`，拆成 `{ model, effort }`）。读到就存一份在数据目录的 `models/antigravity.json`，Antigravity 没开时用这份。新开对话时系列 + 思考强度拼成它认的 id（`gemini-4-neon` + `high` → `gemini-4-neon-high`），这个系列没有的强度直接拒（退出码 64）。模型的选法：命令里的 `--model`/`--effort` > 接入页的“默认模型”（`devices.models["antigravity@local"]`）> 它自己的默认。老的 `flash_lite`、`flash`、`pro` 档位照样认，但 `flash_lite` 落到很旧的 gemini-3.5-flash-lite，不要用。
- `GET /api/agents/models`：应用跑 `pigeon models --json`，回 `{ "antigravity": { "updated", "live", "default": { "model", "effort" }, "models": [ … ] } }`。网页打开时读一次；刘海的派活面板直接读数据目录的 `models/antigravity.json`。
- **命令行**：`pigeon new --agent dsh|antigravity [--cwd <目录>] [--model …] [--effort …] [--sandbox …] --title … "<话>"`；`pigeon send --to <对话 id 或标题>` 认得出是它们的对话。`--agent` 认 `codex`、`dsh`、`deepseek`、`antigravity`、`agy`。
- **对话列表**：`lofts.json` 本机那台的 `sessions` 里加上它们最近的对话（`agent` 是 `deepseek` 或 `antigravity`）；有消息正在等它回的标 `state: "run"`。
- **设置**：`agents.deepseek` 和 `agents.antigravity`，接入页那一行的“设置”里改。`sandbox`（只 DSH：`read-only`、`workspace-write`，空串是它自己的默认）是没在命令里写 `--sandbox` 时用的权限；`cwd`（只 DSH）是在 Pigeon 应用里派活、没说目录时的工作目录，空串是主目录（Claude Code 派的活用它当前的目录，带 `PIGEON_SEND_ID` 环境变量的才算应用派的）；`timeoutMin` 是到点还没做完就停掉、记成没回音；0（默认）不限，等它做完。DSH 和 agy 是插件起的进程，停掉活也就停了，所以默认不限；不限时仍有 4 小时的上限，免得进程一直挂着。agy 的 `--print-timeout` 跟着它：0 传 `0`（agy 自己的默认也是不限），否则传剩下的分钟数。Antigravity 新开对话没写 `--model` 时，用 `devices.models["antigravity@local"].model`（接入页的“默认模型”）。
- **应用派活**：`POST /api/send` 的 `to.agent` 现在可以是 `deepseek` 或 `antigravity`（只能 `loft: "local"`），应用跑 `pigeon new --agent …` 或 `pigeon send`。`POST /api/open` 对它们是打开那个应用；Antigravity 命令行（`via: "cli"`）的对话在桌面应用里看不到（agy 和应用的对话分开存，官方还没打通），所以带上 `via: "cli"` 和 `cwd` 时，应用在“终端”里跑 `agy -r <id>`（先 cd 到那个目录，agy 的历史按目录分）。
- **全文**：发出去的正文（打码以后的样子）存在数据目录的 `bodies/<编号>.md`，回信照旧（DSH、Antigravity 存在 `answers/<编号>.md`，Codex 从对话记录里读），都只有自己能读。`pigeon read <编号> --json` 输出 `{ ok, band, state, body, answer, error, progress }`；应用的 `GET /api/notes/<编号>` 额外带 `--passive`，不会记为原指挥取回，任务详情和频道里按 Markdown 显示全文。这个改动以前发的消息没有 `body`。
- **过程**：接活的 agent 一步步做了什么。`pigeon trail <编号|run 的 id> --json` 输出 `{ ok, id, source, steps: [{ k: say|think|tool, text, s: run|ok|err, out? }], total, note?, state? }`，最多给最后 300 步；应用的 `GET /api/trail/<编号>` 就是跑它，频道里每件派活下面的“过程”和顶上的“现在”用它。从哪读：DSH、Antigravity 命令行由看护进程把输出另存在数据目录的 `trails/<编号>.jsonl`（只有自己能读，一件最多 4 MB，7 天后清掉）；本机 Codex 读它自己的对话记录里带着编号的那一轮；`pigeon run` 读 `runs/<id>.jsonl`。经 Antigravity 应用的、经中继站到别的电脑的读不到过程，`steps` 是空的，`note` 说为什么。这个改动以前派的 DSH、Antigravity 活没有过程。
- **在做什么**：经 agy 跑时，看护进程读它输出里 `state: "ACTIVE"` 的 `step_update`，把这一步写成一句话（“写 sfx/hit.wav（第 12 步）”），存进纸条的 `progress` 并随 `PigeonNote` 事件发给应用，最多三秒一次；做完清空。任务详情里显示成“正在：…”。

### 分派规则的建议

规则怎么判只有两处实现：网页（`web/src/core/route.js`，带逐条的过程，给试算用）和应用（给插件和原生刘海用）。两边跑同一份用例 `tests/fixtures/dispatch-cases.json`。

| 请求 | 说明 |
|---|---|
| `PUT /api/dispatch` | 网页在规则、额度、设备、指挥变了时发：`{ "text": "写给默认指挥的提示原文", "texts": { "claude@local": "…", "codex@local": "…" }, "low": 20, "quota": { "codex@local": 16 }, "alive": ["codex@local", "…"] }`。应用记在内存里，并写到数据目录的 `dispatch.json`（加 `updated`、`leads`、`lead`） |
| `POST /api/dispatch/suggest` | 请求体 `{ "text": "任务文字", "to": "codex@local" }`（`to` 可以不给）。回 `{ "rule": "r3", "suggested": "codex@local", "fb": false, "ask": true, "kind": "rule" }`；没有规则命中时 `rule`、`suggested` 是空串。给了 `to` 才有 `kind`：`rule`、`quota`、`override`、`lead` |

- 判法：从上到下，跳过关着的、没命中的、交给的那家不在 `alive` 里的；命中的那条如果 `quota[to] < low` 并且 `fb` 在 `alive` 里，就改派给 `fb`（`fb: true`）。规则读设置里的 `dispatch.rules`；还没收到过 `PUT /api/dispatch` 时 `alive` 当作不限、`quota` 当作没有。
- `ask`：规则写了问，或者 `suggested` 不在本机并且 `post.confirmRemote` 没关。
- `prompt-hint.mjs` 只给 Claude Code 插件指挥提示匹配的分派规则，结合可用性和额度缓存，按顺序最多给出两个不同目标。没有命中时不追加规则。
- MCP 的 `instructions` 只交代身份和调用顺序。`pigeon_whoami` 返回当前身份和指挥列表。`pigeon_rules({prompt})` 按此轮文字查询，`full:true` 或不传 prompt 取完整规则。`pigeon_agents({agent})` 查询可用性和交接说明，可传 `deliverable`（`concept`、`image`、`review`、`code`）按交付物取建议，后者只返回发起方，不拼入任务正文。
- 插件发消息时调 `/api/dispatch/suggest` 拿 `kind` 填 `why.kind`；应用没开就填 `lead`。

### magpie

应用只读本机 Magpie。端口优先取 `MAGPIE_PORT`，再看本机 Magpie 设置，最后使用 3425。不带凭据。设置 `integrations.magpie.enabled` 只有明确的布尔 `false` 才会关闭，旧配置沿用开启状态。关闭时下列三项请求均返回 403，网页清除已有快照。不影响独立的 Antigravity 用量接口。

| 请求 | 转到 | 说明 |
|---|---|---|
| `GET /api/magpie/hello` | `/api/hello` | 只留 `name`、`version` |
| `GET /api/magpie/quotas` | `/v1/magpie/quotas?kept=1` | `{ "data": [卡…] }`。仅保留允许字段并遮盖账号，不主动请求供应商刷新 |
| `GET /api/magpie/models` | `/v1/models` | `{ "data": [ { "id", "context_window", "reasoning_levels" } ] }` |

### 让原生刘海打开

| 请求 | 说明 |
|---|---|
| `POST /api/notch` | 请求体 `{ "state": "idle" \| "overview" \| "queue" \| "reply" \| "compose", "target": "codex@local", "session": "", "band": "", "demo": false }`。网页上的"派活""给它发消息"、设置里的演示按钮都调它。`demo: true` 时刘海用内置的示例内容演示这个状态，不动真数据。`state` 不对回 `400`；否则回 `{ "ok": true }`（先回，再让刘海动） |

### 检测

`GET /api/detect` 多一家 `deepseek`，结构不变。

### 谁能调本机服务

本机服务只监听 `127.0.0.1`，但浏览器里别的网站的页面也能往这个地址发请求。所以除了原来查 `Host`，现在还查 `Origin`：

- 请求带了 `Origin`，并且不是 `http://127.0.0.1:<端口>`、`http://localhost:<端口>`、`http://[::1]:<端口>` 之一，一律回 `403`，所有接口都一样（包括 `/ev` 和 `/events`）。
- 不带 `Origin` 的照常：命令行、插件的 hook 脚本（curl）、应用自己窗口里同源的读请求。
- 不再回 `Access-Control-Allow-Origin`。以前给 `file://` 打开的页面开过 `*`，现在页面只从本服务加载，用不着了。

不这样的话，你开着的任何一个网页都能读到等你确认的原文、替你点放行、以你的名义派活、改设置。

### 桌面与全局快捷键（`perch` / `GET/POST /api/autostart`）

- `perch.notch` 为布尔值，决定是否在屏幕顶部显示原生刘海面板（默认 `true`）。
- `perch.expandedWidth` 控制面板展开宽度。`compact` 为 360 点，`standard` 或未指定时刘海为 440 点、菜单栏为 400 点。收起宽度保持原样。
- 网页外观偏好 `stageStroke` 控制线条纹理，与路径形状 `lines` 分开保存。默认 `auto` 按状态显示，还可选择 `dashed`、`solid` 或 `dotted`。线路展示与实际发送权限分开，普通 MCP 发件人仍由服务端检查。
- `perch.light`：刘海的灯效。`"bars"` 下沿分段的横条，每个本机 agent 一段（默认）；`"aurora"` 一圈流动的渐变光；`"pixel"` 一圈像素块拼的光，一格一格地走；`"off"` 不要。
- `perch.lightWhen`：灯效什么时候亮。`"always"` 一直亮，都闲着时压暗、不动（默认）；`"active"` 只在有 agent 在干活、出错或有事等你时亮。
- `perch.ears`：收起时刘海两侧长不长。`"full"` 左边在干活的 agent、右边等你 / 回信 / 在路上的数量（默认）；`"urgent"` 只在有事等你或全部暂停时才长；`"off"` 不长。展开后两侧总是画全。
- `perch.shape`：外形。`"auto"` 有刘海就贴着刘海，开孔比 110 点窄（屏幕里的小圆孔）就用灵动岛，没有开孔的屏幕在上沿正中画一小段（默认）；`"notch"` 总是贴着上沿；`"island"` 总是悬在菜单栏里的胶囊。
- `perch.bars`：横条，灯效里显示哪些 agent、按什么顺序，每个 agent 在刘海里用什么颜色。有序数组，例如 `[{ "a": "codex", "on": true }, { "a": "claude", "on": true, "c": "#ff7eb6" }, { "a": "deepseek", "on": false }]`：
  - `a`：`claude`、`codex`、`cursor`、`deepseek`、`antigravity`。`on`：只有写 `false` 才算关，缺了或写成别的都算开。`c`：`#rrggbb`，可省，读进来统一小写，写错当没写。
  - 读的时候规整：不是数组当空的；一项不是对象、`a` 不认识、`a` 重复（留第一次出现的）就丢掉；没写到的 agent 按默认顺序（上面那个顺序）、开、默认色接在后面。所以整项没写就是默认：全部显示、默认顺序、身份色。设置页“恢复默认”是把这一项删掉；改过时写的是规整后完整的五项。
  - “显示哪些”和顺序管灯效：分段横条有哪几段、什么顺序；流光、像素流光取哪些颜色、什么顺序。颜色管刘海里这个 agent 出现的地方：横条、流光、两侧在干活的圆点、横条上飞的鸽子。两侧的圆点按同一个顺序排，但不因为关掉而不画。指挥台、频道、展开后面板里的头像等别处的颜色不变。
  - 关掉的 agent 在等你或出错时：分段横条里它那段照样露出来；流光的红色和“流得快”照全部 agent 和等你的件数算，不看开关；右边等你的数字不受影响。鸽子只在画出来的两段之间飞，关掉的那段没有位置就不飞。
- 这五项没写过或写了不认识的值都用默认（`mac/Sources/Pigeon/NotchBridge.swift` 的 `appearance`，`perch.bars` 由 `mac/Notch` 的 `NotchBar.list(from:)` 规整；网页是 `web/src/core/notch.js` 的 `notchLook`、`barList`，DeepSeek 在网页里叫 `dsh`，由 `web/src/backend/adapt.js` 的 `barsFromWire`、`barsToWire` 换）。两边画法的规矩是同一套：原生在 `mac/Notch` 的 `NotchGeometry`、`EarLayout`、`LightLogic`、`NotchAppearance`（`color(of:)`、`sorted`、`lit(_:keepUrgent:)`），网页的预览和演示在 `web/src/core/notch.js`（`barColor`、`sortAgents`、`litAgents`），改一边要改另一边。
- `perch.hotkey`：布尔值，是否开启全局快速派活热键（默认 `true`）。
- `perch.hotkeySpec`：字符串，全局热键规格（默认 `"opt+space"`，支持 `ctrl` / `opt` / `shift` / `cmd` 搭配字母、数字、`space` / `return` / `tab` / `f1`–`f12`）。

### 统一 Pigeon MCP 与配置接口（旧接口）

| 请求 | 说明 |
|---|---|
| `GET /api/mcp` | 返回包装脚本路径 `<入口目录>/pigeon-mcp`、`mcp.mjs` 路径、`nodeOk`，以及 `clients`（`codex`、`antigravity`、`cursor`）各自的 `{ installed, configPath, detail }` |
| `POST /api/mcp` | 请求体 `{ "client": "codex" \| "antigravity" \| "cursor", "enable": true \| false }`。现在等于添加、移除那一家（`pigeon agents add|remove`，只加只删那一项、记台账）。成功回 `200` 和上面的状态，广播 `{"type":"mcp",…}` 和 `{"type":"agents"}`；参数非法、配置读不懂回 `400`。网页已经不用它，留给老的命令行和脚本 |

### 接入 agent（0.6 起）

接入页不再固定列出几家加开关，而是“添加”：每家一份描述（插件的 `plugin/scripts/lib/catalog.mjs`：名字、颜色、怎么检测、命令行和桌面端各自的配置文件、格式、容器键、能不能接活），改配置、记台账、迁移都在插件里（`plugin/scripts/lib/connect.mjs`），应用只是调命令行：

| 请求 | 命令行 | 说明 |
|---|---|---|
| `GET /api/agents` | `pigeon agents list --json` | `{ wrapper, wrapperOk, lead, leads, agents: [...], custom: [...], other, unknownSeen }`。`agents` 每家：描述里的字段（`id`、`name`、`short`、`color`、`letter`、`blurb`、`receive`、`places`）加 `detected`、`detectedBy`、`added`（设置里的 `agents.<id>.added`）、`prefs`（`{ send, read }`）、`seen`（`mcp-seen.json` 里它那一条）、`status`（每个位置：`{ kind, file, fileExists, present, ours, identity, old, error? }`，`old` 是没有 `--place` 的旧写法）。`custom` 是“别的客户端”里自己起名的，带 `snippets` |
| `POST /api/agents/plan` | `pigeon agents plan <id> [--places a,b] [--name 名字] --json` | 不写，只算：`{ ok, agent, name, preview, files: [{ place, label, file, kind, before, after, exists, already, same, restart }], manual: [{ id, label, how, commands, json?, toml?, command? }] }`。`agent` 是 `other` 时按 `name` 起 `x-<名字>`，`files` 为空 |
| `POST /api/agents/add` | `pigeon agents add <id> [--places] [--send] [--read] [--name] --json` | 配置 MCP 时由应用准备入口脚本，再逐个位置只加那一项、记台账。只选 ACP 时不写 MCP 配置或脚本，最后在设置里记 `agents.<id>.added = { at, places, by }`、`agents.<id>.mcp`。回 `{ ok, agent, results: [{ place, file, ok, changed, change, error? }], manual }`，广播 `{"type":"agents"}` |
| `POST /api/agents/remove` | `pigeon agents remove <id> [--places] --json` | 只去掉 Pigeon 加的那一项（加的时候是 Pigeon 新建的容器、文件也一并去掉，原来是空白文件就写回那几个空白），指定位置时保留其他已添加的位置，全部移除才将 `added` 置 `null` |
| `POST /api/agents/test` | `pigeon agents test <id> --json` | 经入口脚本自己当一回 MCP 客户端握手：`{ ok, server, tools, who, seen, error? }`。“试一下”自己的握手不记进 `mcp-seen.json` |

请求体都是 `{ agent, places?, name?, send?, read? }`。`places` 必须为位置名数组，例如 `["acp"]`，传字符串返回 400。`agent` 只收小写字母、数字、连字符；`places` 里不能有逗号、不能以 `-` 开头。退出码 0 → `200`，64 → `400`，别的非 0 → `409`（照样回 JSON，里面有 `error`），命令没回 JSON → `500`。

要加的那一项（JSON 文件是 `<容器>.pigeon`，Codex 是 `[mcp_servers.pigeon]` 表）：

```json
{ "command": "/Users/<你>/.config/pigeon/pigeon-mcp", "args": ["--client", "cursor", "--place", "config"] }
```

VS Code 的多一个 `"type": "stdio"`。改的规矩（`plugin/scripts/lib/cfgedit.mjs`）：按文字改，只动这一项和它旁边那个逗号；缩进、换行（`\n` / `\r\n`）照原文件；注释、键的顺序、别的服务原样；已有 `pigeon` 就原位换值；是链接就改它指向的文件，权限照旧。读不懂的（坏 JSON、容器不是对象、重复的键、TOML 里用别的写法写了 pigeon）不改，回错。

每个配置位置的 `present` 表示有同名项，`configured` 表示入口可执行、已启用且 `--client` 和 `--place` 正确。客户端上次握手另见 `seen`。MiniMax 的 `receive` 为 `text`，`places` 为空，`login` 只取 `ok`、`loggedOut`、`expired`、`unknown`，不输出账号、密钥和命令原文。

几个位置：

| 一家 | 位置 | 文件 |
|---|---|---|
| Claude | `plugin`（手动：装插件） / `desktop` | `~/Library/Application Support/Claude/claude_desktop_config.json` 的 `mcpServers` |
| Codex | `config`（应用和命令行共用） | `$CODEX_HOME/config.toml` |
| DeepSeek Harness | `mcp`（手动，可选） | Pigeon 派给它的活启动时自动带上 Pigeon MCP（`--patch`），不用加。这一项只管你自己在它桌面应用里开的对话：配置文件位置没有公开说明，给命令自己加 |
| Antigravity | `config` | `~/.gemini/config/mcp_config.json` 的 `mcpServers` |
| Cursor | `config` | `~/.cursor/mcp.json` 的 `mcpServers` |
| Gemini CLI | `config` | `~/.gemini/settings.json` 的 `mcpServers` |
| Windsurf | `config` | `~/.codeium/windsurf/mcp_config.json` 的 `mcpServers` |
| GitHub Copilot (VS Code) | `config` | `~/Library/Application Support/Code/User/mcp.json` 的 `servers` |
| Cline | `config` | `~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json` 的 `mcpServers` |

### 本机 Claude Code 接收位置

`GET /api/agents` 的 Claude 条目使用 `receive: "claude-code"`。`claudeCode` 只返回 `enabled`、`available`、`source`（`cli`、`desktop` 或空串）和 `login`（`ok`、`loggedOut`、`unknown`）。`agents/add`、`agents/remove`、`agents/test` 使用 `{"agent":"claude","places":["cli"]}`。单独开启收件不写 MCP 配置，不设置指挥，也不授予读取权限。

接收必须显式开启，检测到可信安装并通过 `auth status --json`。派发前再次核实，通过 `-p` 和标准输入发单轮文字，在临时空目录运行，禁用工具、用户插件、MCP 和会话持久化。无独立 CLI 时可识别部分 Mac 桌面版附带的程序，但桌面应用是否打开不代表 CLI 已登录。禁止通过已有对话、其他供应商、窗口操作等方式代发。

登录仅允许主窗口自身的本机来源与主框架通过 `pigeonClaudeLogin` 原生消息发起。用户在原生确认框中同意，且 CLI 已启用、明确未登录时，调用该程序的 `auth login --claudeai`。授权页面由 CLI 自己打开，登录输出不回传页面，完成后重新检测。不开放登录 HTTP 接口。

### 本机 ACP 接收位置

- `receive: "acp"` 的四家都提供手动位置 `acp`。Cursor、Gemini CLI、GitHub Copilot 另有上表的 MCP 位置 `config`（省略位置默认只选它），OpenCode 只有 `acp`。添加位置取并集。`agents.<id>.added.places` 包含 `acp` 才开启接收。单独添加或移除该位置不改 MCP 配置。
- `GET /api/agents` 和 `pigeon agents <id> --json` 提供 `acp: { enabled, available, command }`，分别表示已启用、找到可执行文件、固定启动命令。命令由 `plugin/scripts/lib/acp-agents.mjs` 定义，依次为 `cursor-agent acp`、`gemini --acp`、`copilot --acp --stdio`、`opencode acp`。不接受请求指定程序或参数。`pigeon_agents` 的顶层 `available` 还要求接收已启用、该 agent 未停用。
- `POST /api/agents/test` 传 `{"agent":"cursor","places":["acp"]}`，对应 `pigeon agents test cursor --places acp`。只做 [ACP 初始化](https://agentclientprotocol.com/protocol/v1/initialization)，不验证登录，不发提示。OpenCode 默认走此自测。
- 派活用 `pigeon_new`（必填 `title`、`message`，另传 `agent` 和本机 `cwd`）或 CLI `new`。stdio JSON-RPC 依次调用 `initialize`（版本 1，`clientCapabilities: {}`）、`session/new`（`mcpServers: []`）、`session/prompt`。收集当前会话的公开文本片段，不提供续聊、文件或终端代理。拒绝 `session/request_permission`，CLI 自身原有权限仍有效。

### 接入设置

设置里新加的字段：

- `agents.<id>.added`：`{ at, places: [...], by: "app" | "cli" | "migrated" }`，`null` 或没有是没添加。`<id>` 是描述里的 id（DeepSeek Harness 是 `deepseek`），自己接的是 `x-<名字>`，还多 `name`、`custom: true`。
- `agents.deepseek.attachMcp`：Pigeon 起 DeepSeek Harness 时带不带 Pigeon MCP（`--patch`），默认带；只有明确写 `false` 才不带。和 `agents.deepseek` 下别的运行设置放在一起。
- `agents.<id>.mcp`：`{ send: "ask" | "yes" | "no", read: "off" | "masked" }`，默认 `ask`、`off`。`send` 是它不是指挥时经 MCP 往外派活：`ask` 先排进等你的一队（`relay`），`yes` 直接派，`no` 拒绝；往别的电脑发照样先问你。`read` 是能不能用 `pigeon_conversation` 读别家的对话。
- `connect.v`：`1` 表示 0.5.0 及以前的“开关”已经迁移过。第一次读 agent 列表时，把检测到的 Claude Code、Codex、DeepSeek Harness、Antigravity 和配置里已经有 `pigeon` 的几家记成已添加（`by: "migrated"`），`devices.off` 这些原来的设置不动；迁移只做一次，之后移除的不会又冒出来。
- `lead.agent` 可以是任何一家已添加、能发出的（配置里那一项在）的 agent，比如 `gemini`。

### Pigeon 改过的文件

每一次改别的应用的文件（添加、移除 agent，开关 Codex 事件回调，默认目录迁移时改路径，还原）都先存原文、再记一笔，放在数据目录的 `changes/`，不在别人的目录里留备份：

```json
{ "v": 1, "id": "20261204-211123-f8112c", "at": 1796389883796, "file": "~/.cursor/mcp.json", "real": "/Users/you/.cursor/mcp.json",
  "by": "app", "agent": "cursor", "place": "config", "why": "添加 Cursor：……", "op": "add", "effect": "add",
  "kind": "json", "container": ["mcpServers"], "name": "pigeon", "value": { "command": "…", "args": ["…"] },
  "created": { "file": false, "container": false, "levels": 0 },
  "before": { "exists": true, "sha": "…", "size": 120, "mode": 384 }, "after": { "exists": true, "sha": "…", "size": 260 },
  "restoredBy": "20261204-211142-665a2e", "restoredAt": 1796389902000 }
```

`op`：`add`、`remove`、`restore`、`migrate`（默认目录从 `~/.pigeon` 迁走时，或者 `pigeon data fix-paths`，把这一项里入口脚本的路径换成新位置的）、`legacy`（0.5.0 之前的 `.pigeon-bak`，第一次用台账时挪进来，原文件旁边的删掉）。`effect` 是这一笔对 Pigeon 那一项做了什么（`add` / `remove` / `edit`），还原时据此只撤那一项；`edit` 的多一个 `prevValue`（改之前的值），只撤那一项时是把 `value` 里的那个字符串换回 `prevValue`（现在的值已经不是 Pigeon 写的那个就不动）。`kind`：`json`、`toml`、`hooks`（应用写的 Codex 事件回调，`value.script` 是转发脚本路径）、`legacy`。最多留 300 笔。

| 请求 | 命令行 | 说明 |
|---|---|---|
| `GET /api/changes` | `pigeon changes list --json` | `{ ok, changes: [...] }`，新的在前，每笔多一个 `now`：`same` 文件和改完时一样、`changed` 后来又改过、`gone` 文件不在了、`unknown` 旧备份 |
| `GET /api/changes/<id>` | `pigeon changes show <id> --json` | 这一笔加 `beforeText`、`afterText`、`currentText`（不存在是 `null`） |
| `POST /api/changes/<id>/restore` | `pigeon changes restore <id> [--force] --json` | 请求体 `{ force? }`。`now` 是 `same`：整份换回改之前（逐字节，原来没有的文件删掉）；`changed`：只撤 Pigeon 那一项，后来的改动留着；Pigeon 那一项已经不在：不改；旧备份、文件不在了、不知道怎么只撤那一项：要 `force` 才整份换回，不然回 `409` 和 `needForce: true`。回 `{ ok, how: "whole" \| "surgical" \| "nothing", note, entry }`，还原本身也记一笔，广播 `{"type":"agents"}` |

`<id>` 只收 `yyyymmdd-hhmmss-六位十六进制`。还原了一笔“添加”或“移除”后，设置里的 `added.places` 跟着文件现在的样子变。

### 统一 MCP 服务（`pigeon mcp`）

stdio JSON-RPC 2.0，协议版本认 `2025-06-18`、`2025-03-26`、`2024-11-05`。能力：`tools`、`resources`（`subscribe: true`）、`prompts`。

- MCP 接入配置使用 `--client <id> --place <位置>`。只凭握手自报的身份不能免确认。认不出的客户端记为 `unknown`。指挥和免确认权限按应用设置判断，不从 `dispatch.json` 恢复权限。
- `instructions`：Pigeon 是什么、你是谁、现在谁是指挥、你能不能直接派活、什么时候该派、怎么派，后面接分派规则原文（`dispatch.json` 的 `text`）和能接活的对象。
- 共 12 个工具，分别为 `pigeon_whoami`、`pigeon_verify`、`pigeon_agents`、`pigeon_rules`、`pigeon_lofts`、`pigeon_new`、`pigeon_send`、`pigeon_wait`、`pigeon_read`、`pigeon_conversation`、`pigeon_log`、`pigeon_models`。`pigeon_new`、`pigeon_send` 在这一家 `send` 是 `no` 时回错。`pigeon_wait`（和带 `wait` 的 `pigeon_new`、`pigeon_send`）收到请求里的 `_meta.progressToken` 时每 10 秒发一次 `notifications/progress`（`progress` 是已等的秒数，`message` 是任务现在的状态）。
- `pigeon_read { band }` 支持 `b-…` 和 `pg-…`。后者限已配置、未停用、非探测的指挥或原发件 agent。`pigeon_wait { band }` 只接收 `b-…`。
- `pigeon_conversation { id, agent?, limit? }`：读这台 Mac 上 Codex、Claude Code、DeepSeek Harness 的一个对话（Antigravity 读不了）。`read` 不是 `masked` 时回错。只给最近 `limit`（默认 20、最多 50）条用户的话和回答，不含工具调用和输出，每条最多 2000 字；先按 `secrets.mjs` 的规则打码，再把 `api_key=…`、`token: …`、`password=…` 这类“名字像密钥、后面一长串”的值打掉。每次读记进 `reads.jsonl`。
- 资源：`pigeon://rules`、`pigeon://lofts`。订阅 `pigeon://rules` 后 `dispatch.json` 变了发 `notifications/resources/updated`。
- prompts：`delegate { task, agent? }`（把这件事交给别的 agent）、`status`（看看别的 agent 在干什么）、`rules { text }`（这件事该交给谁）。

没做：应用的本机服务直接给一个 HTTP 的 MCP 端点（给只支持远程 MCP 的客户端）。方案见 `docs/TODO.md`。

### 首单验证

1. 用户明确发起后，已配置的本机指挥在同一 MCP 服务连接先调用 `pigeon_whoami`，确认 `youAreLead`，再调用 `pigeon_verify {"agent":"cursor"}`。目标必须是另一家已添加且启用的本机接收方，Antigravity 要走 `agy`。CLI 路径用带真实会话编号的指挥执行 `whoami --json` 和 `verify --agent codex --wait`。页面只生成提示。
2. 验证是带 `verification` 的 `new` 消息。看护进程为接收方创建独立临时目录，发送随机口令提示。一条验证任务可能消耗额度，实际模型调用次数取决于接收方。执行限时 3 分钟。验证不留普通重发用的派活原文，不自动重发。
3. 用返回的 `band` 在原连接调用 `pigeon_wait`，已回信也可用 `pigeon_read`。CLI 回原会话 `wait` 或 `read`。仅原指挥、原渠道和位置、相同连接标记或会话编号的指纹一致时，才记录 `verification.retrieved`，按去掉首尾空白的回信核对口令指纹，写 `verification.matched`。探测、被动查看和重发不计。连接标记仅用于区别入口。重连后可读旧结果，要验证新连接需用户另发一单。
4. 匹配成功后，`agents.<指挥>.lastVerified` 保存最近成功的 `{ agent, via, place, started, at }`。清单结合设置和任务记录判断所选两端的结果，核对指挥入口（CLI 或 MCP）、位置和接收方。补接、移除或还原位置会更新 `added.changedAt`，早于该时间的验证不能用于新配置。验证与人工验收分开。

### 界面语言（`GET /api/lang`）

回 `{ "setting": "system", "system": "en", "lang": "en" }`：`setting` 是设置里的 `language`（规整过），`system` 是应用照 macOS 的语言列表挑出来的那种，`lang` 是现在实际用的。网页在设置是“跟随系统”时用 `system`（WKWebView 里 `navigator.languages` 不一定是系统的列表）。词表是网页目录里的 `i18n/<语言>.json`，`GET /i18n/en.json` 这样读，原生也读这三份。

应用接口回给页面的错误（`error` 字段）和清单的说明（`GET /api/data` 的 `title`、`what`、`detail`）按当前语言写；结构不变。

### 只起本机服务

环境变量 `PIGEON_HEADLESS=1` 时应用只起本机服务，不开窗口、菜单栏和刘海。给自动测试用：`node --test tests/e2e` 用它把应用和命令行串起来跑（要先 `cd mac && swift build`）。

### 给自动检查存图

环境变量 `PIGEON_SNAPSHOT_DIR=<目录>` 时，应用启动后（等 `PIGEON_SNAPSHOT_DELAY` 秒，没设时 5 秒）把主窗口的四页和刘海的五种状态各存一张 PNG 到这个目录，然后退出。图是应用自己的窗口画出来的（`mac/Sources/Pigeon/App.swift`），用来在没人操作时看界面画得对不对。它和 `PIGEON_HEADLESS` 不是一回事：存图需要真的开窗口。

### 数据：列清单、清理并退出（设置 → 数据）

让用户把机器退回到没装过 Pigeon 的样子。网页在 `web/src/views/datapanel.js`，应用在 `mac/Sources/Pigeon/DataReset.swift`，命令行在 `plugin/scripts/lib/reset.mjs`（`pigeon data`）。三处是同一张清单，改一边要改另一边。

| 请求 | 说明 |
|---|---|
| `GET /api/data` | 返回清单 `{ home, testHome, packaged, busy, items: [...] }`。`testHome` 为真表示 HOME 不是这个用户真的主目录（测试），这时登录项、偏好、网页数据只列不动；`busy` 是还在进行的活（没结束的消息加占着槽位的 `pigeon run`） |
| `POST /api/data/reset` | 请求体必须带 `{ "confirm": "reset" }`，否则回 `400`。可选 `claudePlugin: true`（用 Claude Code 的官方命令 `claude plugin uninstall pigeon@pigeon`、`claude plugin marketplace remove pigeon` 卸插件）、`devLeftover: true`（连源码直接运行留下的 `~/Library/WebKit/Pigeon`、`~/Library/Caches/Pigeon` 一起删）。先回 `200` 和 `{ ok, quitting: true, results: [{ id, ok, detail }] }`，再退出应用；退出后一个小脚本再删一遍（退出时会写回窗口位置、设置）。别的应用的配置里有一处没能去掉（写法不认得、文件坏了、写不进去）时整个停下：什么都不删、不退出，回 `quitting: false`，`results` 里多一条 `id: "stopped"` 说明原因 |

`items` 里每一项：`{ id, group, title, what, paths, action, exists, size?, count?, detail, optional, on, commands? }`。

- `group`：`ours` Pigeon 自己的文件、`others` 别的应用的配置里 Pigeon 加的、`system` 登记在系统里的、`keep` 不会动的、`manual` 要你自己处理的。
- `action`：`delete` 删掉、`strip` 只去掉我们加的那一段、`unregister` 取消（登录项）、`auto` 退出就放开（快捷键）、`keep` 不会动、`manual` 应用做不了。
- `exists` 为假的是“没有”，清理时跳过。`optional` 的要勾上（`on` 是默认勾不勾）才处理。

清单里的固定几样（都从 HOME 推出来，不拼接别的路径；只删 HOME 里面的东西）：

| id | 路径 | 处理 |
|---|---|---|
| `data` | 默认目录 `~/.config/pigeon/`（或 `$XDG_CONFIG_HOME/pigeon/`）：数据、入口脚本、DSH 的补丁文件 | 删掉。`XDG_CONFIG_HOME` 把它指到 HOME 外面时只删里面 Pigeon 自己的那几样，目录空了再删目录 |
| `data-legacy` | 旧默认目录 `~/.pigeon/`，里面还有数据、真的入口脚本或者 `.pigeon-data` 时才有（没迁走，或者新旧两边都有东西） | 整个删掉 |
| `legacy-entry` | 迁走以后留在 `~/.pigeon/` 里的转发脚本（`pigeon-mcp`、`codex-hook.sh`）和 `.pigeon-moved` | 删掉这几个；目录空了再删目录。`~/.pigeon` 里只有不认得的东西时不当成 Pigeon 的，不列也不动 |
| `data-custom` | `storage.dataDir` 或 `PIGEON_HOME` 指着默认目录以外的地方时才有 | 带 `.pigeon-data` 标记才动手，只删清单里 Pigeon 自己的文件和子目录，不整个删目录；没有标记的列成 `manual` |
| `settings` | `~/Library/Application Support/Pigeon/`（设置、`usage.json`） | 删掉 |
| `changes` | 数据目录的 `changes/`（台账） | 跟着数据目录删；列出来是让你先去“改过的文件”里还原 |
| `backups` | 描述里每个配置文件旁边还没挪进台账的旧 `*.pigeon-bak` | 删掉 |
| `mcp-<id>`（几个位置的是 `mcp-<id>-<位置>`） | 描述里每个配置文件里 Pigeon 加的那一项；Codex、Antigravity、Cursor 一直列着，别的有了才列（插件的 `pigeon agents footprint`） | 只去掉那一项（`pigeon agents remove --all --keep-added --drop-shell`，和“移除”同一套）；去掉后只剩空壳（空 TOML、`{}`、只剩一个空容器）就删文件。没有 node 时退回应用里只认三家的老办法 |
| `codex-hooks` | `~/.codex/hooks.json` 里指向入口目录、新默认目录或旧默认目录 `~/.pigeon` 里那份 `codex-hook.sh` 的条目 | 只去掉这几条；去掉后只剩 `{}` 就删文件 |
| `login` | 登录项（`SMAppService.mainApp`） | 取消 |
| `prefs` | `~/Library/Preferences/dev.polang.pigeon.plist` | 删掉（真主目录时还 `defaults delete`） |
| `webdata` | `~/Library/WebKit/dev.polang.pigeon`、`Caches/…`、`HTTPStorages/…`、`Saved Application State/….savedState` | 删掉（真主目录时先清 `WKWebsiteDataStore`） |
| `hotkey` | 全局快捷键 | 退出就放开 |
| `images` | 派活生成、复制进项目的图（从 `runs/*.meta.json` 的 `copied` 找出目录；没有 `copied` 字段的旧记录按 `files` 算） | 不会动。Pigeon 自己留的那份在数据目录的 `outputs/` 里，跟着 `data` / `data-custom` 清（`outputs` 在自定义目录可删的清单里） |
| `claude-plugin` | Claude Code 里装的插件 | 应用从不写 `~/.claude`；给两条命令，找得到 `claude` 命令行时可以勾上代跑 |
| `notify` / `threads` / `app` | 通知授权、在 Codex 等应用里开的对话（含中继站对话）、应用本身 | 要你自己处理 |

Antigravity、Cursor 的配置去掉 pigeon 后只剩空的 `mcpServers` 时删文件。清理前先停掉还在跑的 Pigeon 后台进程（`running/` 里和没结束的消息 `track.watcher` / `track.asker` 记的进程，只停命令行里有 `pigeon.mjs` 的）。

命令行：`pigeon data [--json]` 列清单；`pigeon data --reset --yes [--claude-plugin] [--dev-leftover]` 清理。应用开着时交给应用（应用清完退出）；应用开着但没有这个接口（旧版）时不清，请先退出应用；应用打不开时命令行自己清，登录项取消不了，会说去哪里处理。`storage.dataDir` 或 `PIGEON_HOME` 指着默认目录以外的地方时，那个目录要通过路径校验、带 `.pigeon-data` 标记才清，而且只删里面 Pigeon 自己的那几样。`pigeon data --reset` 开头不做默认目录的自动迁移（马上要清掉，不先去改别的应用的配置）：还没迁走的 `~/.pigeon` 按 `data-legacy` 整个删。

### 新装检查（`GET /api/setup`）补充的字段

接入页最上面的连接检查清单读它。原有的 `version`、`node`、`claudePlugin`、`codexHooks`、`marketplacePath`、`pigeonScript`、`localSessions` 不变，新加：

- `node.hint`：没找到 node 时给人看的一句“去哪装”，找到时是空串。
- `marketplaceTransient`：应用是从 dmg 里直接打开、或没拖进“应用程序”被系统挪到临时位置（AppTranslocation）打开的。这时 `marketplacePath` 是空串（那个路径推出 dmg 就没了，装进 Claude Code 的插件会失效），页面应提示先把应用拖进“应用程序”。
- `appPath`：应用所在路径；没打包（`swift run`、测试）时是空串。
- `hotkey`：`{ enabled, registered, spec, error }`，全局快捷键注册上没有。`registered` 为假、`error` 不是 0（比如 `-9878`）是注册失败。注意：别的应用用普通方式占着同一组合键时注册照样成功（实测），这种撞键发现不了。
- `node.manager`：node 是谁装的，页面按它给升级命令：`brew`、`nvm`、`fnm`、`volta`，看不出来是空串（按路径和它指向的真实文件判断）。`node -v` 的结果按真实文件和修改时间缓存，升级以后再读就是新版本。
- `codex`：`{ found, bin, loggedIn, via }`，Codex 能不能用、登没登录。`found` 是找到了 `codex` 命令（找法和插件的 `codexBin` 一样：`PIGEON_CODEX_BIN`、ChatGPT 应用里自带的、`Codex.app` 里的、Homebrew 和 `~/.local/bin`，最后是 PATH），`bin` 是它的路径。`loggedIn` 照插件的 `codexLoggedIn`：有 `OPENAI_API_KEY` 或 `CODEX_HOME`（默认 `~/.codex`）下有 `auth.json` 就是 `true`；都没有时跑一次 `codex login status`（最多等 8 秒），说 “Not logged in” 是 `false`，正常退出是 `true`，跑不起来或超时是 `null`（说不准）。`via` 是怎么知道的：`apiKey`、`authFile`、`cli`，说不准时是空串。和 `node -v` 一样在本机服务的队列外跑，不卡别的请求。

接入页最上面的连接检查（`web/src/core/setup.js`）把这些分成两类：

- **必须的**包括支持 zstd 的 Node.js 22.15+、所选本机指挥、另一家本机接收方和这对入口的首单验证。Claude Code 当指挥才检查插件 hook。Codex 接收才检查安装和登录（未知不拦）。MiniMax 接收时未登录或已过期要先登录。
- **可选的**（不算）：Codex 事件回调（`codexHooks`）、别的 agent 经 MCP 接进来、本机已有对话（`localSessions`）。

还差几步时，网页打开先到接入页（读不到 `/api/setup` 时照旧到指挥台；用户自己换过页以后不再跳），侧栏“接入”旁边挂一个小红点；指挥台在没装 Node 或太旧时顶上有一条提示。“重新检查”重读 `/api/setup` 和 `/api/detect`；第一次收到 Claude Code 的 hook、或者还差几步时窗口重新拿到焦点，页面也会自己重读一次。
