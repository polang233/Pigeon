<p align="center">
  <img src="assets/brand/pigeon-app-icon-rounded.png" width="96" height="96" alt="Pigeon icon">
</p>

<h1 align="center">Pigeon</h1>

<p align="center">
  <b>Give the agent you already use a few helpers.</b><br>
  Ask in Claude Code or Codex. Pigeon hands the work to other agents and brings the results back to the same chat.
</p>

<p align="center">
  <a href="https://pigeonai.dev/en/"><b>Website</b></a>
  ·
  <a href="https://github.com/polang233/pigeon/releases/latest"><b>Download for macOS</b></a>
  ·
  <a href="docs/WINDOWS.md">Windows preview (Chinese guide)</a>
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
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-347d39"></a>
</p>

<p align="center">
  <img src="docs/images/stage.en.png" width="960" alt="Overview: Claude Code and Codex assign work to Cursor, DSH, Antigravity, MiniMax and another computer, with a timeline of handoffs and replies on the right">
</p>

For example, tell Claude Code:

> Make a page for the coffee shop's new drink. Have Codex draw the main image, Antigravity write the copy and DeepSeek build the page, then put it all together.

Each agent works on its part, and the results come back to that chat. No switching windows, no copying and pasting. The agent that starts the task is the **lead**: it splits the work and checks the results.

## Features

- **Keep the app you use now.** Stay in your usual agent. The others run in their own environments with their own sign-in, quota and permissions.
- **Route work by rules.** By default, images go to Codex and audio goes to Antigravity. You can change every rule, set a fallback for when quota runs low, or just name an agent.
- **Get a second opinion.** A model from another vendor often catches what the first one missed.
- **Share only what's needed.** The lead sends the goal, materials and acceptance criteria. Recipients don't have to read your whole conversation.
- **See it, stop it.** One timeline shows who took each task, how far it got and who you're waiting on. By default, Pigeon asks before a task goes to another computer, gets forwarded by a recipient, or lets Claude Code edit files. Messages go to other computers as written. Review the text before allowing it.
- **Work across computers.** Keep using computers connected in Codex, or assign tasks to agents on another computer over your existing SSH login.
- **Records stay on your computer.** There is no Pigeon account and no Pigeon cloud. You see every config change before it's made and can undo it later.

## A look inside

### Channels: from request to reply on one timeline

<img src="docs/images/channels.en.png" width="960" alt="A billing channel: Codex forwards two reviews, gets the results and returns its changes while the next test runs">

Everything one conversation hands out lands in one channel. Expand a reply to see which files changed, then accept it or send it back.

### Routing rules: which work goes where

<img src="docs/images/rules.en.png" width="960" alt="Routing rules: leads connect to rules, rules connect to agents, with each agent's quota on the right">

Set each rule to Suggest or Require, with an optional fallback. When no rule matches, Pigeon suggests an agent based on strengths, quota and recent results. Your lead decides.

### Notch: no window needed

<p>
  <img src="docs/images/notch-overview.en.png" width="32%" align="top" alt="Notch overview: tasks in progress and how they relate">
  <img src="docs/images/notch-compose.en.png" width="32%" align="top" alt="Quick assign: pick an agent, a model and an effort level">
  <img src="docs/images/notch-approve.en.png" width="32%" align="top" alt="Needs you: allow or block a forwarded task">
</p>

Hover to see progress, press `⌥ Space` to assign a task, and allow or block requests right there. On displays without a notch, the panel sits just below the menu bar.

### Extensions: a new look and useful add-ons (new in 1.2.0, Mac)

<img src="docs/images/ext-themes.en.png" width="960" alt="Extensions: preview and turn on a Claude theme">

<p>
  <img src="docs/images/ext-pets.en.png" width="49%" align="top" alt="Codex pets on the Extensions page">
  <img src="docs/images/ext-plugins.en.png" width="49%" align="top" alt="DeepSeek Harness plugins on the Extensions page">
</p>

Give the Claude Code desktop app a new background. Turn on any of 15 themes and turn it off anytime (requires the Pigeon plugin). Browse previews of pets, plugins, skills, status lines and MCP servers, then click through to the project's page to install.

### Usage and config changes

