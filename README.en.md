<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon icon">
</p>

<h1 align="center">Pigeon</h1>

<p align="center">
  Delegate work to the agent best suited for it.<br>
  One lead writes a focused brief, assigns the work and brings the results back.
</p>

<p align="center">
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>Download for macOS</b></a>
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
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-347d39"></a>
</p>

Stay in the conversation you already use. Ask Claude Code to plan a change, Codex to implement it and another agent to review it. Pigeon carries the assignments and replies between tools so you can skip copying chat histories from one app to another.

<p align="center">
  <img src="docs/images/stage.en.png" width="860" alt="Claude Code and Codex as leads with parallel tasks and replies in the activity timeline">
</p>

**Try this in your lead’s chat**

> Plan an export button. Define the interaction and acceptance criteria, then use Pigeon to have Codex implement it. Limit changes to the export page and run its tests. Bring back the changes, test results and any open questions.

When Claude usage is limited, you can keep it focused on planning and review. Codex can also create illustrations if its image tool is enabled. Send the purpose, dimensions and style. Each tool uses its own permissions and quota.

**Share the context the task needs.** Your lead can send a goal, relevant inputs, scope and acceptance criteria. Recipients do not need the entire conversation. Pigeon disables reading other agents’ conversations by default. A recipient with project access can still read files in its working directory.

