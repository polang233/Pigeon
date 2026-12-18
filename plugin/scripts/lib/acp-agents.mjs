// 只允许预先定义的本机命令。接收开启与否独立于 MCP，设置、消息、HTTP 都不能指定可执行文件或参数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const profiles = {
  cursor:   ['cursor-agent', 'acp'],
  gemini:   ['gemini', '--acp'],
  copilot:  ['copilot', '--acp', '--stdio'],
  opencode: ['opencode', 'acp'],
};

export const ACP_IDS = Object.keys(profiles);
export const isAcp = id => Object.hasOwn(profiles, id);
export const acpEnabled = (raw, id) => {
  const places = raw?.agents?.[id]?.added?.places;
  return isAcp(id) && Array.isArray(places) && places.includes('acp');
};

export function acpPlace(id) {
  return {
    id: 'acp', kind: 'manual', surface: 'cli', optional: id !== 'opencode',
    label: '通过 ACP 接活',
    how: '仅在本机新开一轮。使用命令行自身的登录和项目权限，Pigeon 不会批准额外的权限请求。',
    commands: [profiles[id].join(' ')],
  };
}

// 不在当前项目或相对 PATH 里找程序，避免自动探测时误执行同名脚本。
export function acpCommand(id) {
  if (!isAcp(id)) return null;
  const [name, ...args] = profiles[id];
  const dirs = process.env.PIGEON_BIN_DIRS != null ? process.env.PIGEON_BIN_DIRS.split(':') :
    [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.opencode/bin')];
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const command = path.join(dir, name);
    try {
      fs.accessSync(command, fs.constants.X_OK);
      if (fs.statSync(command).isFile()) return { command, args };
    } catch {}
  }
  return null;
}

export function acpStatus(raw, id) {
  if (!isAcp(id)) return null;
  return { enabled: acpEnabled(raw, id), available: !!acpCommand(id), command: profiles[id].join(' ') };
}
