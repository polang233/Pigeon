// Claude hook 与 MCP 共用规则匹配，分别给出各自可用的入口。
import { disabledAgent, leadsFromSettings } from './common.mjs';
import { claudeCodeEnabled } from './claude.mjs';
import { acpEnabled, isAcp } from './acp-agents.mjs';
import { familyOf } from './catalog.mjs';
import { receiverId, viaAgyCli } from './handoff.mjs';
import { snoozeOf, snoozeDetail, snoozeName } from './snooze.mjs';

export const kwList = kw => String(kw || '').split('"').flatMap((x, i, parts) =>
  i % 2 && i < parts.length - 1 ? [x] : x.split(/[\s,，、;；]+/)).map(s => s.trim().toLowerCase()).filter(Boolean);
export const hitsRule = (rule, text) => {
  const t = String(text || '').toLowerCase();
  return kwList(rule.kw).some(k => t.includes(k));
};

export function leadKeysOf(raw) {
  return [...new Set(leadsFromSettings(raw).filter(l => l.agent !== 'claude' || !l.place || l.place === 'plugin').map(leadKeyOf))];
}
export const leadKeyOf = lead => !lead?.agent || lead.kind === 'you' ? '' : `${lead.agent}@${lead.loft || 'local'}`;

const split = key => String(key).split('@');
export function targetName(key, names = {}) {
  const [a, d] = split(key);
  const where = d === 'local' ? '本机' : (names[d] || d);
  return `${where}的 ${familyOf(a)?.name || a}`;
}

// 与 Dispatch.suggest 一样，先排除失效目标，再按额度和备用目标判断。缓存不能授权。
export function ruleHits(rules, text, { raw = {}, self = '', alive = null, quota, low, includeSelf = false } = {}) {
  function available(key) {
    if (!key) return false;
    if (key === self) return true;
    const [a, d] = split(key);
    const family = familyOf(a);
    if (!d || !family || family.receive === 'none' || disabledAgent(raw, a, d)) return false;
    if (d !== 'local' && a !== 'codex') return false;
    if (a === 'claude' && (!claudeCodeEnabled(raw) || !Array.isArray(alive))) return false;
    if (isAcp(a) && !acpEnabled(raw, a)) return false;
    if (a === 'minimax' && !raw.agents?.minimax?.added) return false;
    return Array.isArray(alive) ? alive.includes(key) : !isAcp(a) && a !== 'minimax';
  }
  // 暂时停用中的不接新活；指挥自己做不是派活，不算
  const resting = key => (key && key !== self && snoozeOf(raw, split(key)[0])) || null;
  const hits = [];
  for (const [i, rule] of (Array.isArray(rules) ? rules : []).entries()) {
    if (!rule || rule.on === false || !hitsRule(rule, text) || !available(rule.to)) continue;
    const left = quota?.[rule.to];
    const rest = resting(rule.to), weak = !!rest || (Number.isFinite(left) && left < (low ?? raw.quota?.low ?? 20));
    const fallback = weak && available(rule.fb) && !resting(rule.fb);
    // 停用中又没有备用：照样算命中，由指挥自己做或另选，不往下找别的规则
    const to = fallback ? rule.fb : rule.to, none = !!rest && !fallback;
    if (includeSelf || to !== self) hits.push({ r: fallback ? { ...rule, to } : rule, i, fallback, self: to === self, ...(rest ? { rest: { key: rule.to, ...rest }, none } : {}) });
  }
  return hits;
}