<table>
<tr>
  <td width="50%" valign="top"><img src="docs/images/usage.en.png" alt="Usage: tasks sent and received, local tokens and remaining quota"><br><b>Usage</b><br>Tasks each agent sent and received, tokens used on this computer, and remaining quota where available.</td>
  <td width="50%" valign="top"><img src="docs/images/changes.en.png" alt="Files Pigeon changed: before and after for a Cursor config"><br><b>Config changes</b><br>Which files changed, which lines were added, and one click to restore.</td>
</tr>
</table>

> Screenshots use sample data. Pictures on the Extensions page come from each project.

## Supported agents

Sending and receiving are separate settings. Choose them under **Connections → Add agent**.

| | Assigns work | Receives work |
|---|---|---|
| **Claude Code** | ✓ plugin | ✓ text only, or with a project folder (read-only by default) |
| **Codex** app and CLI | ✓ MCP | ✓ local, and other computers connected in Codex |
| **DeepSeek Harness** | ✓ built in when Pigeon launches it | ✓ optionally read-only |
| **Antigravity** | ✓ MCP | ✓ CLI or app, with follow-ups |
| **Cursor / Grok Build, Gemini CLI** | ✓ MCP | ✓ single turn |
| **GitHub Copilot** | ✓ VS Code and CLI | ✓ CLI, single turn |
| **Cline CLI, Qwen Code, Kilo Code CLI** ¹ | ✓ MCP | ✓ single-turn analysis |
| **Kimi Code, Qoder CLI, CodeBuddy Code** ¹ | ✓ MCP | ✓ single-turn analysis |
| **Goose, Mistral Vibe** ¹ | — | ✓ single-turn analysis |
| **OpenCode** | — | ✓ single turn by default, follow-ups optional |
| **MiniMax CLI** | — | ✓ one text request |
| **Windsurf, Kiro CLI ¹, Factory Droid ¹, Claude Desktop, Cline for VS Code** | ✓ MCP | — |

¹ Not yet tested with real accounts. For permissions and follow-up limits, see the [guide](docs/GUIDE.md#通过-acp-接活) (Chinese).

## Install

You need macOS 14 or later and [Node.js](https://nodejs.org) 22.15 or later. For the Windows preview, see the [Windows guide](docs/WINDOWS.md) (Chinese).

1. Download `Pigeon-<version>.dmg` from the [releases page](https://github.com/polang233/pigeon/releases/latest) and drag Pigeon into Applications.
2. The app isn't notarized by Apple, so macOS blocks it the first time. Open it once and click **Done**. If you trust the source, go to **System Settings → Privacy & Security** and click **Open Anyway**. [Apple's guidance](https://support.apple.com/en-us/102445)
3. Follow the setup to choose a lead and a recipient, then send your first task. This uses real quota.

If something isn't working, run:

```bash
node /Applications/Pigeon.app/Contents/Resources/plugin/scripts/pigeon.mjs doctor
```

## Good to know

- **If the lead misunderstands you, everyone after it does too.** Recipients usually see only the task the lead wrote. For memes or specific characters, ask the lead to pass on your exact words and a reference image.
- **Skip the handoff for small jobs.** Assigning and checking work takes time and quota too. If one agent can do it all, go straight to that agent.
- **The recipient sees what you send.** The task goes to the client you choose, and its model provider may process it. By default, Pigeon doesn't read other agents' conversations.
- **Not tested yet:** Intel Macs, SSH handoffs between two physical computers, Claude Code receiving work with a project folder, automatic suggestions when no rule matches, and a full in-app update to a real new release. See the [test records](docs/VM-TESTS.md) (Chinese).

## More

The docs are in Chinese for now: [Guide](docs/GUIDE.md) · [Changelog](CHANGELOG.md) · [Roadmap](docs/ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Build from source](docs/DEVELOPMENT.md#从源码构建) · [Uninstall](docs/GUIDE.md#不用了或者想从头再来)

Questions or ideas? [Open an issue](https://github.com/polang233/Pigeon/issues).

## Code signing policy

Windows installers are not signed yet. We're preparing an application for free code signing from SignPath Foundation. See [Code signing policy and privacy](docs/CODE-SIGNING.md#code-signing-policy) for what will be signed, who approves it and how Pigeon handles data.

## License and credits

[MIT](LICENSE). Claude Code's pixel animations come from [clawd-tank](https://github.com/marciogranzotto/clawd-tank) (MIT), and the DeepSeek whale is redrawn from the same animations. Claude theme artwork comes from [BackdropKit](https://github.com/winchxyz/backdropkit). Other third-party artwork is credited in the app under Settings → About and in [docs/TODO.md](docs/TODO.md).
