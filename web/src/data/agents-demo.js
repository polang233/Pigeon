// 演示模式里的“接入 agent”：能添加的几家（和插件 plugin/scripts/lib/catalog.mjs 的描述一样，web/test/agents.test.mjs 对着查）、
// 示例的配置文件原文、几笔“改过的文件”。全是编的，路径用 /Users/you。
// 演示里加一项时的“改之后”用 demoAfter 粗略算一下（真的是插件的 cfgedit.mjs 按文字改，保留注释格式）。
// 描述里给人看的几句（一句介绍、位置的名字、怎么接、怎么生效）读的时候按统一的键取词（labels.js 的 catText），换了语言读到的就是新的；
// 下面写的是简体原文，和插件对着查的也是它。示例台账里的“为什么改”同样读的时候才取词。
import { t } from '../i18n.js';
import { catText, ACP_COMMANDS } from '../core/labels.js';
import { GROK_ACP_PLACE } from '../core/names.js';

const acpPlace = (optional = true) => ({ id: 'acp', label: '通过 ACP 接活', kind: 'manual', surface: 'cli', optional,
  how: '仅在本机新开一轮。使用命令行自身的登录和项目权限，Pigeon 不会批准额外的权限请求。' });

export const CATALOG = [
  { id: 'claude', name: 'Claude Code', short: 'Claude', color: '#d97757', letter: 'C', receive: 'claude-code',
    blurb: 'Claude Code 插件和 Claude 桌面应用的 MCP 可往外派活。另可启用 Claude Code 命令行，在本机接活，能只读或修改你指定的项目目录。',
    places: [
      { id: 'plugin', label: 'Claude Code 插件（桌面版与 CLI）', kind: 'manual', surface: 'cli', how: '通过 Pigeon 插件派活。指挥只在命中分派规则时收到简短提示。' },
      { id: 'desktop', label: 'Claude 桌面应用（聊天）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Claude/claude_desktop_config.json', restart: '退出 Claude 桌面应用再打开' },
      { id: 'cli', label: '通过 Claude Code 命令行接活', kind: 'manual', surface: 'cli', optional: true,
        how: '使用 Claude Code 自己的登录状态。不带目录时只处理文字，带目录时默认只读，可改要你选择。不能运行命令，不修改客户端配置。' },
    ] },
  { id: 'codex', name: 'Codex', short: 'Codex', color: '#3fc7a4', letter: 'X', receive: 'codex-app',
    blurb: 'OpenAI 的编程 agent。Pigeon 能给它的对话发消息、新开对话；接上 MCP 后它也能往外派活。',
    places: [{ id: 'config', label: 'Codex 应用和 codex 命令行（共用这一份）', kind: 'toml', surface: 'both', file: '~/.codex/config.toml', restart: '在 Codex 里新开一个对话' }] },
  { id: 'deepseek', name: 'DeepSeek Harness', short: 'DSH', color: '#6f8dff', letter: 'D', receive: 'cli',
    blurb: 'DeepSeek 的编程 agent。Pigeon 用它自带的命令行在后台跑活、取回回信，启动时自动带上 Pigeon MCP，不用改它的配置。',
    places: [{ id: 'mcp', label: 'DeepSeek Harness 桌面应用的 MCP（可选）', kind: 'manual', surface: 'desktop', optional: true, how: 'Pigeon 派给它的活会自动带上 MCP。要让你在 DeepSeek Harness 桌面应用里开的对话也能派活，在它的 MCP 设置里加一个命令行服务，命令填下面这条。' }] },
  { id: 'antigravity', name: 'Antigravity', short: 'AGY', color: '#8ab4f8', letter: 'A', receive: 'cli',
    blurb: 'Google 的编程 agent。Pigeon 经它的命令行 agy 或应用派活；接上 MCP 后它也能往外派活。',
    places: [{ id: 'config', label: 'Antigravity 应用', kind: 'json', surface: 'desktop', file: '~/.gemini/config/mcp_config.json', restart: '在 Antigravity 里新开一个对话' }] },
  { id: 'cursor', name: 'Cursor / Grok Build', short: 'Cursor', color: '#c3c7d1', letter: 'Cu', receive: 'acp',
    blurb: 'Cursor 和 Grok Build 可经 MCP 派活。手动选择本机 ACP 接活入口后，也可接收单轮任务。',
    places: [{ id: 'config', label: 'Cursor / Grok Build 正式版 MCP', kind: 'json', surface: 'both',
      file: '~/.cursor/mcp.json', restart: '在 Cursor 或 Grok Build 里新开一个对话' }, acpPlace(),
    { id: GROK_ACP_PLACE, label: '启用 Grok Build 2.x 本机接活', kind: 'manual', surface: 'cli', optional: true,
      how: '仅在没有原版 cursor-agent 时启用。使用 Grok Build 已登录的账户和 Grok 4.7。启用前请确认该账户已关闭自动充值和按需用量。' }] },
  { id: 'gemini', name: 'Gemini CLI', short: 'Gemini', color: '#4f8df5', letter: 'G', receive: 'acp',
    blurb: 'Gemini CLI 经 MCP 派活，也可启用 ACP 在本机接活。',
    places: [{ id: 'config', label: 'Gemini CLI', kind: 'json', surface: 'cli', file: '~/.gemini/settings.json', restart: '重新打开 gemini' }, acpPlace()] },
  { id: 'windsurf', name: 'Windsurf', short: 'Windsurf', color: '#2fb8a3', letter: 'W', receive: 'none',
    blurb: 'Windsurf 编辑器里的 agent（Cascade）。接上 MCP 后能当指挥、往外派活，不接活。',
    places: [{ id: 'config', label: 'Windsurf', kind: 'json', surface: 'desktop', file: '~/.codeium/windsurf/mcp_config.json', restart: '在 Windsurf 的 MCP 面板里点刷新' }] },
  { id: 'copilot', name: 'GitHub Copilot', short: 'Copilot', color: '#a371f7', letter: 'Co', receive: 'acp',
    blurb: 'VS Code 和 Copilot CLI 可分别配置 MCP 派活，共用派活和读取权限。要在本机接活，请单独启用 Copilot CLI 的 ACP。',
    places: [
      { id: 'config', label: 'VS Code 编辑器 · MCP 派活', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Code/User/mcp.json', restart: '在 VS Code 里打开 Copilot 的 agent 模式，服务列表里会出现 pigeon' },
      { id: 'cli-mcp', label: 'Copilot CLI · MCP 派活', kind: 'json', surface: 'cli', optional: true, file: '~/.copilot/mcp-config.json', restart: '重新打开 Copilot CLI，用 /mcp 查看 pigeon' },
      { ...acpPlace(), label: 'Copilot CLI · ACP 本机接活' },
    ] },
  { id: 'opencode', name: 'OpenCode', short: 'OpenCode', color: '#928bd7', letter: 'O', receive: 'acp',
    blurb: '通过 OpenCode 命令行在本机接收 ACP 任务，使用它自己的模型和登录状态。', places: [acpPlace(false)] },
  { id: 'cline', name: 'Cline', short: 'Cline', color: '#e6b34a', letter: 'Cl', receive: 'acp',
    blurb: 'Cline CLI 和 VS Code 插件可分别接入 MCP。CLI 可单独启用 ACP，在本机分析任务。',
    places: [
      { id: 'config', label: 'Cline（VS Code 插件）', kind: 'json', surface: 'desktop', file: '~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json', restart: '在 Cline 的 MCP 面板里重新连一下' },
      { id: 'cli-config', label: 'Cline CLI · MCP 派活', kind: 'json', surface: 'cli', optional: true, file: '~/.cline/data/settings/cline_mcp_settings.json', restart: '重新打开 Cline CLI' },
      acpPlace(),
    ] },
  { id: 'qwen', name: 'Qwen Code', short: 'Qwen', color: '#7856d8', letter: 'Q', receive: 'acp',
    blurb: 'Qwen Code 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
    places: [{ id: 'config', label: 'Qwen Code · MCP 派活', kind: 'json', surface: 'cli', file: '~/.qwen/settings.json', restart: '重新打开 Qwen Code' }, acpPlace()] },
  { id: 'kilo', name: 'Kilo Code CLI', short: 'Kilo', color: '#a5b438', letter: 'K', receive: 'acp',
    blurb: 'Kilo Code CLI 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
    places: [{ id: 'config', label: 'Kilo Code CLI · MCP 派活', kind: 'json', surface: 'cli', file: '~/.config/kilo/kilo.jsonc', restart: '重新打开 Kilo Code CLI' }, acpPlace()] },
  { id: 'kimi', name: 'Kimi Code', short: 'Kimi', color: '#4a90f7', letter: 'Ki', receive: 'acp',
    blurb: 'Kimi Code 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
    places: [{ id: 'config', label: 'Kimi Code · MCP 派活', kind: 'json', surface: 'cli', file: '~/.kimi-code/mcp.json', restart: '重新打开 Kimi Code' }, acpPlace()] },
  { id: 'qoder', name: 'Qoder CLI', short: 'Qoder', color: '#2adb5c', letter: 'Qo', receive: 'acp',
    blurb: 'Qoder CLI 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
    places: [{ id: 'config', label: 'Qoder CLI · MCP 派活', kind: 'json', surface: 'cli', file: '~/.qoder/settings.json', restart: '重新打开 Qoder CLI' }, acpPlace()] },
  { id: 'codebuddy', name: 'CodeBuddy Code', short: 'CodeBuddy', color: '#7b61ff', letter: 'Cb', receive: 'acp',
    blurb: 'CodeBuddy Code 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
    places: [{ id: 'config', label: 'CodeBuddy Code · MCP 派活', kind: 'json', surface: 'cli', file: '~/.codebuddy/.mcp.json', restart: '重新打开 CodeBuddy Code' }, acpPlace()] },
  { id: 'goose', name: 'Goose', short: 'Goose', color: '#b9a58c', letter: 'Go', receive: 'acp',
    blurb: 'Block 开源的 agent。启用 ACP 后在本机分析任务，每次操作都要询问，Pigeon 一律拒绝。',
    places: [acpPlace(false)] },
  { id: 'vibe', name: 'Mistral Vibe', short: 'Vibe', color: '#ff8205', letter: 'V', receive: 'acp',
    blurb: 'Mistral 开源的编程 agent。启用 ACP 后在本机分析任务，每次操作都要询问，Pigeon 一律拒绝。',
    places: [acpPlace(false)] },
  { id: 'kiro', name: 'Kiro CLI', short: 'Kiro', color: '#9046ff', letter: 'Kr', receive: 'none',
    blurb: 'Kiro CLI 可经 MCP 派活，不接活。',
    places: [{ id: 'config', label: 'Kiro CLI · MCP 派活', kind: 'json', surface: 'cli', file: '~/.kiro/settings/mcp.json', restart: '重新打开 Kiro CLI' }] },
  { id: 'droid', name: 'Factory Droid', short: 'Droid', color: '#d9763f', letter: 'Dr', receive: 'none',
    blurb: 'Factory Droid 可经 MCP 派活，不接活。',
    places: [{ id: 'config', label: 'Factory Droid · MCP 派活', kind: 'json', surface: 'cli', file: '~/.factory/mcp.json', restart: '重新打开 Factory Droid' }] },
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

const ANALYSIS = { cline: 'plan', qwen: 'plan', kilo: 'ask', kimi: 'plan', qoder: 'default', codebuddy: 'plan', goose: 'approve', vibe: 'ask' };
export const WRAPPER = '/Users/you/.config/pigeon/pigeon-mcp';

// 示例原文：Cursor 里已经有别的服务和注释，VS Code 的有 inputs，Gemini CLI 的是空文件，Codex 的有别的表
// （示例里的注释是演示内容，读的时候按界面语言取词）
export const FILES = {
  get '~/.cursor/mcp.json'() { return `{\n  // ${t('sample.agents.file.mine')}\n  "mcpServers": {\n    "figma": { "command": "npx", "args": ["figma-mcp"] }\n  }\n}\n`; },
  '~/Library/Application Support/Code/User/mcp.json': '{\n\t"servers": {},\n\t"inputs": []\n}\n',
  get '~/.codex/config.toml'() { return `model = "gpt-6.2-sol"\n\n# ${t('sample.agents.file.myServers')}\n[mcp_servers.node_repl]\ncommand = "node"\n`; },
  '~/Library/Application Support/Claude/claude_desktop_config.json': '{\n  "preferences": {\n    "quickEntryShortcut": "off"\n  }\n}\n',
};

const indentOf = t => (/\n(\t+)"/.test(t) ? '\t' : '  ');
// 演示用：往 JSON 文字里加一项（不处理所有写法，够演示的几个样子用）
export function demoAfter(f, p, before) {
  const args = ['--client', f.id, '--place', p.id];
  if (p.kind === 'toml') return `${before ? before + (before.endsWith('\n') ? '\n' : '\n\n') : ''}[mcp_servers.pigeon]\ncommand = "${WRAPPER}"\nargs = [${args.map(a => JSON.stringify(a)).join(', ')}]\n`;
  const editor = f.id === 'copilot' && p.id === 'config', kilo = f.id === 'kilo';
  const key = editor ? 'servers' : kilo ? 'mcp' : 'mcpServers', u = before ? indentOf(before) : '  ';
  const extra = editor ? '"type": "stdio"' : p.id === 'cli-mcp' ? '"tools": ["*"]' : '';
  const entry = pad => kilo
    ? `${pad}"pigeon": { "type": "local", "command": ${JSON.stringify([WRAPPER, ...args])}, "enabled": true }`
    : `${pad}"pigeon": {\n${pad}${u}${extra ? `${extra},\n${pad}${u}` : ''}"command": "${WRAPPER}",\n${pad}${u}"args": [${args.map(a => JSON.stringify(a)).join(', ')}]\n${pad}}`;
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
export function demoAgents(now = Date.now(), { fresh = false, grok = false, guide = false } = {}) {
  const added = guide ? {} : fresh ? { claude: ['plugin'], codex: [] } : { claude: ['plugin'], codex: ['config'], deepseek: [], antigravity: ['config'], cursor: ['config'] };
  const seen = fresh || guide ? {} : {
    codex: { at: now - 0.3 * H, clientName: 'codex-mcp-client', clientVersion: '0.98.0', place: 'config' },
    antigravity: { at: now - 4 * H, clientName: 'antigravity-mcp', clientVersion: '1.4.0', place: 'config' },
    cursor: { at: now - 26 * H, clientName: 'cursor-vscode', clientVersion: '2.1.4', place: 'config' },
  };
  const detectedList = guide ? ['claude', 'codex', 'cursor', 'deepseek', 'antigravity']
    : fresh ? ['claude', 'codex']
    : ['claude', 'codex', 'deepseek', 'antigravity', 'cursor', 'copilot', 'gemini', 'opencode', 'cline', 'qwen', 'kilo', 'minimax'];
  return {
    wrapper: WRAPPER,
    agents: CATALOG.map(f => ({
      ...f, detected: (f.id === 'cursor' && grok) || detectedList.includes(f.id),
      ...(f.id === 'claude' ? { claudeCode: { enabled: false, available: true, login: guide ? 'ok' : 'unknown', source: 'cli' } } : {}),
      // 示例里有 VS Code、没装 Copilot CLI。找得到编辑器不能说明能接活。
      ...(f.receive === 'acp' ? { acp: { enabled: !!added[f.id]?.includes('acp'),
        available: !fresh && !guide && f.id !== 'copilot' && !(f.id === 'cursor' && grok), command: ACP_COMMANDS[f.id],
        ...(ANALYSIS[f.id] ? { analysisMode: ANALYSIS[f.id] } : {}) } } : {}),
      ...(f.receive === 'text' && !fresh && !guide ? { login: 'ok' } : {}),
      added: added[f.id] ? { at: now - (fresh ? 0.1 : 72) * H, places: added[f.id], by: 'migrated' } : null,
      prefs: { send: !fresh && !guide && f.id === 'cursor' ? 'yes' : 'ask', read: !fresh && !guide && f.id === 'codex' ? 'masked' : 'off' },
      seen: seen[f.id] || null,
      status: Object.fromEntries(f.places.map(p => [p.id, p.id === GROK_ACP_PLACE ? { kind: 'manual', detected: grok, available: grok }
        : p.kind === 'manual' ? { kind: 'manual' } : { kind: p.kind, file: p.file,
          ...(f.id === 'copilot' ? { detected: !fresh && !guide && p.id === 'config' } : {}),
          ...(f.id === 'cline' && p.id === 'cli-config' ? { detected: !fresh && !guide } : {}), present: (added[f.id] || []).includes(p.id) }])),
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
