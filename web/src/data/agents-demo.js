// 演示模式里的“接入 agent”：能添加的几家（和插件 plugin/scripts/lib/catalog.mjs 的描述一样，web/test/agents.test.mjs 对着查）、
// 示例的配置文件原文、几笔“改过的文件”。全是编的，路径用 /Users/you。
// 演示里加一项时的“改之后”用 demoAfter 粗略算一下（真的是插件的 cfgedit.mjs 按文字改，保留注释格式）。

export const CATALOG = [
  { id: 'claude', name: 'Claude Code', short: 'Claude', color: '#d97757', letter: 'C', receive: 'none',
    blurb: 'Anthropic 的编程 agent。装 Pigeon 插件后能当指挥、往外派活；桌面应用里的 Claude 也能接 MCP。',
    places: [
      { id: 'plugin', label: 'Claude Code（命令行和应用里的）', kind: 'manual', surface: 'cli', how: '装 Pigeon 插件：带 hook、pigeon 命令和两个 skill，它当指挥时每一轮把分派规则写进提示。' },
      { id: 'desktop', label: 'Claude 桌面应用（聊天）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Claude/claude_desktop_config.json', restart: '退出 Claude 桌面应用再打开' },
    ] },
  { id: 'codex', name: 'Codex', short: 'Codex', color: '#3fc7a4', letter: 'X', receive: 'codex-app',
    blurb: 'OpenAI 的编程 agent。Pigeon 能给它的对话发消息、新开对话；接上 MCP 后它也能往外派活。',
    places: [{ id: 'config', label: 'Codex 应用和 codex 命令行（共用这一份）', kind: 'toml', surface: 'both', file: '~/.codex/config.toml', restart: '在 Codex 里新开一个对话' }] },
  { id: 'deepseek', name: 'DeepSeek Harness', short: 'DSH', color: '#6f8dff', letter: 'D', receive: 'cli',
    blurb: 'DeepSeek 的编程 agent。Pigeon 用它自带的命令行在后台跑活、取回回信，不用改它的配置。',
    places: [{ id: 'mcp', label: 'DeepSeek Harness 的 MCP 设置（可选）', kind: 'manual', surface: 'desktop', optional: true, how: '想让它也能往外派活：在它的 MCP 设置里加一个命令行服务，命令填下面这条。它的配置文件在哪没有公开说明，Pigeon 不替你改。' }] },
  { id: 'antigravity', name: 'Antigravity', short: 'AGY', color: '#8ab4f8', letter: 'A', receive: 'cli',
    blurb: 'Google 的编程 agent。Pigeon 经它的命令行 agy 或应用派活；接上 MCP 后它也能往外派活。',
    places: [{ id: 'config', label: 'Antigravity 应用', kind: 'json', surface: 'desktop', file: '~/.gemini/config/mcp_config.json', restart: '在 Antigravity 里新开一个对话' }] },
  { id: 'cursor', name: 'Cursor', short: 'Cursor', color: '#c3c7d1', letter: 'Cu', receive: 'none',
    blurb: '编辑器里的 agent。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进 Cursor。',
    places: [{ id: 'config', label: 'Cursor（编辑器和 cursor-agent 命令行共用）', kind: 'json', surface: 'both', file: '~/.cursor/mcp.json', restart: '在 Cursor 里新开一个对话' }] },
  { id: 'gemini', name: 'Gemini CLI', short: 'Gemini', color: '#4f8df5', letter: 'G', receive: 'none',
    blurb: 'Google 的命令行 agent。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进它。',
    places: [{ id: 'config', label: 'Gemini CLI', kind: 'json', surface: 'cli', file: '~/.gemini/settings.json', restart: '重新打开 gemini' }] },
  { id: 'windsurf', name: 'Windsurf', short: 'Windsurf', color: '#2fb8a3', letter: 'W', receive: 'none',
    blurb: '编辑器里的 agent（Cascade）。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进它。',
    places: [{ id: 'config', label: 'Windsurf', kind: 'json', surface: 'desktop', file: '~/.codeium/windsurf/mcp_config.json', restart: '在 Windsurf 的 MCP 面板里点刷新' }] },
  { id: 'copilot', name: 'GitHub Copilot（VS Code）', short: 'Copilot', color: '#a371f7', letter: 'Co', receive: 'none',
    blurb: 'VS Code 里 Copilot 的 agent 模式。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进它。',
    places: [{ id: 'config', label: 'VS Code（用户级 MCP 配置）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Code/User/mcp.json', restart: '在 VS Code 里打开 Copilot 的 agent 模式，服务列表里会出现 pigeon' }] },
  { id: 'cline', name: 'Cline', short: 'Cline', color: '#e6b34a', letter: 'Cl', receive: 'none',
    blurb: 'VS Code 里的 Cline 插件。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进它。',
    places: [{ id: 'config', label: 'Cline（VS Code 插件）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json', restart: '在 Cline 的 MCP 面板里重新连一下' }] },
];

export const WRAPPER = '/Users/you/.pigeon/pigeon-mcp';
const CONTAINER = { copilot: 'servers' };

// 示例原文：Cursor 里已经有别的服务和注释，VS Code 的有 inputs，Gemini CLI 的是空文件，Codex 的有别的表
export const FILES = {
  '~/.cursor/mcp.json': '{\n  // 我自己的\n  "mcpServers": {\n    "figma": { "command": "npx", "args": ["figma-mcp"] }\n  }\n}\n',
  '~/Library/Application Support/Code/User/mcp.json': '{\n\t"servers": {},\n\t"inputs": []\n}\n',
  '~/.codex/config.toml': 'model = "gpt-5.5"\n\n# 我的服务\n[mcp_servers.node_repl]\ncommand = "node"\n',
  '~/Library/Application Support/Claude/claude_desktop_config.json': '{\n  "preferences": {\n    "quickEntryShortcut": "off"\n  }\n}\n',
};

