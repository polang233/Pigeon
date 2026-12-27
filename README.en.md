<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon icon">
</p>

<h1 align="center">Pigeon</h1>

<p align="center">
  Bring your coding agents together on macOS and Windows (preview).<br>
  Give Claude Code, Codex and Antigravity a shared task timeline.
</p>

<p align="center">
  <a href="https://pigeonai.dev/en/"><b>Website</b></a>
  ·
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>Download for macOS</b></a>
  ·
  <a href="docs/WINDOWS.md">Windows guide (Chinese)</a>
  ·
  <a href="#install">Install</a>
  ·
  <a href="docs/GUIDE.md">Guide (Chinese)</a>
  ·
  <a href="CHANGELOG.md">Changelog</a>
  ·
  <a href="README.md">中文</a>
</p>

<p align="center">
  <a href="https://github.com/polang233/pigeon/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/polang233/pigeon?color=e3262a"></a>
  <img alt="macOS 14+" src="https://img.shields.io/badge/macOS-14%2B-242426">
  <a href="#install"><img alt="Node.js 22.15+" src="https://img.shields.io/badge/Node.js-22.15%2B-35734e?logo=nodedotjs&logoColor=white"></a>
  <a href="https://github.com/polang233/Pigeon/releases"><img alt="GitHub release downloads, including repeat downloads" src="https://img.shields.io/github/downloads/polang233/Pigeon/total?label=Downloads&color=167a68"></a>
  <a href="https://github.com/polang233/Pigeon"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/polang233/Pigeon?style=flat&label=Stars&color=5262a6"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-347d39"></a>
</p>

Keep talking to Claude Code or Codex as usual, and ask for another agent when you need one. The overview shows assignments, replies and approvals across projects. Select a task to see who took each step and which replies are still pending.

<p align="center">
  <img src="docs/images/stage.en.png" width="960" alt="Claude Code and Codex lead work across Cursor, DSH, Antigravity, MiniMax and a remote computer. The selected task branches into two reviews.">
</p>

**Try this in your lead’s chat**

> The table shows 8 filtered transactions, but the CSV contains all 42. Use Pigeon to have Codex fix the export and its tests. Ask Codex to get two reviews in parallel, with Antigravity checking filter edge cases and DeepSeek checking CSV escaping. Summarize the results here.

**Stay in the app you already use.** There's no new workspace to move into and no copying and pasting between windows. If you work in Claude Code, it assigns work through Pigeon when it needs help, then brings the result back to the same conversation. The other tools run in their own environments with their own sign-in, quota and permissions.

**No need to remember how to call each agent.** Your lead can look up which agents are connected and what work each can take, then use your routing rules to choose. You can also name one yourself, such as “have Codex draw this”.

**Let the expensive model plan and cheaper ones do the work.** Stronger models often cost more and have tighter limits. Use one to break down the task, set the criteria and check the result, then hand coding or research to a cheaper model. Savings depend on the task and each tool's usage.

**Get a second perspective.** A model from another vendor can catch things the first one missed. Codex can also create illustrations if its image tool is enabled.

**Share the context the task needs.** Your lead can send a goal, relevant inputs, scope and acceptance criteria. Recipients do not need the entire conversation. Pigeon disables reading other agents’ conversations by default. A recipient with project access can still read files in its working directory.

