// 由 core/src/lib/catalog.mts 生成，请勿直接修改。
import { windows, roaming, mcpArgs } from './windows.mjs';
// 能接进 Pigeon 的 agent：一家一份描述。接入页的“添加 agent”、改配置、认 MCP 客户端的身份都按这份走，
// 以后多接一家只在这里加一份。
//
// 一家（family）可以有几个“位置”（place）：同一家的命令行和桌面应用配置分开时各算一个位置，身份算同一家。
// 位置的 kind：
//   json   往一个 JSON（可以带注释）文件的某个对象里加一项 "pigeon": {...}
//   toml   往 TOML 文件里加一张 [mcp_servers.pigeon] 表（Codex）
//   manual Pigeon 不替你改文件：给出命令或那几行，你自己加（Claude Code 的插件、DeepSeek Harness 桌面应用的 MCP 设置；
//          Pigeon 自己起 DSH 时用 --patch 带上 Pigeon MCP，见 agents.mjs 的 ensureDshPatch，不算在这里）
// 路径里的 ~ 是 HOME，$CODEX_HOME、$COPILOT_HOME 默认是 ~/.codex、~/.copilot。
//
// receive：codex-app 经 Codex 应用，cli 经命令行，text 仅本机单次文本，claude-code 本机文本或带目录的只读、可改，acp 按需启用的本机会话，none 还不能接活。
// clientNames：MCP 握手时 clientInfo.name 里出现这些字就认成这一家（配置里没写 --client 时才用得上）。
import os from 'node:os';
import path from 'node:path';
import { acpPlace, grokAcpPlace } from './acp-agents.mjs';
export const CATALOG = [
    {
        id: 'claude', name: 'Claude Code', short: 'Claude', color: '#d97757', letter: 'C',
        blurb: 'Claude Code 插件和 Claude 桌面应用的 MCP 可往外派活。另可启用 Claude Code 命令行，在本机接活，能只读或修改你指定的项目目录。',
        receive: 'claude-code', clientNames: ['claude-code', 'claude code', 'claude-ai', 'claude'],
        detect: { apps: ['Claude.app'], bins: ['claude'], dirs: ['~/.claude'] },
        places: [
            { id: 'plugin', label: 'Claude Code 插件（桌面版与 CLI）', kind: 'manual', surface: 'cli',
                how: '通过 Pigeon 插件派活。指挥只在命中分派规则时收到简短提示。',
                commands: ['/plugin marketplace add <Pigeon 应用里的插件目录>', '/plugin install pigeon@pigeon'] },
            { id: 'desktop', label: 'Claude 桌面应用（聊天）', kind: 'json', surface: 'desktop',
                file: '~/Library/Application Support/Claude/claude_desktop_config.json', container: ['mcpServers'],
                detect: { apps: ['Claude.app'] }, restart: '退出 Claude 桌面应用再打开' },
            { id: 'cli', label: '通过 Claude Code 命令行接活', kind: 'manual', surface: 'cli', optional: true,
                how: '使用 Claude Code 自己的登录状态。不带目录时只处理文字，带目录时默认只读，可改要你选择。不能运行命令，不修改客户端配置。' },
        ],
    },
    {
        id: 'codex', name: 'Codex', short: 'Codex', color: '#3fc7a4', letter: 'X',
        blurb: 'OpenAI 的编程 agent。Pigeon 能给它的对话发消息、新开对话；接上 MCP 后它也能往外派活。',
        receive: 'codex-app', clientNames: ['codex'],
        detect: { apps: ['ChatGPT.app', 'Codex.app'], bins: ['codex'], dirs: ['$CODEX_HOME'] },
        places: [
            { id: 'config', label: 'Codex 应用和 codex 命令行（共用这一份）', kind: 'toml', surface: 'both',
                file: '$CODEX_HOME/config.toml', table: ['mcp_servers', 'pigeon'], restart: '在 Codex 里新开一个对话' },
        ],
    },
    {
        id: 'deepseek', name: 'DeepSeek Harness', short: 'DSH', color: '#6f8dff', letter: 'D',
        blurb: 'DeepSeek 的编程 agent。Pigeon 用它自带的命令行在后台跑活、取回回信，启动时自动带上 Pigeon MCP，不用改它的配置。',
        receive: 'cli', clientNames: ['deepseek', 'dsh'],
        detect: { apps: ['DeepSeek Harness.app'], bins: ['dsh'], dirs: ['~/.dsh'] },
        places: [
            { id: 'mcp', label: 'DeepSeek Harness 桌面应用的 MCP（可选）', kind: 'manual', surface: 'desktop', optional: true,
                how: 'Pigeon 派给它的活会自动带上 MCP。要让你在 DeepSeek Harness 桌面应用里开的对话也能派活，在它的 MCP 设置里加一个命令行服务，命令填下面这条。',
                commands: ['<入口> --client deepseek --place mcp'] },
        ],
    },
    {
        id: 'antigravity', name: 'Antigravity', short: 'AGY', color: '#8ab4f8', letter: 'A',
        blurb: 'Google 的编程 agent。Pigeon 经它的命令行 agy 或应用派活；接上 MCP 后它也能往外派活。',
        receive: 'cli', clientNames: ['antigravity', 'agy', 'jetski'],
        detect: { apps: ['Antigravity.app'], bins: ['agy'], dirs: ['~/.gemini/antigravity'] },
        places: [
            { id: 'config', label: 'Antigravity 应用', kind: 'json', surface: 'desktop',
                file: '~/.gemini/config/mcp_config.json', container: ['mcpServers'], restart: '在 Antigravity 里新开一个对话' },
        ],
    },
    {
        id: 'cursor', name: 'Cursor / Grok Build', short: 'Cursor', color: '#c3c7d1', letter: 'Cu',
        blurb: 'Cursor 和 Grok Build 可经 MCP 派活。手动选择本机 ACP 接活入口后，也可接收单轮任务。',
        receive: 'acp', clientNames: ['cursor'],
        detect: { apps: ['Grok Build.app', 'Cursor.app', 'Grok Build Nightly.app', 'Cursor Nightly.app'], bins: ['cursor'], dirs: ['~/.cursor'] },
        places: [
            { id: 'config', label: 'Cursor / Grok Build 正式版 MCP', kind: 'json', surface: 'both',
                file: '~/.cursor/mcp.json', container: ['mcpServers'], restart: '在 Cursor 或 Grok Build 里新开一个对话' },
            acpPlace('cursor'),
            grokAcpPlace(),
        ],
    },
    {
        id: 'gemini', name: 'Gemini CLI', short: 'Gemini', color: '#4f8df5', letter: 'G',
        blurb: 'Gemini CLI 经 MCP 派活，也可启用 ACP 在本机接活。',
        receive: 'acp', clientNames: ['gemini-cli', 'gemini'],
        detect: { bins: ['gemini'], files: ['~/.gemini/settings.json'] },
        places: [
            { id: 'config', label: 'Gemini CLI', kind: 'json', surface: 'cli',
                file: '~/.gemini/settings.json', container: ['mcpServers'], restart: '重新打开 gemini' },
            acpPlace('gemini'),
        ],
    },
    {
        id: 'windsurf', name: 'Windsurf', short: 'Windsurf', color: '#2fb8a3', letter: 'W',
        blurb: 'Windsurf 编辑器里的 agent（Cascade）。接上 MCP 后能当指挥、往外派活，不接活。',
        receive: 'none', clientNames: ['windsurf', 'cascade', 'codeium'],
        detect: { apps: ['Windsurf.app'], dirs: ['~/.codeium/windsurf'] },
        places: [
            { id: 'config', label: 'Windsurf', kind: 'json', surface: 'desktop',
                file: '~/.codeium/windsurf/mcp_config.json', container: ['mcpServers'], restart: '在 Windsurf 的 MCP 面板里点刷新' },
        ],
    },
    {
        id: 'copilot', name: 'GitHub Copilot', short: 'Copilot', color: '#a371f7', letter: 'Co',
        blurb: 'VS Code 和 Copilot CLI 可分别配置 MCP 派活，共用派活和读取权限。要在本机接活，请单独启用 Copilot CLI 的 ACP。',
        receive: 'acp', clientNames: ['visual studio code', 'vscode', 'copilot'],
        detect: { apps: ['Visual Studio Code.app'], bins: ['code', 'copilot'] },
        places: [
            { id: 'config', label: 'VS Code 编辑器 · MCP 派活', kind: 'json', surface: 'desktop',
                detect: { apps: ['Visual Studio Code.app'], bins: ['code'] },
                file: '~/Library/Application Support/Code/User/mcp.json', container: ['servers'], extra: { type: 'stdio' },
                restart: '在 VS Code 里打开 Copilot 的 agent 模式，服务列表里会出现 pigeon' },
            { id: 'cli-mcp', label: 'Copilot CLI · MCP 派活', kind: 'json', surface: 'cli', optional: true,
                detect: { bins: ['copilot'] },
                file: '$COPILOT_HOME/mcp-config.json', container: ['mcpServers'], extra: { tools: ['*'] },
                restart: '重新打开 Copilot CLI，用 /mcp 查看 pigeon' },
            { ...acpPlace('copilot'), label: 'Copilot CLI · ACP 本机接活' },
        ],
    },
    {
        id: 'opencode', name: 'OpenCode', short: 'OpenCode', color: '#928bd7', letter: 'O',
        blurb: '通过 OpenCode 命令行在本机接收 ACP 任务，使用它自己的模型和登录状态。',
        receive: 'acp', clientNames: [], detect: { bins: ['opencode'] },
        places: [
            acpPlace('opencode'),
        ],
    },
    {
        id: 'cline', name: 'Cline', short: 'Cline', color: '#e6b34a', letter: 'Cl',
        blurb: 'Cline CLI 和 VS Code 插件可分别接入 MCP。CLI 可单独启用 ACP，在本机分析任务。',
        receive: 'acp', clientNames: ['cline'],
        detect: { bins: ['cline'] },
        places: [
            { id: 'config', label: 'Cline（VS Code 插件）', kind: 'json', surface: 'desktop',
                file: '~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
                container: ['mcpServers'], restart: '在 Cline 的 MCP 面板里重新连一下' },
            { id: 'cli-config', label: 'Cline CLI · MCP 派活', kind: 'json', surface: 'cli', optional: true,
                file: '$CLINE_MCP_SETTINGS_PATH', container: ['mcpServers'], privateConfig: true, restart: '重新打开 Cline CLI' },
            acpPlace('cline'),
        ],
    },
    {
        id: 'qwen', name: 'Qwen Code', short: 'Qwen', color: '#7856d8', letter: 'Q',
        blurb: 'Qwen Code 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
        receive: 'acp', clientNames: ['qwen-code', 'qwen code'], detect: { bins: ['qwen'] },
        places: [
            { id: 'config', label: 'Qwen Code · MCP 派活', kind: 'json', surface: 'cli',
                file: '$QWEN_HOME/settings.json', container: ['mcpServers'], privateConfig: true, restart: '重新打开 Qwen Code' },
            acpPlace('qwen'),
        ],
    },
    {
        id: 'kilo', name: 'Kilo Code CLI', short: 'Kilo', color: '#a5b438', letter: 'K',
        blurb: 'Kilo Code CLI 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
        receive: 'acp', clientNames: ['kilocode', 'kilo code', 'kilo'], detect: { bins: ['kilo'] },
        places: [
            { id: 'config', label: 'Kilo Code CLI · MCP 派活', kind: 'json', surface: 'cli', commandArray: true,
                file: '$KILO_CONFIG_HOME/kilo.jsonc', container: ['mcp'], privateConfig: true, restart: '重新打开 Kilo Code CLI' },
            acpPlace('kilo'),
        ],
    },
    {
        id: 'kimi', name: 'Kimi Code', short: 'Kimi', color: '#4a90f7', letter: 'Ki',
        blurb: 'Kimi Code 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
        receive: 'acp', clientNames: ['kimi'], detect: { bins: ['kimi'] },
        places: [
            { id: 'config', label: 'Kimi Code · MCP 派活', kind: 'json', surface: 'cli',
                file: '$KIMI_CODE_HOME/mcp.json', container: ['mcpServers'], privateConfig: true, restart: '重新打开 Kimi Code' },
            acpPlace('kimi'),
        ],
    },
    {
        id: 'qoder', name: 'Qoder CLI', short: 'Qoder', color: '#2adb5c', letter: 'Qo',
        blurb: 'Qoder CLI 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
        receive: 'acp', clientNames: ['qoder'], detect: { bins: ['qodercli'] },
        places: [
            { id: 'config', label: 'Qoder CLI · MCP 派活', kind: 'json', surface: 'cli',
                file: '$QODER_CONFIG_DIR/settings.json', container: ['mcpServers'], privateConfig: true, restart: '重新打开 Qoder CLI' },
            acpPlace('qoder'),
        ],
    },
    {
        id: 'codebuddy', name: 'CodeBuddy Code', short: 'CodeBuddy', color: '#7b61ff', letter: 'Cb',
        blurb: 'CodeBuddy Code 可经 MCP 派活，也可启用 ACP，在本机分析任务。',
        receive: 'acp', clientNames: ['codebuddy'], detect: { bins: ['codebuddy'] },
        places: [
            { id: 'config', label: 'CodeBuddy Code · MCP 派活', kind: 'json', surface: 'cli',
                file: '$CODEBUDDY_CONFIG_DIR/.mcp.json', container: ['mcpServers'], privateConfig: true, restart: '重新打开 CodeBuddy Code' },
            acpPlace('codebuddy'),
        ],
    },
    {
        id: 'goose', name: 'Goose', short: 'Goose', color: '#b9a58c', letter: 'Go',
        blurb: 'Block 开源的 agent。启用 ACP 后在本机分析任务，每次操作都要询问，Pigeon 一律拒绝。',
        receive: 'acp', clientNames: [], detect: { bins: ['goose'] },
        places: [
            acpPlace('goose'),
        ],
    },
    {
        id: 'vibe', name: 'Mistral Vibe', short: 'Vibe', color: '#ff8205', letter: 'V',
        blurb: 'Mistral 开源的编程 agent。启用 ACP 后在本机分析任务，每次操作都要询问，Pigeon 一律拒绝。',
        receive: 'acp', clientNames: [], detect: { bins: ['vibe-acp'] },
        places: [
            acpPlace('vibe'),
        ],
    },
    {
        id: 'kiro', name: 'Kiro CLI', short: 'Kiro', color: '#9046ff', letter: 'Kr',
        blurb: 'Kiro CLI 可经 MCP 派活，不接活。',
        receive: 'none', clientNames: ['kiro'], detect: { bins: ['kiro-cli'] },
        places: [
            { id: 'config', label: 'Kiro CLI · MCP 派活', kind: 'json', surface: 'cli',
                file: '~/.kiro/settings/mcp.json', container: ['mcpServers'], privateConfig: true, restart: '重新打开 Kiro CLI' },
        ],
    },
    {
        id: 'droid', name: 'Factory Droid', short: 'Droid', color: '#d9763f', letter: 'Dr',
        blurb: 'Factory Droid 可经 MCP 派活，不接活。',
        receive: 'none', clientNames: ['droid', 'factory'], detect: { bins: ['droid'] },
        places: [
            { id: 'config', label: 'Factory Droid · MCP 派活', kind: 'json', surface: 'cli',
                file: '~/.factory/mcp.json', container: ['mcpServers'], privateConfig: true, restart: '重新打开 Factory Droid' },
        ],
    },
    {
        id: 'minimax', name: 'MiniMax', short: 'MiniMax', color: '#ec5265', letter: 'M',
        blurb: '仅限本机。mmx text chat 会把这次的文本交给 MiniMax，不能续聊、读写文件或使用工具。',
        receive: 'text', clientNames: [], detect: { bins: ['mmx'] }, places: [],
    },
];
// “别的支持 MCP 的客户端”：Pigeon 不替你写文件，只给出那几行。自己起的名字记成 x-<名字>
export const OTHER = { id: 'other', name: '别的支持 MCP 的客户端', color: '#9aa0a6', letter: '?' };
export const isCustomId = id => /^x-[a-z0-9-]{1,24}$/.test(String(id || ''));
export const customId = name => {
    const slug = String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    return slug ? `x-${slug}` : '';
};
export const familyOf = id => CATALOG.find(f => f.id === id) || null;
// 旧名字：dsh、agy 这些
const ALIAS = { dsh: 'deepseek', 'deepseek-harness': 'deepseek', agy: 'antigravity', 'claude-code': 'claude', 'claude-desktop': 'claude',
    vscode: 'copilot', 'qwen-code': 'qwen', kilocode: 'kilo', 'kimi-code': 'kimi', qodercli: 'qoder', 'mistral-vibe': 'vibe', 'kiro-cli': 'kiro', 'factory-droid': 'droid' };
