<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon icon">
</p>

<h1 align="center">Pigeon</h1>

<p align="center">
  A multi-agent collaboration tool. Your main agent plans and splits the work by your routing rules,<br>
  and Pigeon delivers each task to another agent, on this Mac or another computer, and brings the results back.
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

<p align="center">
  <img src="docs/images/stage.en.png" width="860" alt="Pigeon's Overview: Claude Code as the lead, with Codex, Cursor, DeepSeek Harness and Antigravity below it, pigeons carrying tasks along the lines, and the collapsed notch panel at the top of the screen">
</p>

This is Overview. The lead sits on the left, the agents it assigns work to sit below it, and each task in flight is a pigeon on the line between them. You can tell at a glance whether a session is working, waiting on you, idle or stopped on an error. Select one and the side panel lists every task it sent and received.

Run Claude Code, Codex and a couple of other agents side by side and each does its own thing. Let them assign work to each other and you soon lose track of who has what, whether it finished, and what just went to another machine.

Pigeon makes them work together on your terms. You set routing rules (which kind of work goes to whom), Pigeon writes them into the main agent's prompt (Pigeon calls it the lead), and the Claude Code plugin or the Pigeon MCP server gives it a way to send work out. The lead plans and splits the work by those rules, then sends each task through Pigeon to another agent, whether that's a different tool or a session on another computer. Pigeon follows every task until the other side finishes and brings the reply back. You see where each task is, and nothing leaves for another computer until you allow it.

> Screenshots use the demo page's sample data, which shows a few things that aren't built yet: Cursor receiving work, asking before a task is split, and starting other agents through a remote Codex. See the [roadmap](docs/ROADMAP.md) (Chinese) for what's real today.

## Routing rules: which work goes where

<img src="docs/images/rules.en.png" width="860" alt="Routing rules: the lead connected to seven rules, each connected to an agent, with plan usage on the right">

