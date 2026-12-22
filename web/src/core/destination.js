import { canTake } from './names.js';
import { t } from '../i18n.js';

// 频道名只组织历史。实际派发分别绑定设备、完整目录或目标设备的项目 id。
const windows = p => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p);
export function pathKey(path) {
  const p = String(path || '');
  if (!p) return '';
  if (windows(p)) return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return p.replace(/\/+$/, '') || '/';
}
const last = p => pathKey(p).split('/').pop().toLowerCase();
const stamp = (dev, path, project) => JSON.stringify([dev, pathKey(path), project]);
const valid = p => typeof p === 'string' && p && !/[\0\r\n]/.test(p);
const ordered = items => items.sort((a, b) => a.id.localeCompare(b.id));

// 远程只接受目标设备列出的项目。老设备有时只回传 id，这时用同设备的对话把 id 和目录对上。
// 目录不同但名字相同不能覆盖声明过的绑定，也不能由最近对话或数组位置决定。
export function destinations(st, ch, dev) {
  const paths = new Map();
  for (const p of ch?.paths || []) {
    if (p.dev === dev && valid(p.path)) paths.set(pathKey(p.path), p.path);
  }
  const out = new Map();
  const add = (path, project = '', name = '') => {
    const id = stamp(dev, path, project);
    out.set(id, { id, path, project, label: path || name || project });
  };
  if (st.DEV?.[dev]?.link === 'ssh') {
    // 对方的项目与当前频道独立。缺省目录由收件方决定。
    add('', '', t('chan.destination.peerDefault'));
    for (const p of st.DEV[dev].projects || []) if (valid(p.id)) add(p.path || '', p.id, p.name);
    return [...out.values()];
  }
  if (dev === st.home || st.mode !== 'live') {
    for (const path of paths.values()) add(path);
  } else {
    const projects = st.DEV?.[dev]?.projects || [];
    const known = new Map();
    for (const s of st.S || []) {
      if (s.dev !== dev || !s.projectId || !valid(s.cwd)) continue;
      if (!known.has(s.projectId)) known.set(s.projectId, new Map());
      known.get(s.projectId).set(pathKey(s.cwd), s.cwd);
    }
    for (const p of projects) {
      if (!valid(p.id) || projects.some(other => other !== p && other.id === p.id)) continue;
      const matches = known.get(p.id);
      const path = p.path || (matches?.size === 1 ? [...matches.values()][0] : '');
      if (!path && matches?.size > 1) continue;
      if (path && paths.has(pathKey(path))) add(path, p.id);
      else if (ch?.key && last(path || p.name || '') === (ch.conv ? ch.project.key : ch.key)) add(path, p.id, p.name);
    }
  }
  const choices = ordered([...out.values()]);
  const labels = choices.map(x => x.label);
  for (const option of choices) {
    if (labels.indexOf(option.label) !== labels.lastIndexOf(option.label)) option.label += ' · ' + option.project;
  }
  return choices;
}

export const sameSession = (st, m) => (st.S || []).find(s => s.dev === m.dev && s.agent === m.agent &&
  (m.endpoint ? (s.wireSession || s.id) === m.endpoint : s.id === m.session));

// 接入列表和设置会分别刷新，任一边已重新接入都要作废旧对话。
export function canResumeOpenCode(st, s) {
  const cfg = st.SRV?.agents?.opencode;
  if (st.mode !== 'live' || cfg?.resume !== true || s?.agent !== 'opencode' || s.dev !== st.home ||
      s.acpResume !== true || !s.stub || s.noResume || s.relay || !/^b-[0-9a-f]{10}$/.test(s.wireSession || s.id)) return false;
  const conn = st.CONN?.[st.home]?.find(c => c.a === 'opencode');
  const places = cfg.added?.places;
  if (!canTake(conn) || cfg.added === null || (places !== undefined && !(Array.isArray(places) && places.includes('acp')))) return false;
  const added = st.AGS?.list?.find(f => f.id === 'opencode')?.added;
  const since = Math.max(cfg.resumeSince ?? 0, cfg.added?.changedAt || 0, cfg.added?.at || 0, added?.changedAt || 0, added?.at || 0);
  return Number.isSafeInteger(s.acpCreated) && s.acpCreated > 0 && s.acpCreated >= since &&
    valid(s.cwd) && (s.cwd.startsWith('/') || windows(s.cwd)) && !/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(s.cwd);
}

export function openCodeInChannel(st, ch, s) {
  return canResumeOpenCode(st, s) && (!ch?.key || ch.conv || last(s.cwd) === ch.key) &&
    ch?.paths?.some(p => p.dev === st.home && pathKey(p.path) === pathKey(s.cwd));
}

// 已经选定过，包含“当时没有唯一选项”的情形，列表变化后都不能自动换项目。
export function destination(st, ch, m) {
  if (!m || m.agent === 'claude' || (m.session && !m.fresh)) return null;
  const ssh = st.DEV?.[m.dev]?.link === 'ssh';
  if (ssh && m.agent === 'minimax') return null;
  const choices = destinations(st, ch, m.dev);
  if (m.dev === st.home && !ch?.key && !choices.length && !m.destinationId) return null;
  const wanted = m.destinationId;
  const matching = ssh && ch?.key ? choices.filter(x => x.project && last(x.path || x.project) === (ch.conv ? ch.project?.key : ch.key)) : [];
  const selected = wanted === undefined ? (ssh ? (matching.length === 1 ? matching[0] : choices[0]) : choices.length === 1 ? choices[0] : null)
    : choices.find(x => x.id === wanted);
  const issue = selected ? '' : wanted ? 'changed' : choices.length ? 'choose' : 'missing';
  return { choices, selected, issue };
}

export function pinRecipient(st, ch, m) {
  if (!m || m.endpoint || m.destinationId !== undefined) return m;
  if (m.session && !m.fresh) {
    const s = sameSession(st, m);
    return { ...m, endpoint:s?.wireSession || m.session, sessionPath:pathKey(s?.cwd) };
  }
  const route = destination(st, ch, m);
  return route ? { ...m, destinationId:route.selected?.id || '' } : m;
}

// 一整批在第一个请求出去前检查。状态变动只要求重新确认受影响的目标。
export function recipientIssue(st, ch, m) {
  if (m.uncertain) return 'chan.order.checkFirst';
  if (m.dev !== st.home && st.DEV?.[m.dev]?.online === false) return 'chan.destination.offline';
  if (st.DEV?.[m.dev]?.link === 'ssh' && (m.session || m.endpoint)) return 'chan.destination.session';
  const resume = m.acpResume || (m.agent === 'opencode' && (m.session || m.endpoint));
  if (resume && (m.acpResume !== true || m.fresh !== false || !m.session)) return 'chan.destination.session';
  if (m.session && !m.fresh) {
    const s = sameSession(st, m);
    if (!s || s.noResume || s.relay || (m.sessionPath !== undefined && m.sessionPath !== pathKey(s.cwd))) return 'chan.destination.session';
    if (st.mode === 'live' && ch?.id && s.cwd && !st.ui?.chan?.extra?.[ch.id]?.includes(s.id) &&
        !(ch.paths || []).some(p => p.dev === s.dev && pathKey(p.path) === pathKey(s.cwd))) return 'chan.destination.session';
    if (resume && (!openCodeInChannel(st, ch, s) || (m.session !== s.id && m.session !== s.wireSession) ||
        m.cwd !== s.cwd)) return 'chan.destination.session';
    return '';
  }
  const route = destination(st, ch, m);
  return route?.issue ? 'chan.destination.' + route.issue : '';
}