export const canonId = v => {
    const s = String(v || '').trim().toLowerCase();
    if (!s)
        return '';
    if (familyOf(s))
        return s;
    if (Object.hasOwn(ALIAS, s))
        return ALIAS[s];
    if (isCustomId(s))
        return s;
    return '';
};
// 握手的 clientInfo.name → 哪一家。按描述里写的顺序找，长的词先比（“claude-code”比“claude”具体）
export function familyFromClientName(name) {
    const s = String(name || '').toLowerCase();
    if (!s)
        return '';
    let best = '', len = 0;
    for (const f of CATALOG)
        for (const n of f.clientNames || [])
            if (s.includes(n) && n.length > len) {
                best = f.id;
                len = n.length;
            }
    return best;
}
export const codexHomeDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
// Claude Code 的配置目录。用户可以用 CLAUDE_CONFIG_DIR 换地方
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : expand('~/.claude');
const configHomes = { KIMI_CODE_HOME: '~/.kimi-code', QODER_CONFIG_DIR: '~/.qoder', CODEBUDDY_CONFIG_DIR: '~/.codebuddy' };
export function expand(p) {
    const s = String(p || '');
    if (windows && s.startsWith('~/Library/Application Support/'))
        return path.join(roaming(), s.slice('~/Library/Application Support/'.length));
    if (s === '$CODEX_HOME' || s.startsWith('$CODEX_HOME/'))
        return path.join(codexHomeDir(), s.slice('$CODEX_HOME'.length));
    if (s === '$COPILOT_HOME' || s.startsWith('$COPILOT_HOME/')) {
        const dir = process.env.COPILOT_HOME || '~/.copilot';
        return path.resolve(dir === '~' || dir.startsWith('~/') ? expand(dir) : dir, s.slice('$COPILOT_HOME/'.length));
    }
    if (s === '$CLINE_MCP_SETTINGS_PATH') {
        const file = process.env.CLINE_MCP_SETTINGS_PATH?.trim();
        if (file)
            return path.resolve(file);
        const home = process.env.CLINE_DIR?.trim() || expand('~/.cline');
        const data = process.env.CLINE_DATA_DIR?.trim() || path.join(home, 'data');
        return path.resolve(data, 'settings/cline_mcp_settings.json');
    }
    if (s === '$QWEN_HOME/settings.json') {
        const dir = process.env.QWEN_HOME || '~/.qwen';
        return path.join(path.resolve(expand(dir)), 'settings.json');
    }
    if (s === '$KILO_CONFIG_HOME/kilo.jsonc') {
        const xdg = process.env.XDG_CONFIG_HOME;
        return path.join(path.isAbsolute(xdg || '') ? xdg : expand('~/.config'), 'kilo', 'kilo.jsonc');
    }
    // 这几家的配置目录都能用同名环境变量换地方
    const own = /^\$(KIMI_CODE_HOME|QODER_CONFIG_DIR|CODEBUDDY_CONFIG_DIR)\/(.+)$/.exec(s);
    if (own)
        return path.join(path.resolve(expand(process.env[own[1]]?.trim() || configHomes[own[1]])), own[2]);
    if (s === '~' || s.startsWith('~/'))
        return path.join(os.homedir(), s.slice(1));
    return s;
}
// 给人看的路径：HOME 换成 ~
export const tilde = p => { const h = os.homedir(); return p === h ? '~' : p.startsWith(h + path.sep) ? '~' + p.slice(h.length) : p; };
// 这一项写成什么。--client 是哪一家，--place 是哪个位置：服务端靠它认身份
export function entryValue(family, place, wrapper) {
    const args = [...mcpArgs(), '--client', family.id, '--place', place.id];
    if (place.commandArray)
        return { type: 'local', command: [wrapper, ...args], enabled: true };
    return { ...(place.extra || {}), command: wrapper, args };
}
export const serverName = 'pigeon';
// 给网页、命令行看的样子（不带函数，不带展开后的路径以外的东西）
export function publicFamily(f) {
    return {
        id: f.id, name: f.name, short: f.short, color: f.color, letter: f.letter, blurb: f.blurb, receive: f.receive,
        places: f.places.map(p => ({ id: p.id, label: p.label, kind: p.kind, surface: p.surface, optional: !!p.optional,
            ...(p.file ? { file: tilde(expand(p.file)) } : {}), ...(p.how ? { how: p.how } : {}), ...(p.restart ? { restart: p.restart } : {}) })),
    };
}
