// 演示模式里的“接入 agent”：能添加的几家（和插件 plugin/scripts/lib/catalog.mjs 的描述一样，web/test/agents.test.mjs 对着查）、
// 示例的配置文件原文、几笔“改过的文件”。全是编的，路径用 /Users/you。
// 演示里加一项时的“改之后”用 demoAfter 粗略算一下（真的是插件的 cfgedit.mjs 按文字改，保留注释格式）。
// 描述里给人看的几句（一句介绍、位置的名字、怎么接、怎么生效）读的时候按统一的键取词（labels.js 的 catText），换了语言读到的就是新的；
// 下面写的是简体原文，和插件对着查的也是它。示例台账里的“为什么改”同样读的时候才取词。
import { t } from '../i18n.js';
import { catText } from '../core/labels.js';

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
    blurb: 'DeepSeek 的编程 agent。Pigeon 用它自带的命令行在后台跑活、取回回信，启动时自动带上 Pigeon MCP，不用改它的配置。',
    places: [{ id: 'mcp', label: 'DeepSeek Harness 桌面应用的 MCP（可选）', kind: 'manual', surface: 'desktop', optional: true, how: 'Pigeon 派给它的活会自动带上 Pigeon MCP，不用手动加。只有想让你自己在 DeepSeek Harness 桌面应用里开的对话也能往外派活，才需要在它的 MCP 设置里加一个命令行服务，命令填下面这条。' }] },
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
  { id: 'copilot', name: 'GitHub Copilot (VS Code)', short: 'Copilot', color: '#a371f7', letter: 'Co', receive: 'none',
    blurb: 'VS Code 里 Copilot 的 agent 模式。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进它。',
    places: [{ id: 'config', label: 'VS Code（用户级 MCP 配置）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Code/User/mcp.json', restart: '在 VS Code 里打开 Copilot 的 agent 模式，服务列表里会出现 pigeon' }] },
  { id: 'cline', name: 'Cline', short: 'Cline', color: '#e6b34a', letter: 'Cl', receive: 'none',
    blurb: 'VS Code 里的 Cline 插件。接上 MCP 后能当指挥、往外派活；Pigeon 还不能把活送进它。',
    places: [{ id: 'config', label: 'Cline（VS Code 插件）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json', restart: '在 Cline 的 MCP 面板里重新连一下' }] },
  { id: 'minimax', name: 'MiniMax', short: 'MiniMax', color: '#ec5265', letter: 'M', receive: 'text',
    blurb: '仅限本机。mmx text chat 会把这次的文本交给 MiniMax，不能续聊、读写文件或使用工具。', places: [] },
];
// 把描述里给人看的字换成读的时候才取词的 getter（照样能展开、能比对）
const textAt = (o, k, key) => { const text = o[k]; Object.defineProperty(o, k, { get: () => catText(key, text), enumerable: true, configurable: true }); };
for (const f of CATALOG) {
  textAt(f, 'blurb', `agents.${f.id}.blurb`);
  for (const p of f.places) {
    textAt(p, 'label', `agents.${f.id}.place.${p.id}`);
    for (const k of ['how', 'restart']) if (k in p) textAt(p, k, `agents.${f.id}.place.${p.id}.${k}`);
  }
}

export const WRAPPER = '/Users/you/.config/pigeon/pigeon-mcp';
const CONTAINER = { copilot: 'servers' };

