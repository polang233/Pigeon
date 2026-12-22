export function demoSshLoft(os) {
  const path = os === 'win' ? 'C:\\Work\\pigeon' : '/home/demo/Code/pigeon';
  return {
    os: os === 'win' ? 'win' : 'linux',
    projects: [{ id: path, path, name: 'pigeon' }],
    agents: [{ id: 'copilot', ready: true }, { id: 'deepseek', ready: true }, { id: 'codex', ready: false }],
  };
}