// 用户明确不希望分工时，不从后文的任务关键词给出相反建议。这里仅控制提示，不代替授权检查。
export const stayLocal = text => /(?:请|这次|本次|你)?(?:不要|不用|禁止|别|不允许)(?:再|去|向外|继续)?(?:派活|派单|转派|外派|委派|分派|分工|转交|调用其他|调用其它|调用别的|交给其他|交给别的)|(?:只由你|你自己)(?:来)?(?:完成|处理|做)|\b(?:do not|don't|never)\s+(?:delegate|dispatch)\b/i.test(text);

// 首条优先。多件事同轮提出时，最多再提醒一个不同的接收方。
export function matchingRules(raw, cache, text, self) {
  if (stayLocal(text)) return [];
  const seen = new Set();
  const hits = ruleHits(raw.dispatch?.rules, text, { raw, self, includeSelf: true,
    alive: cache.alive, quota: cache.quota, low: cache.low });
  const picked = [];
  for (const h of hits) {
    if (seen.has(h.r.to)) continue;
    seen.add(h.r.to);
    picked.push(h);
    if (h.none || picked.length === 2 || (h.self && h.r.mode === 'must')) break;
  }
  return picked;
}

export function howTo(key, { mcp = false, image = false, raw = {} } = {}) {
  const [a, d] = split(key);
  if (d !== 'local') return mcp ? `pigeon_lofts 查项目，pigeon_new 用 loft=${d} 和 project，续聊用 pigeon_send。` : '用 pigeon:pigeon-post 查远程项目或对话。';
  if (!mcp && a === 'codex') return '新任务用 pigeon:codex-delegation，续聊用 pigeon:pigeon-post。'
    + (image ? '要成图时不要自己写脚本逐像素画，用户指定 SVG、CSS 等除外。' : '');
  const dest = receiverId(a);
  const route = mcp ? `pigeon_new agent=${dest}。` : `用 pigeon:pigeon-post（pigeon new --agent ${dest}）。`;
  if (isAcp(a)) return route + 'ACP 仅本机一轮，给 cwd，不指定模型或沙箱。';
  if (a === 'claude') return route + '只用 Claude Code CLI 接单次文本，不读文件、不续聊。';
  if (a === 'minimax') return route + '仅单次文本，不能读文件或用工具。';
  if (a === 'deepseek') return route + (mcp ? '只读复审用 sandbox=read-only。' : '只读复审加 --sandbox read-only。');
  if (a === 'antigravity') return route + (viaAgyCli(raw) ? 'agy 用 cwd 指向素材目录。' : '应用需打开，给文件绝对路径。');
  return route;
}

const IMAGE = /(画|生成|做|出|来|设计|绘制).{0,12}(图|插画|插图|配图|头图|海报|图标|头像|背景|贴图|素材|logo|壁纸|封面)|(插画|插图|配图|头图|像素图|像素画|贴图|抠图|去背景|透明背景)|\b(image|illustration|icon|sprite|logo|wallpaper|banner)s?\b/i;
export const wantsImage = text => IMAGE.test(String(text || ''));

export function hitLine({ r, i, fallback, self, rest, none }, { raw = {}, text = '', mcp = false } = {}) {
  const label = String(r.when || r.kw).replace(/\s+/g, ' ').slice(0, 60);
  const paused = rest && `${snoozeName(split(rest.key)[0])} 暂时停用中，${snoozeDetail(rest)}`;
  if (none) return `Pigeon 规则 ${i + 1}「${label}」：${paused}。没有可用的备用，你自己做或另选一家，不要派给它。`;
  const who = self ? '自己做' : '交给' + targetName(r.to, raw.devices?.names);
  const action = r.mode === 'must' ? `请${who}，用户明确指示优先` : `建议${who}，由你判断`;
  const ask = !self && (r.ask || (!r.to.endsWith('@local') && raw.post?.confirmRemote !== false));
  return `Pigeon 规则 ${i + 1}「${label}」${fallback ? (rest ? `（${paused}，改派）` : '（额度低，改派）') : ''}：${action}。`
    + (ask ? '先等用户确认。' : '')
    + (self ? '' : howTo(r.to, { mcp, raw, image: r.id === 'seed-image' || r.id === 'pigeon-image' || wantsImage(text) }));
}