Rules are added to the lead's prompt on every turn, and when your message matches a rule's keywords, the prompt names the agent to assign it to. Each rule is either Suggest (the lead decides) or Require. Pigeon ships with seven: image work goes to Codex, sound work to Antigravity (Claude can't hear the audio it makes), reviews to DeepSeek Harness, and so on.

Each rule can also name a fallback for when the first choice is running low. If [magpie](https://usemagpie.ai/) is installed on this Mac, the column on the right shows how much of each plan is left. Type a sentence into Try it to see which rule it would match.

## Connections

<img src="docs/images/connect.en.png" width="860" alt="Connections: Add agent and the lead picker at the top, then a card per added agent explaining how it's connected, with one row per device for model and on/off">

Click Add agent on the Connections page and pick one; it appears on the page once you confirm. Claude Code connects through the plugin, everything else through Pigeon MCP. Any agent you've added can be a lead, and you can pick several at once. With none picked, you can still assign work yourself from Pigeon's notch or a channel.

| | Leads and assigns work | Receives work |
|---|---|---|
| Claude Code | via the plugin | not yet |
| Codex (app and CLI) | add it, uses Pigeon MCP | this Mac, and other computers connected in Codex |
| DeepSeek Harness | nothing to set up: Pigeon attaches Pigeon MCP when it starts it | this Mac, optionally read-only |
| Antigravity | add it, uses Pigeon MCP | this Mac |
| Cursor | add it, uses Pigeon MCP | not yet |
| Pigeon (you assign) | from the notch or a channel | — |

Gemini CLI, Windsurf, GitHub Copilot, Cline and the Claude desktop app are also in the Add agent list, but their config locations come from public docs and are untested. For any other MCP client, paste the few lines the Connections page gives you into its config.

Messages to another computer travel over Codex's own remote connection, so the other machine only needs to be connected in Codex. It doesn't need Pigeon, and you don't set up SSH. The cost: you create a relay session in Codex on this Mac, and each relayed message runs one model turn. Setup is covered in the [guide](docs/GUIDE.md#跨电脑设置中继站) (Chinese).

## Channels: watch the work happen

<img src="docs/images/channels.en.png" width="860" alt="Channels: one card per assigned task with a progress bar and the current step; the channel's members on the right">

Each project gets one channel for everything that passes between tools and computers. Every assigned task is a card with a progress bar, and the full message and full reply are both there. Open Steps to see which files the receiving agent read, which commands it ran and what it changed; running tasks refresh every few seconds. Steps are available for Codex on this Mac, DeepSeek Harness and the Antigravity CLI; tasks sent through the Antigravity app or to another computer show progress only. Type @ and a name to assign a task to that agent, or leave the @ out and it goes to the lead.

## Notch panel: no window needed

<p>
  <img src="docs/images/notch-overview.en.png" width="49%" align="top" alt="Expanded notch panel: three items waiting on you and eight tasks in progress">
  <img src="docs/images/notch-compose.en.png" width="49%" align="top" alt="Quick assign in the notch: pick a local or remote agent, a model and an effort level">
</p>

A native panel hangs from the notch and never takes keyboard focus. On screens without a notch it sits centered under the menu bar, and on the newer MacBook Pros with a camera hole, or on an external display, it can float as an Island instead. Collapsed, it shows how many tasks are running and how many are waiting on you. Hover to expand it; it also tells you when a reply comes in.

Press `⌥ Space` (you can record a different shortcut in Settings) for Quick assign: pick an agent, a model and an effort level, type one line, send. If you'd rather not use the notch, turn it off and the same panel opens from the menu bar icon.

## Allow or block

<p align="center">
  <img src="docs/images/notch-approve.en.png" width="440" alt="Needs you, in the notch: a forward request expanded, with Block and Allow buttons">
</p>

By default, before a message goes to another computer, Pigeon asks you in the notch: who is sending, to whom, and what. Hover the panel and press Return to allow or Delete to block. Anything that looks like a secret (npm tokens, GitHub tokens, API keys and so on) is flagged, and you can choose Allow masked instead. If you don't answer within 90 seconds, the message isn't sent. When an agent connected through Pigeon MCP, other than the lead, wants to forward a task, that request joins the same queue by default (each agent can be set to send directly, or not at all).

Two more safeguards: a chain of messages between agents stops after a set number of hops (10 by default), so agents can't bounce work back and forth forever, and Pause all holds every outgoing message until you resume.

## See every change before it's made

<img src="docs/images/changes.en.png" width="860" alt="Changed files: the diff for Cursor's mcp.json, with the existing comment and server untouched and only the pigeon entry added">

Adding an agent means editing its config file. Pigeon shows you which file it will change and the exact lines it will add, and writes nothing until you confirm. It adds a single entry pointing at Pigeon and leaves everything else alone: comments, indentation and key order stay as they were, and removing the agent puts the file back byte for byte.

Before every change, Pigeon saves the original to `~/.config/pigeon/changes`. Under Changed files you can see the diff and restore it in one click; if you've edited the file yourself since, restoring takes out only Pigeon's lines. And if you stop using Pigeon, **Settings → Data** lists every file and change it left on this Mac, then clears them and quits once you confirm.

## Details

- **Content stays on this Mac.** Messages, replies and steps are stored under `~/.config/pigeon/`, readable only by your user account, and deleted after 7 days. To keep them on another disk, move the folder in one step under Where files are stored on the Connections page.
- **Agents can't read each other's sessions by default.** Turned on, an agent gets only the last 20 messages between you and the other agent, without tool output, with anything that looks like a secret masked, and every read is logged.
- **You choose the notch light.** Segments, Glow, Pixel glow, or off. You decide which agents appear in it, in what color and in what order. When every agent is idle it's a still image.
- **Three languages.** English, Simplified Chinese and Traditional Chinese (Taiwan). The app follows your system language, and a change in Settings applies right away, no restart needed.

## Install

**You'll need:** macOS 14 or later (universal build for Apple silicon and Intel; not yet tested on Intel), [Node.js](https://nodejs.org) 22.15 or later (if it's missing, Connections tells you how to install it), one agent to lead and at least one to receive work. The example below uses Claude Code as the lead and Codex (the ChatGPT desktop app or the `codex` CLI, signed in) to receive. If DeepSeek Harness or Antigravity is installed, Pigeon adds it to Connections the first time it opens.

1. Download `Pigeon-<version>.dmg` from the [releases page](https://github.com/polang233/pigeon/releases/latest) and drag Pigeon into Applications.
2. Pigeon isn't notarized by Apple, so macOS blocks the first launch. Click **Done** in the alert (not Move to Trash), then go to **System Settings → Privacy & Security**, scroll to Security, click **Open Anyway** next to Pigeon, and enter your password. You only do this once. The dmg includes a *Read Me First* file with each step. If you're comfortable with Terminal, running `xattr -dr com.apple.quarantine /Applications/Pigeon.app` before the first launch works too.
3. The first time you open Pigeon, it goes straight to Connections. The setup checklist at the top shows what's left: install Node.js, install the Claude Code plugin, sign in to Codex, and choose a lead (Claude Code by default, so nothing to do). Each step comes with a command you can copy; when it's done, click Check again. To install the Claude Code plugin, paste these two commands into Claude Code, one at a time:

   ```
   /plugin marketplace add /Applications/Pigeon.app/Contents/Resources
   ```

   ```
   /plugin install pigeon@pigeon
   ```

4. The last step of the checklist gives you a sentence to copy. Start a new Claude Code session and paste it: “Draw a 64×64 pixel-art pigeon icon and save it in this project”. Following the routing rules, Claude hands the drawing to Codex. Channels shows the progress and the finished image. The image is copied into the project's `.local/generated/` (Pigeon adds a `.gitignore` there when it creates the folder, so drafts don't get committed by accident), and Pigeon keeps its own copy for 30 days by default.

If something didn't connect, run the self-check in Terminal. It tells you which item failed and what to do:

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
