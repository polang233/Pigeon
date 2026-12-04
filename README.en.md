<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="128" height="128" alt="Pigeon icon">
</p>

<h1 align="center">Pigeon</h1>

<p align="center">
  Let one AI agent lead and assign work to Codex, DeepSeek Harness and Antigravity.<br>
  See where every task went and how far it got. Nothing leaves for another computer until you allow it.
</p>

<p align="center">
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>Download for macOS</b></a>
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
  <img src="docs/images/stage.en.png" width="860" alt="Pigeon's Overview: Claude Code as the lead, with Codex, Cursor, DeepSeek Harness and Antigravity below it and pigeons carrying tasks along the lines">
</p>

Run Claude Code, Codex and a couple of other agents side by side and they each do their own thing. Start letting them assign work to each other and you soon lose track of who has what, whether it finished, and what just got sent to another machine.

Pigeon is a Mac app plus a Claude Code plugin. Claude Code (or another agent you've connected) assigns tasks to other agents according to routing rules you set; Pigeon follows each task until the other side finishes and brings the reply back. Anything headed for another computer waits for you to click Allow. The app speaks English, Simplified Chinese and Traditional Chinese, follows your system language, and can be switched in Settings.

> Screenshots use the demo page's sample data, which shows a few things that aren't built yet: Cursor taking tasks, asking before a task is split, and starting other agents through a remote Codex. See the [roadmap](docs/ROADMAP.md) for what's real today.

## Overview: who is assigning what to whom

The lead sits on the left, the agents it assigns work to hang off it, and each task in flight is a pigeon flying along the line. You can tell at a glance whether each session is working, waiting on you, idle or failing, including Claude Code's subagents. Select a session and the side panel lists every task it sent and received. Remote computers fold into a card you can open.

## Notch panel: no window needed

<p>
  <img src="docs/images/notch-overview.en.png" height="360" alt="Expanded notch panel: three items waiting on you and eight tasks in progress">
  <img src="docs/images/notch-compose.en.png" height="360" alt="Quick assign in the notch: pick a local or remote agent, a model and an effort level">
</p>

A native panel hangs from the notch (centered under the menu bar on screens without one, and floating as a pill on the newer MacBook Pros with a camera hole). Collapsed, it shows how many tasks are running and how many are waiting on you. Hover to expand it; it also tells you when a reply comes in. Press `⌥ Space` for Quick assign: pick an agent, a model and an effort level, type one line, send.

## Allow or block

<img src="docs/images/notch-approve.en.png" width="440" alt="Needs you, in the notch: a forward request expanded, with Block and Allow buttons">

By default, before a message goes to another computer, Pigeon asks you in the notch (or in the same panel under the menu bar icon if the notch is turned off): who is sending, to whom, and what. With the pointer over the panel, Return allows and Delete blocks. Anything that looks like a secret (npm tokens, GitHub tokens, API keys and so on) is flagged, and you can Allow masked instead. If nobody answers within 90 seconds, it isn't sent. When an agent connected through Pigeon MCP, other than the lead, tries to forward a task, that request joins the same queue by default (each agent can be set to send directly, or not at all).

Two more brakes: a chain of messages between agents stops after a set number of hops (10 by default), so agents can't bounce work back and forth forever, and Pause all holds every outgoing message until you resume.

## Channels: watch the collaboration

<img src="docs/images/channels.en.png" width="860" alt="Channels: one card per assigned task with a progress bar and the current step; the channel's members on the right">

Each project gets a channel holding all of its traffic, across tools and computers. Every assigned task is a card with a progress bar. Open its Steps to see which files the receiving agent read, which commands it ran and what it changed; running tasks refresh every few seconds. The full message and the full reply are both there. Type @ and a name to assign the task to that agent, or leave the @ out and it goes to the lead.

## Routing rules: which work goes where

<img src="docs/images/rules.en.png" width="860" alt="Routing rules: the lead connected to seven rules, each connected to an agent, with plan usage alongside">

Rules are added to the lead's prompt on every turn, and when your message hits a rule's keywords, the prompt names the agent to assign it to. Each rule is either Suggest (the lead decides) or Require. Seven come preinstalled: image work goes to Codex, sound work to Antigravity (Claude can't hear the audio it makes), reviews to DeepSeek Harness, and so on. Type a sentence into Try it to see which rule it would hit.

## Connections

<img src="docs/images/connect.en.png" width="860" alt="Connections: Add agent and the lead picker at the top, then a card per added agent explaining how it's connected, with one row per computer for model and on/off">

Click Add agent on the Connections page and pick one. Pigeon shows you which file it will change and the exact lines it will add, and writes nothing until you confirm. It adds a single entry pointing at Pigeon and leaves everything else alone: comments, indentation and key order stay as they were, and removing the agent puts the file back byte for byte. Before every change Pigeon saves the original to `~/.pigeon/changes`; under Changed files you can see the diff and restore it in one click. If you've edited the file yourself since, restoring only takes out Pigeon's lines.

<img src="docs/images/changes.en.png" width="860" alt="Changed files: the diff for Cursor's mcp.json, with the existing comment and server untouched and only the pigeon entry added">

Any agent you've added can be the lead. When it isn't the lead and wants to assign work, Pigeon asks you first by default. Reading other agents' sessions is off by default; turned on, it returns only the last 20 messages between you and the agent, with anything that looks like a secret masked.

| | Leads and assigns work | Takes tasks |
|---|---|---|
| Claude Code | via the plugin | — |
| Codex | add it, uses Pigeon MCP | this Mac, and other computers connected in Codex |
| DeepSeek Harness | paste the given command into its MCP settings | this Mac |
| Antigravity | add it, uses Pigeon MCP | this Mac |
| Cursor | add it, uses Pigeon MCP | not yet |
| Gemini CLI, Windsurf, GitHub Copilot, Cline, Claude desktop app | add it, uses Pigeon MCP (config locations from their docs; not yet tried on a real machine) | not yet |
| Any other MCP client | paste the given lines into its config | not yet |
| You | from the notch or a channel | — |

Messages to another computer ride on Codex's own remote connection, so the other machine only needs to be connected in Codex; it doesn't need Pigeon. The cost: you create a relay session in Codex on this Mac, and each relayed message runs one model turn. Setup is in the [guide](docs/GUIDE.md#跨电脑设置中继站). The Usage tab shows how many tokens Claude Code and Codex used today and over the last 7 days, read from their local session logs.

## Install

**You'll need:** macOS 14 or later (universal build for Apple silicon and Intel; not yet tested on Intel), [Node.js](https://nodejs.org) 22.15 or later recommended, Claude Code, and Codex (the ChatGPT desktop app or the `codex` CLI, signed in). DeepSeek Harness and Antigravity are optional; if they're installed, Pigeon adds them to Connections the first time it opens. Other agents can be added later with Add agent.

1. Download `Pigeon-<version>.dmg` from the [releases page](https://github.com/polang233/pigeon/releases/latest) and drag Pigeon into Applications.
2. Pigeon isn't notarized by Apple, so macOS blocks the first launch. Click **Done** in the alert, then go to **System Settings → Privacy & Security**, scroll to Security and click **Open Anyway** next to Pigeon, and enter your password. You only do this once. The dmg includes a *Read Me First* file with each step. If you're comfortable with Terminal, running `xattr -dr com.apple.quarantine /Applications/Pigeon.app` before the first launch works too.
3. Open the Connections page in Pigeon and follow the checklist at the top. To install the Claude Code plugin, paste these two commands into Claude Code:

   ```
   /plugin marketplace add /Applications/Pigeon.app/Contents/Resources
   ```

   ```
   /plugin install pigeon@pigeon
   ```

4. Start a new Claude Code session and ask it to draw a header image for your project's README. Following the routing rules, Claude assigns that to Codex; you'll see the task on the Overview and in the notch, and the image lands in the project's `assets/generated/`.

Troubleshooting, uninstalling and building from source are covered in the [guide](docs/GUIDE.md#安装和第一次派活) and the [development notes](docs/DEVELOPMENT.md).

## More docs

These are in Chinese for now.

- [Guide](docs/GUIDE.md): the CLI, cross-computer setup, per-agent details, message states, limits and what isn't built yet
- [Development](docs/DEVELOPMENT.md): building from source, tests, repository layout, regenerating these screenshots
- [Roadmap](docs/ROADMAP.md) · [Changelog](CHANGELOG.md) · [Interfaces](docs/CONTRACT.md) · [UI design](docs/DESIGN.md)

## License and credits

[MIT](LICENSE). Claude Code's pixel animations come from [clawd-tank](https://github.com/marciogranzotto/clawd-tank) (MIT). Other third-party and demo artwork is credited in the app under Settings → About and in [docs/TODO.md](docs/TODO.md).