After [installing](#install), choose a lead and a recipient in **Connections**. Use **Verify the first task** to check delivery and retrieval. Verification sends a real task and may use quota. [Setup and troubleshooting in Chinese](docs/GUIDE.md#验证第一单)

> Screenshots use the Classic theme and sample data. The model picker reflects what your clients offer.

## When it doesn't work well

**If the lead misunderstands you, everyone after it does too.** Recipients usually see only the task the lead wrote, not your original words.

A real example: I wanted a sticker set of “奶蛙” (“milk frog”), a popular Chinese meme that parodies the yellow cartoon dragon Nailong. Claude didn't know the meme, designed a milky-white frog of its own and sent that to ChatGPT to draw. ChatGPT does know the character and can draw it, so asking it directly would have worked.

For memes, specific characters or niche terms:

- Ask the lead to pass on your exact words, ideally with a reference image.
- Have the recipient explain its understanding before it starts.
- Ask the lead to show you the task before sending it. By default, a lead can assign local work without asking each time, so say so in the chat.
- If one agent can do the whole job, go straight to that agent.

## Routing rules: which work goes where

<img src="docs/images/rules.en.png" width="860" alt="Routing rules: the lead connected to seven rules, each connected to an agent, with plan usage on the right">

The Claude Code plugin gives leads a short hint when a rule matches. MCP leads can look up rules for the current task. Choose Suggest or Require for each rule. Explicit user instructions take precedence. The [default rules](docs/GUIDE.md#分派规则和提示词) route images to Codex and audio to Antigravity, and suggest DeepSeek Harness for reviews. You can edit, disable or delete each rule.

Set a fallback if quota runs low. **Connections → Usage** shows task status, messages sent and received, and local token counts. Refresh Antigravity CLI quotas for the five-hour and weekly windows. Optional Magpie integration reads local quota and model information.

<img src="docs/images/usage.en.png" width="860" alt="Task status ring, sent and received counts, token totals and quota windows">

## Connections

<img src="docs/images/connect.en.png" width="860" alt="Connections showing installed agents, active leads and each client’s status">

Choose **Add agent** in Connections and review the configuration changes. **Sending and receiving are independent.** Once Antigravity has Pigeon MCP, it can delegate coding to Codex even if it isn't a lead. Pigeon asks you first by default. A tool that only needs to receive one-off tasks can use ACP alone.

| | Leads and assigns work | Receives work |
|---|---|---|
| Claude Code | Via the plugin | Opt in via the local CLI: text only, or with a project folder (read-only by default, edits need your approval each time) |
| Codex (app and CLI) | add it, uses Pigeon MCP | Local, and other computers connected in Codex |
| DeepSeek Harness | Pigeon attaches its MCP server by default when launching DSH | Local, optionally read-only |
| Antigravity | add it, uses Pigeon MCP | Local |
| Cursor / Grok Build, Gemini CLI | Pigeon MCP | One local turn with ACP enabled |
| GitHub Copilot | Separate MCP entries for VS Code and Copilot CLI | One local turn through the CLI with ACP enabled |
| OpenCode | No | Local ACP, with optional session resumption |
| Cline CLI, Qwen Code, Kilo Code CLI | Pigeon MCP, configured separately for each | Single-turn local analysis once ACP is enabled |
| MiniMax CLI | No | One text request on this computer, without project tools or follow-up |
| Pigeon (you assign) | from the notch or a channel | — |

[Receiving via ACP](docs/GUIDE.md#通过-acp-接活) and assigning via MCP are separate settings. Pigeon declines extra ACP permission requests. Each CLI retains its existing project permissions. Windsurf, the Cline VS Code extension and Claude Desktop can also assign work via MCP. Dispatch to [Cline CLI, Qwen Code and Kilo Code CLI](docs/GUIDE.md#cline-qwen-和-kilo-的-cli) has been tested with stand-ins. Real accounts still need testing.

To start a task on another computer, choose SSH in [Connections → Add device](docs/GUIDE.md#跨电脑ssh-派活), then select the recipient in your channel. On Mac, existing remote Codex conversations still work through the [Codex relay](docs/GUIDE.md#跨电脑设置中继站).

## Ask Pigeon

You can browse channels while Pigeon scans for agents. If the scan fails, retry from Connections before reinstalling anything.

In **Channels → Pigeon**, ask “Can Antigravity send code changes to Codex?” Pigeon checks both connections and explains who must approve each request. Antigravity can ask for approval without becoming a lead.

You can also ask Claude Code to delegate illustrations to Codex. Preview the rule and test keyword matching locally. On Mac, you can request a trial image, check that it decodes, and review its dimensions and thumbnail.

Local checks are the default. Optional text advisors only receive the question and status items you confirm. Using a model through Magpie requires a separate opt-in and may incur provider charges. The Grok Build CLI can use a local configuration snippet. Cloud machines retain their own account and model settings. See the [setup assistant](docs/GUIDE.md#pigeon-配置助手), [Grok Build](docs/GROK-BUILD.md) and [cloud checks](docs/CLOUD-MACOS.md) in Chinese.

## Follow a task from brief to review

<img src="docs/images/channels.en.png" width="960" alt="Two reviews return to Codex. The expanded reply shows two changed files and the next test is running below.">

Antigravity confirms that clearing the filters restores all 42 transactions. DeepSeek (DSH) reimports the 8 matching rows and checks that commas and quotes survive. Expand the Codex reply to inspect the files while the follow-up test runs.

Use `@` to add recipients. Choose a model and reasoning effort where supported. If two projects have the same name, select the working folder before sending. When forwarding a reply, trim the excerpt before adding it to your draft.

After checking the reply, changes, and tests, the lead can record acceptance or return the task for rework with `pigeon_check` or `pigeon check`. You can accept a task or undo acceptance from its More menu. The change summary may include other people’s edits. If the original chat is closed, use **Copy retrieval command** to read the saved result in a new chat on this Mac.

### Windows project selection and reply

These examples show two projects with the same name. Switching folders keeps the draft and blocks sending until the recipient and folder are confirmed. See the [Windows guide](docs/WINDOWS.md#从空白目录发第一单) and [test records](docs/VM-TESTS.md#wwindows).

<img src="docs/images/windows-project-draft.png" width="49%" alt="Windows channel keeps a draft and asks for a recipient and project"> <img src="docs/images/windows-project-reloaded.png" width="49%" alt="Windows channel shows the reply timeline for the selected project">

## Notch panel: no window needed

<p>
  <img src="docs/images/notch-overview.en.png" width="49%" align="top" alt="The notch shows implementation and review results for CSV export">
  <img src="docs/images/notch-compose.en.png" width="49%" align="top" alt="Quick assign in the notch: pick a local or remote agent, a model and an effort level">
</p>

Hover over the notch to see progress. On displays without a notch, open the panel from the menu bar. To leave more room for other apps, select **Compact** under **Settings → Appearance → Notch → Expanded width**.

Press `⌥ Space` (you can record a different shortcut in Settings) for Quick assign: pick an agent, a model and an effort level, type one line, send. If you'd rather not use the notch, turn it off and the same panel opens from the menu bar icon.

Choose a light effect in **Settings → Appearance → Notch**. The previews show the same task in all four modes.

<table>
<tr>
  <td width="50%" valign="top"><img src="docs/images/notch-bars.png" width="400" alt="Segments"><br><b>Segments</b><br>Each agent has its own color and position.</td>
  <td width="50%" valign="top"><img src="docs/images/notch-aurora.png" width="400" alt="Glow"><br><b>Glow</b><br>A soft gradient moves around the edge.</td>
</tr>
<tr>
  <td width="50%" valign="top"><img src="docs/images/notch-pixel.png" width="400" alt="Pixel glow"><br><b>Pixel glow</b><br>Small blocks move one step at a time.</td>
  <td width="50%" valign="top"><img src="docs/images/notch-off.png" width="400" alt="Off"><br><b>Off</b><br>Keep status indicators without the light effect.</td>
</tr>
</table>

To reduce distractions, show lights only while an agent is busy or needs you. When something needs your attention, the glow speeds up and turns red.

## Allow or block

<p align="center">
  <img src="docs/images/notch-approve.en.png" width="440" alt="Needs you, in the notch: a forward request expanded, with Block and Allow buttons">
</p>

By default, before a message goes to another computer, Pigeon asks you in the notch: who is sending, to whom, and what. Hover the panel and press Return to allow or Delete to block. Anything that looks like a secret (npm tokens, GitHub tokens, API keys and so on) is flagged, and you can choose Allow masked instead. If you don't answer within 90 seconds, the message isn't sent. When an agent connected through Pigeon MCP, other than the lead, wants to forward a task, that request joins the same queue by default (each agent can be set to send directly, or not at all).

A message chain allows 10 hops by default. Pause all queues new messages. Pigeon rechecks permissions when you resume. Tasks already under way may keep running.

## See every change before it's made

<img src="docs/images/changes.en.png" width="860" alt="Changed files: the diff for Cursor's mcp.json, with the existing comment and server untouched and only the pigeon entry added">

Enabling ACP alone leaves MCP settings untouched. Pigeon shows the file and proposed changes before adding its own MCP entry. You decide whether to apply them.

By default, Pigeon backs up the original file in `~/.config/pigeon/changes`. Under Changed files you can see the diff and restore it in one click; if you've edited the file yourself since, restoring takes out only Pigeon's lines. And if you stop using Pigeon, **Settings → Data** lists every file and change it left on this Mac, then clears them and quits once you confirm.

## Details

- **Local records.** Pigeon stores task records under `~/.config/pigeon/` by default. The client you choose receives the task and may send its contents to its model provider.
- **Reading other agents’ conversations is off by default.** If enabled, each request returns the last 20 user and assistant messages by default, up to 50. Pigeon excludes tool output, masks suspected secrets and logs each successful read.
- **Three languages.** English, Simplified Chinese and Traditional Chinese (Taiwan). The app follows your system language, and a change in Settings applies right away, no restart needed.

## Install

Requires macOS 14 or later and [Node.js](https://nodejs.org) 22.15 or later. The universal build includes Apple silicon and Intel binaries. Intel has not been tested on hardware.

1. Download `Pigeon-<version>.dmg` from the [releases page](https://github.com/polang233/pigeon/releases/latest) and drag Pigeon into Applications.
2. The current public download has not been notarized by Apple. Check the release source and file digest before opening it. If you trust this copy, follow [Apple’s guidance](https://support.apple.com/en-us/102445) in **System Settings → Privacy & Security**.
3. In **Connections**, choose a local lead and a different recipient. Connect the lead via MCP or the [Claude Code plugin](docs/GUIDE.md#接入-claude-code). Only set up the tools you choose.
4. Give the lead the verification prompt. For Codex → Cursor, have Codex check its identity with `pigeon_whoami`, call `pigeon_verify` with `{"agent":"cursor"}`, then pass the returned `band` to `pigeon_wait` **on the same MCP connection**. After reconnecting you can still read the saved reply. To verify the new connection, explicitly start another check. Look for `verification.matched: true` to confirm success.

Pigeon checks for stable releases at startup by default. On Mac, choose **Update and Restart** to download and install one. The full update process still needs testing with a real new release. See [updates and recovery](docs/GUIDE.md#更新应用).

Run `node plugin/scripts/pigeon.mjs doctor` from the repository root to check the local environment. Focus on the tools you selected. If Pigeon is in Applications, you can also run the command below. Environment checks alone cannot verify a handoff.

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

See [uninstall instructions](docs/GUIDE.md#不用了或者想从头再来) and [building from source](docs/DEVELOPMENT.md#从源码构建) in Chinese.

## More docs

These are in Chinese for now.

- [Guide](docs/GUIDE.md): the CLI, cross-device setup, per-agent details, message states, limits and what isn't built yet
- [Contributing](CONTRIBUTING.md) · [Development](docs/DEVELOPMENT.md): building from source, tests, repository layout, regenerating these screenshots
- [Roadmap](docs/ROADMAP.md) · [Changelog](CHANGELOG.md) · [Interfaces](docs/CONTRACT.md) · [UI design](docs/DESIGN.md)

## License and credits

[MIT](LICENSE). Claude Code's pixel animations come from [clawd-tank](https://github.com/marciogranzotto/clawd-tank) (MIT), and the DeepSeek whale is redrawn on top of the same motions. Other third-party and demo artwork is credited in the app under Settings → About and in [docs/TODO.md](docs/TODO.md).
