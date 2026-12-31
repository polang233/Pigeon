// 诊断、会话预览和助手输入共用的固定格式密钥规则。
const SECRET = /\b(?:npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b|xox[abprs]-[A-Za-z0-9-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

const wireKind = m => m.startsWith('npm_') ? 'npm token' : m.startsWith('gh') || m.startsWith('github_pat_') ? 'GitHub token' : m.startsWith('sk-') ? 'API key'
  : m.startsWith('AKIA') || m.startsWith('ASIA') ? 'AWS 密钥' : m.startsWith('-----BEGIN') ? '私钥' : 'Slack token';
export const secretsIn = v => String(v).match(SECRET) || [];
export const maskSecrets = v => String(v).replace(SECRET, m => `‹${wireKind(m)} 已打码›`);