// 示例原文：Cursor 里已经有别的服务和注释，VS Code 的有 inputs，Gemini CLI 的是空文件，Codex 的有别的表
// （示例里的注释是演示内容，读的时候按界面语言取词）
export const FILES = {
  get '~/.cursor/mcp.json'() { return `{\n  // ${t('sample.agents.file.mine')}\n  "mcpServers": {\n    "figma": { "command": "npx", "args": ["figma-mcp"] }\n  }\n}\n`; },
  '~/Library/Application Support/Code/User/mcp.json': '{\n\t"servers": {},\n\t"inputs": []\n}\n',
  get '~/.codex/config.toml'() { return `model = "gpt-5.5"\n\n# ${t('sample.agents.file.myServers')}\n[mcp_servers.node_repl]\ncommand = "node"\n`; },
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
// fresh：全新安装（演示的 ?fresh=1），只装了 Claude Code 和 Codex，两家是刚自动加上的，还没往别的应用的配置里写过东西
export function demoAgents(now = Date.now(), { fresh = false } = {}) {
  const added = fresh ? { claude: [], codex: [] } : { claude: ['plugin'], codex: ['config'], deepseek: [], antigravity: ['config'], cursor: ['config'] };
  const seen = fresh ? {} : {
    codex: { at: now - 0.3 * H, clientName: 'codex-mcp-client', clientVersion: '0.98.0', place: 'config' },
    antigravity: { at: now - 4 * H, clientName: 'antigravity-mcp', clientVersion: '1.4.0', place: 'config' },
    cursor: { at: now - 26 * H, clientName: 'cursor-vscode', clientVersion: '2.1.4', place: 'config' },
  };
  return {
    wrapper: WRAPPER,
    agents: CATALOG.map(f => ({
      ...f, detected: (fresh ? ['claude', 'codex'] : ['claude', 'codex', 'deepseek', 'antigravity', 'cursor', 'copilot', 'gemini', 'minimax']).includes(f.id),
      ...(f.receive === 'text' && !fresh ? { login: 'ok' } : {}),
      added: added[f.id] ? { at: now - (fresh ? 0.1 : 72) * H, places: added[f.id], by: 'migrated' } : null,
      prefs: { send: f.id === 'cursor' ? 'yes' : 'ask', read: f.id === 'codex' ? 'masked' : 'off' },
      seen: seen[f.id] || null,
      status: Object.fromEntries(f.places.map(p => [p.id, p.kind === 'manual' ? { kind: 'manual' } : { kind: p.kind, file: p.file, present: (added[f.id] || []).includes(p.id) }])),
    })),
    custom: [],
    other: { id: 'other', get name() { return catText('agents.other.name', '别的支持 MCP 的客户端'); } },
  };
}

export function demoChanges(now = Date.now()) {
  // 示例原文里有注释，跟着界面语言变：几份原文都是读的时候才算
  const cursorF = CATALOG.find(f => f.id === 'cursor'), codexF = CATALOG.find(f => f.id === 'codex');
  const cursorBefore = () => FILES['~/.cursor/mcp.json'], cursorAfter = () => demoAfter(cursorF, cursorF.places[0], cursorBefore());
  const tomlBefore = () => FILES['~/.codex/config.toml'];
  return [
    { id: '20261203-101500-a1b2c3', at: now - 26 * H, file: '~/.cursor/mcp.json', get why() { return t('demo.chg.add', { name: cursorF.name, place: cursorF.places[0].label }); }, agent: 'cursor', op: 'add', effect: 'add', now: 'changed',
      get beforeText() { return cursorBefore(); }, get afterText() { return cursorAfter(); }, get currentText() { return cursorAfter().replace('"figma-mcp"', '"figma-mcp", "--dark"'); } },
    { id: '20261202-093000-d4e5f6', at: now - 49 * H, file: '~/.codex/config.toml', get why() { return t('demo.chg.add', { name: codexF.name, place: codexF.places[0].label }); }, agent: 'codex', op: 'add', effect: 'add', now: 'same',
      get beforeText() { return tomlBefore(); }, get afterText() { return demoAfter(codexF, codexF.places[0], tomlBefore()); } },
    { id: '20261202-092900-0a0b0c', at: now - 49.1 * H, file: '~/.codex/hooks.json', get why() { return t('sample.agents.why.hooks', { n: 8 }); }, agent: 'codex', op: 'add', effect: 'add', kind: 'hooks', now: 'same',
      beforeText: null, afterText: '{\n  "hooks" : {\n    "Stop" : [\n      { "hooks" : [ { "command" : "\\"/Users/you/.config/pigeon/codex-hook.sh\\"", "type" : "command" } ] }\n    ]\n  }\n}' },
    { id: '20261128-180000-9f9f9f', at: now - 150 * H, file: '~/.gemini/config/mcp_config.json', get why() { return t('sample.agents.why.legacy'); }, agent: '', op: 'legacy', effect: '', kind: 'legacy', now: 'unknown',
      beforeText: '', afterText: null, currentText: '' },
  ];
}
