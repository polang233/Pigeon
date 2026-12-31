// 由 core/src/lib/common/receiver-env.mts 生成，请勿直接修改。
import path from 'node:path';
import { isBand } from './text.mjs';
// 看护进程有时直接启动收件工具（如 mmx），不能等到 childAgentEnv 才隔离。
// 按用途列举，避免把新增的会话、凭据、脚本加载选项或 PIGEON_* 权限默认交给下游。
const sharedEnv = [
    'HOME', 'PATH', 'SHELL', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'TERM', 'TZ',
    'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'NO_COLOR',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
    'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
    'GIT_CEILING_DIRECTORIES', 'GIT_TERMINAL_PROMPT',
    'PIGEON_HOME', 'PIGEON_SETTINGS_FILE', 'PIGEON_PORT', 'PIGEON_SYSTEM_LANGS', 'PIGEON_NO_WAKE',
    'PIGEON_APP_RUNNING', 'PIGEON_POLL_MS', 'PIGEON_BIN_DIRS', 'PIGEON_APPS_DIRS',
    // 接活后仍可经 Pigeon 转派，查找工具时也要遵守原来的路径及显式禁用（空串）。
    'PIGEON_CODEX_BIN', 'PIGEON_DSH_BIN', 'PIGEON_AGY_BIN', 'PIGEON_AGY_AGENTAPI',
    'PIGEON_CLAUDE_BIN', 'PIGEON_MMX_BIN',
];
const receiverConfig = {
    codex: ['CODEX_HOME'],
    deepseek: ['DSH_HOME'],
    antigravity: ['PIGEON_AGY_HOME', 'PIGEON_AGY_CLI_HOME'],
    cursor: ['CURSOR_CONFIG_DIR'],
    gemini: ['GEMINI_CLI_HOME', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION'],
    copilot: ['COPILOT_HOME', 'GH_CONFIG_DIR'],
    opencode: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR'],
    cline: ['CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_MCP_SETTINGS_PATH'],
    qwen: ['QWEN_HOME', 'QWEN_INSTALL_ROOT', 'QWEN_INSTALL_BIN_DIR', 'QWEN_INSTALL_LIB_DIR'],
    kilo: ['KILO_CONFIG', 'KILO_CONFIG_DIR'],
    kimi: ['KIMI_CODE_HOME'],
    qoder: ['QODER_CONFIG_DIR'],
    codebuddy: ['CODEBUDDY_CONFIG_DIR'],
};
// 终端可以用本家环境变量登录。MCP 客户端注入的密钥和端点不能覆盖收件方自己的登录。
const terminalLogin = {
    codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'],
    deepseek: ['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL'],
    minimax: ['MINIMAX_API_KEY', 'MINIMAX_BASE_URL'],
    cursor: ['CURSOR_API_KEY'],
    gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS'],
    copilot: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
    opencode: ['OPENCODE_API_KEY'],
    cline: ['CLINE_API_KEY', 'CLINE_PROVIDER', 'CLINE_MODEL'],
    qwen: ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'DASHSCOPE_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    kilo: ['KILO_API_KEY'],
    kimi: ['KIMI_API_KEY'],
    qoder: ['QODER_PERSONAL_ACCESS_TOKEN'],
    codebuddy: ['CODEBUDDY_API_KEY', 'CODEBUDDY_AUTH_TOKEN'],
    vibe: ['MISTRAL_API_KEY'],
};
export function receiverEnv(agent, env = process.env, platform = process.platform) {
    // Windows 键名不分大小写，统一后只给 spawn 一份 Path。Unix 的两种代理拼写可同时存在。
    const source = platform === 'win32'
        ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v])) : env;
    const keys = [...sharedEnv];
    if (Object.hasOwn(receiverConfig, agent))
        keys.push(...receiverConfig[agent]);
    if (source.PIGEON_VIA_MCP !== '1' && Object.hasOwn(terminalLogin, agent))
        keys.push(...terminalLogin[agent]);
    const next = {};
    for (const k of keys)
        if (Object.hasOwn(source, k) && source[k] !== undefined)
            next[k] = source[k];
    return Object.assign(next, pigeonPathOverrides(next, platform));
}
// MCP 发件命令和收件工具都可能切换项目目录。相对地址在切换前固定，避免读写另一份设置或任务记录。
export function pigeonPathOverrides(env = process.env, platform = process.platform) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const next = {};
    const home = env.PIGEON_HOME?.trim();
    if (home && home !== '~' && !home.startsWith('~/') && !paths.isAbsolute(home))
        next.PIGEON_HOME = paths.resolve(home);
    if (env.PIGEON_SETTINGS_FILE && !paths.isAbsolute(env.PIGEON_SETTINGS_FILE)) {
        next.PIGEON_SETTINGS_FILE = paths.resolve(env.PIGEON_SETTINGS_FILE);
    }
    return next;
}
export function watcherEnv(agent, env = process.env) {
    // 已投递的队列只跟踪 Codex 的本地记录，不需要登录。Cursor 看护还要复查 Grok 安装。
    const next = receiverEnv(agent, env);
    if (!agent && env.CODEX_HOME !== undefined)
        next.CODEX_HOME = env.CODEX_HOME;
    if (agent === 'cursor' && env.GROK_HOME !== undefined)
        next.GROK_HOME = env.GROK_HOME;
    // 经 SSH 派到别的电脑时，看护进程只跑 ssh。代理的套接字地址不是密钥
    if (agent === 'ssh')
        for (const k of ['SSH_AUTH_SOCK', 'PIGEON_SSH_BIN'])
            if (env[k] !== undefined)
                next[k] = env[k];
    if (agent === 'deepseek' && env.PIGEON_MCP_SCRIPT !== undefined)
        next.PIGEON_MCP_SCRIPT = env.PIGEON_MCP_SCRIPT;
    return next;
}
// 只有能继续转派的收件进程才写入本次身份和唯一上游编号。
export function childAgentEnv(agent, id, env = process.env) {
    const next = receiverEnv(agent, env);
    next.PIGEON_WORKER_AGENT = agent;
    next[isBand(id) ? 'PIGEON_BAND' : 'PIGEON_TASK_ID'] = id;
    return next;
}
