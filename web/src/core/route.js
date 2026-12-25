// 分派规则怎么判、指挥按需查询的完整预览。纯函数，不碰 DOM（测试见 test/route.test.mjs）。
// 规则是给指挥看的建议：从上到下找第一条命中的；交给的那家额度低于 st.LOW 时，按“额度不够时”那一栏改派。
// 交给的正好是指挥自己：这条的意思是“指挥自己做”，不派出去，也不问用户（提示里写成“你自己做”）。
import { agOf, dvOf, isYou, askOn, nameOf, promptName, canTake, leadKeys, isLeadKey } from './names.js';
import { snoozeOf } from './snooze.js';
import { t } from '../i18n.js';

// 预置过的规则（现在 backend/adapt.js 的 seedRules 只写三条，其余是旧版写进设置的）在设置里存的是简体原文，按需生成的规则文本也使用原文。
// 显示时：规则还是预置那句话就按界面语言显示（rule.seed.*），用户改过的就照用户写的
export const SEED_WHEN = {
  'pigeon-image': '生成图片或插画',
  'seed-image': '生图、改图（插画、图标、头图、像素图、抠图）',
  'seed-audio-make': '做声音：音效、提示音、配乐、配音、语音（要能听成品）',
  'seed-audio': '听音频、分析音频：有几段、有没有爆音、听感怎么样',
  'seed-create': '创作内容、设计新东西：文案、故事、起名、新界面、新玩法这类要创想的活',
  'seed-review': '复审、复核：让另一个 agent 再看一遍改动，审查可以宽松些',
  'seed-quick': '简单、要快的小活',
  'seed-plan': '规划、统筹、拆解任务：定方案、排步骤、把大活拆成几件分给别人',
};
export const whenOf = r => (r && SEED_WHEN[r.id] && r.when === SEED_WHEN[r.id] ? t(r.id === 'pigeon-image' ? 'assistant.imageLabel' : `rule.${r.id}`) : r?.when || '');

// 双引号可保留短语里的空格。空白、顿号、逗号、分号分开其他关键词。与 Claude 插件和 Swift 试算保持一致。
export const kwList = kw => String(kw || '').split('"').flatMap((x, i, parts) =>
  i % 2 && i < parts.length - 1 ? [x] : x.split(/[\s,，、;；]+/)).map(s => s.trim().toLowerCase()).filter(Boolean);