const indentOf = t => (/\n(\t+)"/.test(t) ? '\t' : '  ');
// 演示用：往 JSON 文字里加一项（不处理所有写法，够演示的几个样子用）
export function demoAfter(f, p, before) {
  const args = ['--client', f.id, '--place', p.id];
  if (p.kind === 'toml') return `${before ? before + (before.endsWith('\n') ? '\n' : '\n\n') : ''}[mcp_servers.pigeon]\ncommand = "${WRAPPER}"\nargs = [${args.map(a => JSON.stringify(a)).join(', ')}]\n`;
  const key = CONTAINER[f.id] || 'mcpServers', u = before ? indentOf(before) : '  ';
  const entry = (pad) => `${pad}"pigeon": {\n${pad}${u}${f.id === 'copilot' ? `"type": "stdio",\n${pad}${u}` : ''}"command": "${WRAPPER}",\n${pad}${u}"args": [${args.map(a => JSON.stringify(a)).join(', ')}]\n${pad}}`;
  if (!before || !before.trim()) return `{\n${u}"${key}": {\n${entry(u + u)}\n${u}}\n}\n`;
  const empty = new RegExp(`("${key}":\\s*)\\{\\}`), open = new RegExp(`("${key}":\\s*\\{)`);
  if (empty.test(before)) return before.replace(empty, (_, a) => `${a}{\n${entry(u + u)}\n${u}}`);
  if (open.test(before)) {
    // 加在容器最后一项后面：找到容器的右括号（演示的原文里容器后面就是根对象的右括号或别的键）
    const i = before.search(open), close = before.indexOf(`\n${u}}`, i);
    return before.slice(0, close) + ',\n' + entry(u + u) + before.slice(close);
  }
  const last = before.lastIndexOf('}');
  const body = before.slice(0, last).replace(/\s*$/, '');
  return `${body},\n${u}"${key}": {\n${entry(u + u)}\n${u}}\n}\n`;
}

const H = 3600e3;
// 演示里本来就添加了的几家（和 mock.js 的接入一致）、几笔改动
export function demoAgents(now = Date.now()) {
  const added = { claude: ['plugin'], codex: ['config'], deepseek: [], antigravity: [], cursor: ['config'] };
  const seen = { codex: { at: now - 0.3 * H, clientName: 'codex-mcp-client', clientVersion: '0.98.0', place: 'config' }, cursor: { at: now - 26 * H, clientName: 'cursor-vscode', clientVersion: '2.1.4', place: 'config' } };
  return {
    wrapper: WRAPPER,
    agents: CATALOG.map(f => ({
      ...f, detected: ['claude', 'codex', 'deepseek', 'antigravity', 'cursor', 'copilot', 'gemini'].includes(f.id),
      added: added[f.id] ? { at: now - 72 * H, places: added[f.id], by: 'migrated' } : null,
      prefs: { send: f.id === 'cursor' ? 'yes' : 'ask', read: f.id === 'codex' ? 'masked' : 'off' },
      seen: seen[f.id] || null,
      status: Object.fromEntries(f.places.map(p => [p.id, p.kind === 'manual' ? { kind: 'manual' } : { kind: p.kind, file: p.file, present: (added[f.id] || []).includes(p.id) }])),
    })),
    custom: [],
    other: { id: 'other', name: '别的支持 MCP 的客户端' },
  };
}

export function demoChanges(now = Date.now()) {
  const cursorBefore = FILES['~/.cursor/mcp.json'], cursorF = CATALOG.find(f => f.id === 'cursor');
  const cursorAfter = demoAfter(cursorF, cursorF.places[0], cursorBefore);
  const tomlBefore = FILES['~/.codex/config.toml'], codexF = CATALOG.find(f => f.id === 'codex');
  return [
    { id: '20261203-101500-a1b2c3', at: now - 26 * H, file: '~/.cursor/mcp.json', why: '添加 Cursor：在「Cursor（编辑器和 cursor-agent 命令行共用）」的配置里加上 Pigeon MCP', agent: 'cursor', op: 'add', effect: 'add', now: 'changed',
      beforeText: cursorBefore, afterText: cursorAfter, currentText: cursorAfter.replace('"figma-mcp"', '"figma-mcp", "--dark"') },
    { id: '20261202-093000-d4e5f6', at: now - 49 * H, file: '~/.codex/config.toml', why: '添加 Codex：在「Codex 应用和 codex 命令行（共用这一份）」的配置里加上 Pigeon MCP', agent: 'codex', op: 'add', effect: 'add', now: 'same',
      beforeText: tomlBefore, afterText: demoAfter(codexF, codexF.places[0], tomlBefore) },
    { id: '20261202-092900-0a0b0c', at: now - 49.1 * H, file: '~/.codex/hooks.json', why: '打开“接收 Codex 自己的事件”：在 hooks.json 里加上 8 条指向 Pigeon 转发脚本的回调', agent: 'codex', op: 'add', effect: 'add', kind: 'hooks', now: 'same',
      beforeText: null, afterText: '{\n  "hooks" : {\n    "Stop" : [\n      { "hooks" : [ { "command" : "\\"/Users/you/.pigeon/codex-hook.sh\\"", "type" : "command" } ] }\n    ]\n  }\n}' },
    { id: '20261128-180000-9f9f9f', at: now - 150 * H, file: '~/.gemini/config/mcp_config.json', why: '0.5.0 之前 Pigeon 改这个文件前留的备份（原来放在文件旁边，叫 .pigeon-bak）', agent: '', op: 'legacy', effect: '', kind: 'legacy', now: 'unknown',
      beforeText: '', afterText: null, currentText: '' },
  ];
}