After [installing](#install), choose a lead and a recipient in **Connections**. Use **Verify the first task** to check delivery and retrieval. Verification sends a real task and may use quota. [Setup and troubleshooting in Chinese](docs/GUIDE.md#验证第一单)

> Screenshots use sample data. Remote tasks currently go to Codex over its own remote connection.

## Routing rules: which work goes where

<img src="docs/images/rules.en.png" width="860" alt="Routing rules: the lead connected to seven rules, each connected to an agent, with plan usage on the right">

The Claude Code plugin gives leads a short hint when a rule matches. MCP leads can look up rules for the current task. Choose Suggest or Require for each rule. Explicit user instructions take precedence. Edit the defaults to route concept work, image generation and code review to agents equipped for each step.

Set a fallback if quota runs low. **Connections → Usage** shows task status, messages sent and received, and local token counts. Refresh Antigravity CLI quotas for the five-hour and weekly windows. Optional Magpie integration reads local quota and model information.

<img src="docs/images/usage.en.png" width="860" alt="Task status ring, sent and received counts, token totals and quota windows">

## Connections

<img src="docs/images/connect.en.png" width="860" alt="Connections: Add agent and the lead picker at the top, then a card per added agent explaining how it's connected, with one row per device for model and on/off">

Choose **Add agent** in Connections and review the configuration changes. **Sending and receiving are independent.** Once Antigravity has Pigeon MCP, it can delegate coding to Codex even if it isn't a lead. Pigeon asks you first by default. A tool that only needs to receive one-off tasks can use ACP alone.

| | Leads and assigns work | Receives work |
|---|---|---|
| Claude Code | Via the plugin | Opt in to single-turn text via the local CLI |
| Codex (app and CLI) | add it, uses Pigeon MCP | this Mac, and other computers connected in Codex |
| DeepSeek Harness | nothing to set up: Pigeon attaches Pigeon MCP when it starts it | this Mac, optionally read-only |
| Antigravity | add it, uses Pigeon MCP | this Mac |
| Cursor, Gemini CLI | Pigeon MCP | One local turn with ACP enabled |
| GitHub Copilot | Pigeon MCP in VS Code | One local turn with ACP enabled in GitHub Copilot CLI |
| OpenCode | No | One local turn with ACP enabled |
| MiniMax CLI | No | One text request on this Mac, without project tools or follow-up |
| Pigeon (you assign) | from the notch or a channel | — |

[Receiving via ACP](docs/GUIDE.md#通过-acp-接活) and assigning via MCP are separate settings. ACP sessions cannot be resumed. Pigeon declines extra ACP permission requests and provides no file or terminal proxy. The CLI retains its existing project permissions. Windsurf, Cline and Claude Desktop can use MCP to assign work. Some integrations still need testing with real clients.

Messages to another computer travel over Codex's own remote connection, so the other machine only needs to be connected in Codex. It doesn't need Pigeon, and you don't set up SSH. The cost: you create a relay session in Codex on this Mac, and forwarding messages uses model quota. Setup is covered in the [guide](docs/GUIDE.md#跨电脑设置中继站) (Chinese).

## Channels: watch the work happen

<img src="docs/images/channels.en.png" width="860" alt="Channel timeline showing task branches, replies and per-recipient assignment controls">

Follow each task from assignment to reply in a project channel. Select a return row to read the result, or expand the steps, original brief and file list separately. Use `@` to add recipients and choose a model and reasoning effort where supported.

Open a task, check the reply, actual changes and tests, then choose **Mark as accepted**. You can undo acceptance. The change summary may include other people’s edits. If the original chat is closed, use **Copy retrieval command** to read the saved result in a new chat on this Mac.

## Notch panel: no window needed

<p>
  <img src="docs/images/notch-overview.en.png" width="49%" align="top" alt="Expanded notch panel: three items waiting on you and eight tasks in progress">
  <img src="docs/images/notch-compose.en.png" width="49%" align="top" alt="Quick assign in the notch: pick a local or remote agent, a model and an effort level">
</p>

Hover over the notch to see progress. On displays without a notch, open the panel from the menu bar. To leave more room for other apps, select **Compact** under **Settings → Appearance → Notch → Expanded width**.

Press `⌥ Space` (you can record a different shortcut in Settings) for Quick assign: pick an agent, a model and an effort level, type one line, send. If you'd rather not use the notch, turn it off and the same panel opens from the menu bar icon.

## Allow or block

<p align="center">
  <img src="docs/images/notch-approve.en.png" width="440" alt="Needs you, in the notch: a forward request expanded, with Block and Allow buttons">
</p>

By default, before a message goes to another computer, Pigeon asks you in the notch: who is sending, to whom, and what. Hover the panel and press Return to allow or Delete to block. Anything that looks like a secret (npm tokens, GitHub tokens, API keys and so on) is flagged, and you can choose Allow masked instead. If you don't answer within 90 seconds, the message isn't sent. When an agent connected through Pigeon MCP, other than the lead, wants to forward a task, that request joins the same queue by default (each agent can be set to send directly, or not at all).

Two more safeguards: a chain of messages between agents stops after a set number of hops (10 by default), so agents can't bounce work back and forth forever, and Pause all holds every outgoing message until you resume.

## See every change before it's made

<img src="docs/images/changes.en.png" width="860" alt="Changed files: the diff for Cursor's mcp.json, with the existing comment and server untouched and only the pigeon entry added">

Enabling ACP alone leaves MCP settings untouched. For MCP setup, Pigeon shows you which file it will change and the exact lines it will add, and writes nothing until you confirm. It adds a single entry pointing at Pigeon and leaves everything else alone: comments, indentation and key order stay as they were, and removing the agent puts the file back byte for byte.

Before every change, Pigeon saves the original to `~/.config/pigeon/changes`. Under Changed files you can see the diff and restore it in one click; if you've edited the file yourself since, restoring takes out only Pigeon's lines. And if you stop using Pigeon, **Settings → Data** lists every file and change it left on this Mac, then clears them and quits once you confirm.

## Details

- **Local records.** Pigeon stores task records under `~/.config/pigeon/` by default. The client you choose receives the task and may send its contents to its model provider.
- **Agents can't read each other's sessions by default.** Turned on, an agent gets only the last 20 messages between you and the other agent, without tool output, with anything that looks like a secret masked, and every read is logged.
- **You choose the notch light.** Segments, Glow, Pixel glow, or off. You decide which agents appear in it, in what color and in what order. When every agent is idle it's a still image.
- **Three languages.** English, Simplified Chinese and Traditional Chinese (Taiwan). The app follows your system language, and a change in Settings applies right away, no restart needed.

## Install

Requires macOS 14 or later and [Node.js](https://nodejs.org) 22.15 or later. The universal build includes Apple silicon and Intel binaries. Intel has not been tested on hardware.

1. Download `Pigeon-<version>.dmg` from the [releases page](https://github.com/polang233/pigeon/releases/latest) and drag Pigeon into Applications.
2. Pigeon isn't notarized by Apple, so macOS blocks the first launch. Click **Done** in the alert (not Move to Trash), then go to **System Settings → Privacy & Security**, scroll to Security, click **Open Anyway** next to Pigeon, and enter your password. You only do this once. The dmg includes a *Read Me First* file with each step. If you're comfortable with Terminal, running `xattr -dr com.apple.quarantine /Applications/Pigeon.app` before the first launch works too.
3. In **Connections**, choose a local lead and a different recipient. Connect the lead via MCP or the [Claude Code plugin](docs/GUIDE.md#接入-claude-code). Only set up the tools you choose.
4. Give the lead the verification prompt. For Codex → Cursor, have Codex check its identity with `pigeon_whoami`, call `pigeon_verify` with `{"agent":"cursor"}`, then pass the returned `band` to `pigeon_wait` **on the same MCP connection**. After reconnecting you can still read the saved reply. To verify the new connection, explicitly start another check.

Run `node plugin/scripts/pigeon.mjs doctor` from the repository root to check the local environment. Focus on the tools you selected. If Pigeon is in Applications, you can also run the command below. Environment checks alone cannot verify a handoff.

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

Uninstalling cleanly and building from source are covered in the [guide](docs/GUIDE.md#安装和第一次派活) and the [development notes](docs/DEVELOPMENT.md), both in Chinese.

## More docs

These are in Chinese for now.

- [Guide](docs/GUIDE.md): the CLI, cross-device setup, per-agent details, message states, limits and what isn't built yet
- [Development](docs/DEVELOPMENT.md): building from source, tests, repository layout, regenerating these screenshots
- [Roadmap](docs/ROADMAP.md) · [Changelog](CHANGELOG.md) · [Interfaces](docs/CONTRACT.md) · [UI design](docs/DESIGN.md)

## License and credits

[MIT](LICENSE). Claude Code's pixel animations come from [clawd-tank](https://github.com/marciogranzotto/clawd-tank) (MIT), and the DeepSeek whale is redrawn on top of the same motions. Other third-party and demo artwork is credited in the app under Settings → About and in [docs/TODO.md](docs/TODO.md).