export const kwRe = r => {
  const w = kwList(r.kw);
  return w.length ? new RegExp(w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null;
};
export const qLeft = (st, k) => st.SUB[k]?.left;
export const lowQ = (st, k) => qLeft(st, k) != null && qLeft(st, k) < st.LOW;
// 现在能交给的对象：每台设备上开着、能接收的 agent
export const targets = st => Object.keys(st.DEV).flatMap(d => (st.CONN[d] || []).filter(canTake).map(c => `${c.a}@${d}`));
// 能把活交给它：设备还在，它开着、能接收
export const takes = (st, k) => !!k && !!st.DEV[dvOf(k)] && (st.CONN[dvOf(k)] || []).some(c => c.a === agOf(k) && canTake(c));
// 是不是发件人这个指挥自己：传 forLead 时只认 forLead 自己（且必须在指挥里）；没传时只有唯一指挥才算自己，多个指挥时不代为免确认
export const selfLead = (st, forLead = '') => {
  if (forLead) return isLeadKey(st, forLead) ? forLead : '';
  const ls = leadKeys(st);
  return ls.length === 1 ? ls[0] : '';
};
export const isSelf = (st, k, forLead = '') => {
  const me = selfLead(st, forLead);
  return !!k && !!me && k === me;
};
// 规则里交给的那家还算不算数：能接收的，或者就是发件人指挥自己（没传 forLead 时任一指挥也算可展示）。设备移除了、关了、不能接收又不是指挥，就不算
export const alive = (st, k, forLead = '') => {
  if (takes(st, k)) return true;
  if (forLead) return isSelf(st, k, forLead) && !!st.DEV[dvOf(k)];
  return isLeadKey(st, k) && !!st.DEV[dvOf(k)];
};

// 暂时停用中，新活不能给它。交给指挥自己的不算：自己做不是派活
export const resting = (st, k, forLead = '') => (!!k && !isSelf(st, k, forLead) && snoozeOf(st, agOf(k))) || null;
// 备用能不能顶上：还在、没停用
const spare = (st, r, forLead) => alive(st, r.fb, forLead) && !resting(st, r.fb, forLead);
// 这条规则现在走不走备用：停用中或额度不够，并且备用顶得上
export const usesFallback = (st, r, forLead = '') => (!!resting(st, r.to, forLead) || lowQ(st, r.to)) && spare(st, r, forLead);

// 一句任务走一遍规则，记下每一条是怎么判的：off 关着、miss 没命中、gone 交给的不在了、hit 命中、fb 命中但额度不够或暂时停用而改派、
// rest 命中但暂时停用又没有备用（到此为止，不往下找：由指挥自己做或另选，to 是空的）
export function routeOf(st, text, forLead = '') {
  const steps = [];
  for (const r of st.RULES) {
    if (!r.on) { steps.push({ r, st: 'off' }); continue; }
    const re = kwRe(r);
    if (!re || !re.test(text)) { steps.push({ r, st: 'miss' }); continue; }
    if (!alive(st, r.to, forLead)) { steps.push({ r, st: 'gone' }); continue; }
    const rest = resting(st, r.to, forLead);
    if (usesFallback(st, r, forLead)) { steps.push({ r, st: 'fb' }); return { r, to: r.fb, fb: true, rest, steps }; }
    if (rest) { steps.push({ r, st: 'rest' }); return { r, to: '', rest, steps }; }
    steps.push({ r, st: 'hit' });
    return { r, to: r.to, low: lowQ(st, r.to), steps };
  }
  return { r: null, steps };
}

// 发之前要不要问用户：规则写了问，或者交给别的电脑（不在本机）、并且协作的规矩里“跨设备发送前先问我”开着。
// 只在“发的人就是这个指挥自己、交给自己做”时才不问；目标恰好是另一个指挥时不能丢掉 ask
export const asks = (st, r, k, forLead = '') => !isSelf(st, k, forLead) && (!!r.ask || (dvOf(k) !== st.home && askOn(st, 'cross')));

// 契约里 POST /api/dispatch/suggest 的回答：{ rule, suggested, fb, ask }，给了 to 才有 kind（rule、quota、snooze、override、lead）。
// 命中的那家暂时停用中时带 snoozed；没有备用时 suggested 是空串。
// 应用那边跑同一份用例 tests/fixtures/dispatch-cases.json
// 停用中的那家没有备用、交给了别家，也算因为停用而改派；用户点了“这次照派”、还是交给它，算照规则
export const kindOf = (res, to) => !res.r ? 'lead'
  : res.rest ? (to === res.r.to ? 'rule' : !res.to || to === res.to ? 'snooze' : 'override')
  : res.to === to ? (res.fb ? 'quota' : 'rule') : 'override';
export function suggest(st, text, to, from = '') {
  const res = routeOf(st, text, from);
  const out = res.r ? { rule: res.r.id, suggested: res.to, fb: !!res.fb, ask: !!res.to && asks(st, res.r, res.to, from) } : { rule: '', suggested: '', fb: false, ask: false };
  if (res.rest) out.snoozed = res.r.to;
  if (to) out.kind = kindOf(res, to);
  return out;
}

// 完整规则预览。普通对话不附带全文。
// 没有 agent 指挥时没有提示可写，返回 null；没有一条开着、能交出去的规则时返回空串（不往提示里写）。
// forLead 指定写给哪一个指挥（agent@设备）：多个指挥时每个指挥各自的“你自己做”不同
export function promptText(st, forLead = '') {
  const me = forLead || leadKeys(st)[0] || '';
  if (!me) return null;
  const selfOf = k => isSelf(st, k, me);
  const ok = k => alive(st, k, me);
  // 提示是写给这个指挥看的：交给它自己的写成“你自己做”
  const who = k => (selfOf(k) ? '你自己做' : promptName(st, k));
  const lines = st.RULES.filter(r => r.on && r.when && ok(r.to)).map(r => {
    const self = selfOf(r.to);
    let v = `- ${r.when} → ${self ? '你自己做，不用交出去' : promptName(st, r.to)}`;
    const rest = resting(st, r.to, me), fbOK = ok(r.fb) && !resting(st, r.fb, me);
    if (rest) v += `。它暂时停用中${rest.reason ? `（${rest.reason}）` : ''}，${fbOK ? `先${selfOf(r.fb) ? '你自己做' : `交给 ${who(r.fb)}`}` : '先你自己做，或者另选一家'}`;
    else if (lowQ(st, r.to)) v += fbOK ? `。${self ? '你' : '它'}的额度现在只剩 ${qLeft(st, r.to)}%，先${selfOf(r.fb) ? '你自己做' : `交给 ${who(r.fb)}`}` : `。${self ? '你' : '它'}的额度现在只剩 ${qLeft(st, r.to)}%`;
    else if (selfOf(r.fb)) v += '。它额度不够时你自己做';
    const target = rest ? (fbOK ? r.fb : '') : r.to;
    if (target && asks(st, r, target, me)) v += '。发之前要用户确认';
    if (r.must && target) v += rest ? '。照做：停用期间按上述备用处理，用户明确指示优先'
      : self ? '。照做：这类活你自己做，除非用户明确说要交出去' : '。照做：用户的话里出现这类活就交给它，除非用户明确说不要';
    return v;
  });
  if (!lines.length) return '';
  const ask = [];
  if (askOn(st, 'cross')) ask.push(`- 往别的电脑派活，Pigeon 会先问用户，${st.settings?.crossTimeoutSec ?? 90} 秒没人点就不发`);
  // 拆活和转派前问用户要等统一的 MCP，接上应用的第一版里还不会这样问，就不往提示里写
  if (st.mode !== 'live') {
    if (askOn(st, 'split')) ask.push('- 一次拆成 3 件以上同时派出时，Pigeon 会先问用户');
    if (askOn(st, 'relay')) ask.push('- 接活的 agent 再往下转派时，Pigeon 会先问用户');
  }
  const must = st.RULES.some(r => r.on && r.when && r.must && ok(r.to));
  return `派活建议（Pigeon 写进来的${must ? '。标了“照做”的要照做，其余只是建议，由你判断' : '，只是建议，最后由你判断'}）：\n${lines.join('\n')}\n- 其他的你自己做，或者自己决定交给谁${ask.length ? '\n' + ask.join('\n') : ''}\n派活时附一句理由；没照上面的建议做，也说明为什么。`;
}
// 每个指挥各自的提示原文：{ "claude@local": "…", "codex@local": "…" }
export const promptTexts = st => Object.fromEntries(leadKeys(st).map(k => [k, promptText(st, k) || '']));
