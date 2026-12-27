// 刘海面板（只在演示模式里画；应用里的刘海是原生的，见 mac/Notch）：两侧的状态、下沿的光带、展开后的五种样子（收起、悬停总览、等你处理、回信到了、快速派活），
// 等你的一队，光带上飞的信鸽。设置里关掉刘海后，同一个面板从菜单栏的鸽子图标展开。
// 等你的一队照 docs/DESIGN.md 的“重构前定下的事”：键盘只在面板展开、且鼠标在面板上或焦点在面板里时算数；
// 回车放行选中的那条，焦点在某个按钮上时回车就是按那个按钮；跨设备的倒计时到点就不发；暂停中放行的先排着。
import { whenOf, takes, routeOf } from '../core/route.js';
import { html, raw, bool, fill } from '../html.js';
import { t, tk, lazy, fmtNum } from '../i18n.js';
import { icon, Brand } from '../icons.js';
import { $, $$, patch, part, reduce } from '../dom.js';
import { AG, ST, TH, QK, SHORT, isAcp, agentName } from '../core/labels.js';
import { by, agOf, dvOf, shortDev, nameOf, levelsOf, qInfo, ruleById, askOn, online, secsLeft, agoZh, isCut, cutNote, canTake } from '../core/names.js';
import { latestReply } from '../core/island.js';
import { g, devIc, thinkPick, secretBody, secretNote } from './parts.js';
import { secretsIn } from '../core/secrets.js';
import { registerAll, onKey } from '../actions.js';
import { toast } from './toast.js';
import { askSnoozed, anySnoozed } from './snooze.js';
import { snoozeOf, snoozeText } from '../core/snooze.js';
import { DEVICES, geometry, earPlan, centerWidth, ringPlan, barsVisible, notchInfo, barList, overviewRows } from '../core/notch.js';
import { earLeftHTML, earRightHTML, ringHTML, barsHTML } from './notchparts.js';
import { doQ as doQueue, setFly } from './shared.js';

let store, st, ui, shownID, shownIndex;
const hudEl = () => $('#hud');

/* ---------- 面板里的几种样子（Mac 刘海与 Windows 悬浮胶囊共用） ---------- */
const pauseBtnOf = st => html`<button class="hbtn ${st.paused.all ? 'go' : 'no'}" type="button" data-action="pause">${icon(st.paused.all ? 'play' : 'pause')}${t(st.paused.all ? 'common.resume' : 'common.pauseAll')}</button>`;

// 页脚照原生面板（mac/Notch 的 HudFooter）：左边是全部暂停（快速派活、回信两页没有），右边是这一页的按钮，上面一条分隔线；
// 不放说明小字，也没有关闭按钮（原生面板靠移开鼠标或 Esc 收起）
const footOf = (st, trailing, pause = true) => html`<div class="acts hfoot"><span>${pause ? pauseBtnOf(st) : ''}</span><span>${trailing}</span></div>`;
const openBtnOf = (v, action = 'nav') => html`<button class="hbtn" type="button" data-action="${action}" data-v="${v}">${t('notch.open')}</button>`;
const assignBtnOf = (action = 'compose') => html`<button class="hbtn go" type="button" data-action="${action}">${icon('send')}${t('common.assign')}</button>`;

export function hudOverviewHTML(s, { openAction = 'nav', composeAction = 'compose', hudAction = 'hud', island = false } = {}) {
  const st = s.state;
  const live = overviewRows(st);
  // 发起的写明派出几件；派来的缩进，用发起方的颜色连一条线；发起方不在这一列里时写明是谁派的
  const row = ({ s: ses, depth, by: src, sent, last, rails }) => {
    const note = ses.state === 'error' ? ses.error : ses.note;
    const link = [sent ? t('notch.over.sent', { n: sent }) : '', src && !depth ? t('notch.over.from', { name: AG[src.agent]?.name || agentName(src.agent) }) : ''].filter(Boolean).join(' · ');
    return html`<div class="row${depth ? ' kid' : ''}${last ? ' last' : ''}" ${depth ? html`data-tip="${t('notch.over.fromIn', { name: AG[src.agent]?.name || agentName(src.agent), title: src.title })}" ` : ''}style="--d:${depth}${depth ? `;--by:var(--${src.agent})` : ''}">${rails.map(r => html`<i class="rail" style="--r:${r.depth};--by:var(--${r.a})"></i>`)}${g(ses.agent, 'sm', ses.state)}<div style="min-width:0"><b>${ses.title}</b><small>${AG[ses.agent]?.name || agentName(ses.agent)}${ses.dev === st.home ? '' : ' @ ' + (st.DEV[ses.dev]?.name || ses.dev)}${link ? html` · <em>${link}</em>` : ''}${note ? ` · ${note}` : ''}</small></div><span class="tag" style="color:${ST[ses.state][1]}">${ST[ses.state][0]}</span></div>`;
  };
  return html`${st.Q.length ? html`<button class="qbanner" type="button" data-action="${hudAction}" data-state="confirm"><span>${t('notch.over.waiting', { n: st.Q.length })}</span><span>›</span></button>` : ''}<h3><span>${t('notch.over.live')}</span><span>${fmtNum(live.length)}</span></h3>${live.length ? live.slice(0, 6).map(row) : (island ? html`<p class="isl-empty">${t('island.idle')}</p>` : '')}${live.length > 6 ? html`<button class="hbtn link" type="button" data-action="${openAction}" data-v="stage">${t('notch.over.more', { n: live.length - 6 })}</button>` : ''}
    ${footOf(st, html`${openBtnOf('stage', openAction)} ${assignBtnOf(composeAction)}`)}`;
}

export function hudReplyHTML(s, { replyId = '' } = {}) {
  const st = s.state;
  const r = latestReply(st, replyId); if (!r) return html`<h3><span>${t('hud.reply.empty')}</span></h3>`;
  const x = by(st, r.to)?.agent || 'unknown', y = by(st, r.from)?.agent || 'unknown';
  return html`<h3><span>${t('hud.state.reply')}</span><span>${t('time.justNow')}</span></h3><div class="route">${g(x, 'sm')}<b>${AG[x]?.name || agentName(x)}</b><span class="arr">→</span>${g(y, 'sm')}<b>${AG[y]?.name || agentName(y)}</b></div><div class="quote">${r.reply.split('\n').map((l, i) => html`${i ? raw('<br>') : ''}${l}`)}</div>
    ${footOf(st, html`<button class="hbtn" type="button" data-action="dismiss">${t('notch.over.gotIt')}</button> <button class="hbtn go" type="button" data-action="fwd">${t('notch.over.toLead')}</button>`, false)}`;
}

/* ---------- 快速派活：对象、模型、思考强度，几块分开画，打字时不重画输入框 ---------- */
export function hudCgridHTML(s) {
  const st = s.state;
  const target = s.target(), a = agOf(target), p = s.pickOf(target), lv = levelsOf(st, a, p.m);
  const rows = Object.keys(st.DEV).map(d => {
    const on = (st.CONN[d] || []).filter(canTake);
    return on.length ? html`<span class="lb">${shortDev(st, d)}</span><span class="chips">${on.map(c => { const k = `${c.a}@${d}`; return html`<button class="chip" type="button" data-action="target" data-k="${k}" aria-pressed="${bool(k === target)}">${g(c.a, 'sm')}${SHORT[c.a] || agentName(c.a)}</button>`; })}</span>` : '';
  });
  if (isAcp(a) || a === 'minimax' || a === 'claude') return html`<div class="tgrid" data-part="cgrid">${rows}
    <span class="lb">${a === 'claude' ? 'CLI' : isAcp(a) ? 'ACP' : 'mmx'}</span><span class="none" data-tip="${t(a === 'claude' ? 'agents.claude.scope' : isAcp(a) ? 'agents.acp.scope' : 'agents.minimax.blurb')}">${t(!takes(st, target) ? 'chan.pick.unavailable' : a === 'claude' ? 'agents.claude.once' : isAcp(a) ? 'agents.acp.once' : 'chan.singleText')}</span></div>`;
  const models = [...(st.MODELS[a] || []).map(([m]) => html`<button class="mchip" type="button" data-action="pick-model" data-m="${m}" aria-pressed="${bool(m === p.m)}">${m}</button>`),
    ...(st.MAGPIE.on ? st.MAGPIE.groups.map(([m, tip]) => html`<button class="mchip mg" type="button" data-action="pick-model" data-m="${m}" aria-pressed="${bool(m === p.m)}" data-tip="${t('hud.compose.magpieTip', { tip })}">${m}</button>`) : [])];
  const think = p.m.startsWith('group/') ? html`<span class="none">${t('hud.compose.magpieEffort')}</span>` : thinkPick(lv, p.t, 'pick-think');
  return html`<div class="tgrid" data-part="cgrid">${rows}<span class="lb">${t('compose.model')}</span><span class="mpick">${models}</span><span class="lb">${t('compose.effort')}</span><span>${think}</span></div>`;
}
// 规则建议给谁（和选中的不一样时给一个“选它”）
export function hudCsugHTML(s) {
  const st = s.state, ui = st.ui;
  const target = s.target(), rest = snoozeOf(st, agOf(target));
  const res = routeOf(st, ui.hud.draft, 'you');
  const k = takes(st, res.to) ? res.to : '';
  const warning = res.rest && !res.to ? t('snooze.try.none', { original: nameOf(st, res.r.to), detail: snoozeText(res.rest) })
    : rest ? t('snooze.on', { detail: snoozeText(rest) }) : '';
  const name = k && nameOf(st, k);
  const suggestion = !k ? '' : k === target ? t('hud.compose.ruleSelected', { name })
    : fill(t('hud.compose.ruleSuggestion'), { name, button: html`<button class="hbtn link" type="button" data-action="target" data-k="${k}">${t('hud.compose.pickSuggested')}</button>` });
  return html`<div data-part="csug">${warning ? html`<p class="csug warn">${warning}</p>` : ''}${suggestion ? html`<p class="csug">${suggestion}</p>` : ''}</div>`;
}
export function hudCfootHTML(s) {
  const st = s.state, ui = st.ui;
  const target = s.target(), d = dvOf(target), away = d !== st.home, msg = ui.hud.mode === 'msg' && by(st, ui.hud.session);
  const base = t(msg ? 'compose.toSession' : away ? 'compose.crossNew' : 'compose.localNew');
  const where = !takes(st, target) ? t('chan.pick.unavailable') : !online(st, d) ? t('compose.offline', { name: st.DEV[d]?.name || d })
    : away && askOn(st, 'cross') ? t('compose.confirmLater', { base }) : base;
  // 发到哪、要不要先确认，照原生放在“发出”的悬停提示里
  return html`<div class="acts hfoot" data-part="cfoot"><span></span><span><button class="hbtn" type="button" data-action="hud" data-state="idle">${t('common.cancel')}</button> <button class="hbtn go" type="button" data-action="send" data-tip="${where}">${icon('send')}${t('compose.send')}</button></span></div>`;
}
export function hudComposeHTML(s) {
  const st = s.state, ui = st.ui;
  const msg = ui.hud.mode === 'msg' && by(st, ui.hud.session);
  return html`<h3><span>${msg ? t('compose.titleTo', { title: msg.title }) : t(ui.hud.mode === 'new' && !ui.hud.auto ? 'hud.compose.newSession' : 'hud.state.compose')}</span></h3>${hudCgridHTML(s)}
    <input class="field" id="hud-input" data-action="draft" placeholder="${t('compose.placeholder')}" autocomplete="off" aria-label="${t('compose.text.aria')}" value="${ui.hud.draft}">${hudCsugHTML(s)}${hudCfootHTML(s)}`;
}

/* ---------- 等你的一队 ---------- */
const leftOf = (s, q, long) => t(long ? 'time.leftLong' : 'time.left', { n: secsLeft(q, s.clock()) });
// 一件展开后：跨设备写明发到哪台、原文、带了什么、倒计时；转派写明谁想转给谁、命中哪条规则；拆活列出拆成哪几件
function qDetailOf(s, q, x) {
  const st = s.state;
  const text = q.text || x.text;
  const jump = x.from.id === 'you' ? '' : html`<button class="hbtn link" type="button" data-action="jump" data-s="${x.from.id}">${icon('jump')}${t('queue.btn.jump')}</button>`;
  const no = html`<button class="hbtn no" type="button" data-action="qno" data-qid="${q.id}">${t('queue.btn.block')}</button>`;
  // 暂停中放行过的：只剩拦下
  const held = html`<div class="acts"><span>${jump}<em class="qpz">${t('tasks.step.paused')}</em></span><span>${no}</span></div>`;
  // 正文被截过：看不全，只给拦下
  const cut = isCut(q) && !q.paused ? html`<p class="snote">${icon('x')}<span>${cutNote(q)}</span></p><div class="acts"><span>${jump}</span><span>${no}</span></div>` : '';
  const release = () => {
    const secret = q.secrets?.length || secretsIn(text).length;
    const warn = st.settings.secrets === 'warn' && secret;
    const mask = st.settings.secrets === 'mask' && secret;
    return warn ? html`<button class="hbtn" type="button" data-action="qyes" data-qid="${q.id}" data-raw="1">${t('queue.btn.releaseRaw')}</button> <button class="hbtn go" type="button" data-action="qyes" data-qid="${q.id}" data-mask="1">${t('queue.btn.releaseMasked')}</button>` : html`<button class="hbtn go" type="button" data-action="qyes" data-qid="${q.id}"${mask ? html` data-mask="1"` : ''}>${t('queue.btn.release')}</button>`;
  };
  if (q.kind === 'cross') {
    const d = dvOf(x.to), ctx = x.t && x.t.ctx;
    const status = q.paused ? t('hud.queue.released') : html`<span data-deadline="${q.deadline}" data-long="1">${leftOf(s, q, true)}</span>`;
    const note = ctx ? fill(t('hud.queue.withContext', { n: Number((ctx.tokens / 1000).toFixed(1)) }), {
      context: ctx.files.length ? t('notch.queue.files', { n: ctx.files.length }) : t('hud.queue.contextText'), status,
    }) : status;
    return html`<div class="qd"><div class="route">${g(x.from.agent, 'sm')}<b>${AG[x.from.agent]?.name || agentName(x.from.agent)}</b><span class="arr">→</span>${g(agOf(x.to), 'sm')}<b>${AG[agOf(x.to)]?.name || agentName(agOf(x.to))}</b><span class="badge">${devIc(st, d)}${st.DEV[d]?.name || d}</span></div>
      ${q.fromDevice ? html`<p class="qnote">${t('conn.ssh.incoming', { name: q.fromDevice })}</p>` : ''}
      <div class="quote">${secretBody(st, text)}</div>${secretNote(st, text)}
      <p class="qnote">${note}</p>
      ${q.paused ? held : cut || html`<div class="acts"><span>${jump}</span><span>${no} ${release()}</span></div>`}</div>`;
  }
  if (q.kind === 'relay') {
    const r = q.rule && ruleById(st, q.rule);
    // 和跨设备那件一样显示全文、标出疑似密钥；有密钥（提醒模式）时给“原样放行 / 打码后放行”
    const from = t('notch.queue.fromIn', { name: AG[x.from.agent]?.name || agentName(x.from.agent), title: x.from.title });
    const autoBtn = st.mode === 'demo' ? html`<button class="hbtn link" type="button" data-action="qauto" data-qid="${q.id}" data-tip="${t('notch.queue.autoRelay.tip')}">${t('queue.btn.autoRelay')}</button>` : '';
    return html`<div class="qd"><p class="qline">${fill(t('notch.queue.relay'), { from, to: html`<b>${nameOf(st, x.to)}</b>` })}</p><div class="quote">${secretBody(st, text)}</div>${secretNote(st, text)}
      ${r ? html`<p class="qnote">${t('hud.queue.ruleMatch', { rule: whenOf(r) })}</p>` : ''}
      ${q.paused ? held : cut || html`<div class="acts"><span>${jump}${autoBtn}</span><span>${no} ${release()}</span></div>`}</div>`;
  }
  // 让 Claude Code 改文件：写明目录，每次都要点，没有“以后直接放行”
  if (q.kind === 'edit') {
    const from = x.from.id === 'you' ? (AG[x.from.agent]?.name || agentName(x.from.agent)) : t('notch.queue.fromIn', { name: AG[x.from.agent]?.name || agentName(x.from.agent), title: x.from.title });
    return html`<div class="qd"><p class="qline">${fill(t('notch.queue.edit'), { from, to: html`<b>${nameOf(st, x.to)}</b>` })}</p>
      <p class="qnote">${icon('folder')} ${q.project}</p><div class="quote">${secretBody(st, text)}</div>${secretNote(st, text)}
      ${q.paused ? held : cut || html`<div class="acts"><span>${jump}</span><span>${no} ${release()}</span></div>`}</div>`;
  }
  return html`<div class="qd"><p class="qline">${t('notch.queue.split', { title: x.from.title, n: x.parts.length })}</p><div class="qparts">${x.parts.map(([k, v]) => html`<div>${g(agOf(k), 'sm')}<b>${SHORT[agOf(k)] || agentName(agOf(k))}</b><span class="ell">${v}</span></div>`)}</div>
    ${q.paused ? held : html`<div class="acts"><span>${jump}</span><span>${no} <button class="hbtn go" type="button" data-action="qyes" data-qid="${q.id}">${t('queue.btn.releaseAll')}</button></span></div>`}</div>`;
}

export function hudQueueHTML(s, { openAction = 'nav', composeAction = 'compose', shown = null } = {}) {
  const st = s.state, ui = st.ui;
  if (!st.Q.length) return html`<div class="acts hempty"><span>${pauseBtnOf(st)}</span><span>${openBtnOf('stage', openAction)} ${assignBtnOf(composeAction)}</span></div>`;
  // 同一项前面插入或移走一件时，仍然展开正在核对的请求。
  const kept = shown && shown.index === ui.hud.q ? st.Q.findIndex(q => q.id === shown.id) : -1;
  const qSel = kept >= 0 ? kept : Math.max(0, Math.min(ui.hud.q, st.Q.length - 1)), now = s.clock();
  s.set('ui.hud.q', qSel, true);
  const it = (q, i) => {
    const x = qInfo(st, q), on = i === qSel, tos = x.parts ? x.parts.map(p => g(agOf(p[0]), 'sm')) : g(agOf(x.to), 'sm');
    const right = q.paused ? html`<em class="qpz">${t('hud.queue.paused')}</em>` : q.kind === 'cross' ? html`<em class="qleft" data-deadline="${q.deadline}">${leftOf(s, q)}</em>` : html`<em>${agoZh(q.created, now)}</em>`;
    return html`<div class="qi ${on ? 'on' : ''}"><button type="button" class="qh" data-action="hud-q" data-qid="${q.id}" aria-expanded="${bool(on)}"><i class="qk ${q.kind}">${QK[q.kind]}</i>${g(x.from.agent, 'sm')}<span class="arr">→</span><span class="tos">${tos}</span><span class="ell">${secretBody(st, x.title)}</span>${right}</button>${on ? qDetailOf(s, q, x) : ''}</div>`;
  };
  return html`<h3 data-tip="${t('hud.queue.keys')}"><span>${t('notch.queue.title', { n: st.Q.length })}</span></h3><div class="qlist">${st.Q.map(it)}</div>
    ${footOf(st, openBtnOf('tasks', openAction))}`;
}

const overviewHTML = () => hudOverviewHTML(store);
const replyHTML = () => hudReplyHTML(store);
const cgridHTML = () => hudCgridHTML(store);
const csugHTML = () => hudCsugHTML(store);
const cfootHTML = () => hudCfootHTML(store);
const composeHTML = () => hudComposeHTML(store);
const queueHTML = () => hudQueueHTML(store, { shown: { id: shownID, index: shownIndex } });

function drawBody() {
  const s = ui.hud.state;
  if (s !== 'confirm' || !st.Q.length) shownID = shownIndex = undefined;
  hudEl().dataset.state = s;
  hudEl().style.setProperty('--open-width', st.SRV?.perch?.expandedWidth === 'compact' ? '360px' : '440px');
  const body = { idle: () => '', overview: overviewHTML, confirm: queueHTML, reply: replyHTML, compose: composeHTML }[s]();
  const rendered = patch($('#hud-body'), html`<div>${body ? html`<div class="hud-pad">${body}</div>` : ''}</div>`);
  if (s === 'confirm' && rendered) {
    shownIndex = ui.hud.q;
    shownID = st.Q[shownIndex]?.id;
  }
}

// 刘海收起时那一排：外形（贴着刘海还是灵动岛）、两侧（左边在干活的 agent，右边等你的数量）、灯效（分段横条或环绕的光）。
// 照设置里选的画，规矩和原生刘海一样（core/notch.js）；机型是设置页预览里选的那种。颜色读样式表里的身份色（刘海里那份是深色配色的）
function drawEars() {
  const S = st.settings, hud = hudEl(), open = ui.hud.state !== 'idle', need = st.Q.length;
  const dev = DEVICES[ui.set.dev] || DEVICES.air, G = geometry(dev, S.shape), info = notchInfo(st);
  const plan = earPlan(info, S.ears, G.row, open, S.bars), cw = centerWidth(dev, info, open);
  patch($('#ear-l'), earLeftHTML(plan, S.bars));
  patch($('#ear-r'), earRightHTML(plan, true));
  patch($('#mb-q'), html`${icon('bird')}${need ? html`<b class="num">${fmtNum(need)}</b>` : ''}`);
  $('#mb-q').setAttribute('aria-label', t('notch.summary', { parts: need ? t('ear.wait', { n: need }) : t('hud.queue.empty') }));
  const ringish = S.light === 'aurora' || S.light === 'pixel';
  patch($('#hud-ring'), ringish ? ringHTML(ringPlan(info, S.lightWhen, reduce, S.bars), S.light) : '');
  // 横条不画时也留着位置：鸽子按段找起飞、落地的地方
  patch($('#hud-glow'), barsHTML(info, !(S.light === 'bars' && barsVisible(info, S.lightWhen, S.bars)), S.bars));
  hud.dataset.form = G.island ? 'island' : 'notch';
  const bar = $('.menubar'), phys = $('#hud-phys');
  bar.style.setProperty('--mbh', dev.h + 'px');
  phys.className = 'hud-phys' + (!dev.cut ? ' none' : dev.w < 110 ? ' hole' : '');
  phys.style.setProperty('--cut', dev.w + 'px');
  for (const [k, v] of Object.entries({ nw: cw, row: G.row, gap: G.gap, el: plan.left, er: plan.right, r: G.radius, ro: G.openRadius, flare: G.flare })) hud.style.setProperty('--' + k, v + 'px');
}

/* ---------- 刘海上的信鸽 ---------- */
// 把刘海当成一颗星球：鸽子从发信那一段颜色起飞，往下扎出去，被“引力”拉回来，落到收信那一段。
// 横向匀速、竖向受一个朝上的恒定引力，所以是一条挂在刘海下面的抛物线；越靠近底部飞得越慢。
export function flyNotch(fromA, toA) {
  if (reduce || ui.hud.state !== 'idle' || document.hidden || st.settings.notch === 'off' || st.paused.all) return;
  const s0 = $(`#hud-glow i[data-a="${fromA}"]`), s1 = $(`#hud-glow i[data-a="${toA}"]`);
  if (!s0 || !s1 || s0 === s1) return;
  const bar = $('.menubar'), mb = bar.getBoundingClientRect(), r0 = s0.getBoundingClientRect(), r1 = s1.getBoundingClientRect();
  const x0 = r0.left + r0.width / 2 - mb.left, x1 = r1.left + r1.width / 2 - mb.left, y0 = r0.bottom - mb.top + 3;
  const dx = x1 - x0, depth = Math.max(46, Math.abs(dx) * .7), dur = 1100 + Math.abs(dx) * 5;
  // 鸽子的颜色：横条设置里选的色，没选就读样式表里的身份色（刘海里那份是深色配色的）
  const own = barList(st.settings.bars).find(x => x.a === fromA)?.c;
  const color = own || getComputedStyle(hudEl()).getPropertyValue('--' + fromA).trim() || '#999999';
  const p = Brand().pigeon(color, 'fly'), sh = { w: p.w * .62, h: p.h * .62 }, el = document.createElement('i');
  el.className = 'npg'; el.style.cssText = `--sheet:${p.url};--fw:${sh.w * 2}px;--fh:${sh.h * 2}px`;
  bar.append(el); s0.classList.add('launch'); setTimeout(() => s0.classList.remove('launch'), 500);
  let t0 = null, last = 0;
  const frame = now => {
    t0 ??= now;
    const t = Math.min(1, (now - t0) / dur), x = x0 + dx * t, y = y0 + depth * 4 * t * (1 - t);
    const tilt = Math.atan2(depth * 4 * (1 - 2 * t), Math.abs(dx)) * 180 / Math.PI * .7; // 往下扎时低头，往回飞时抬头
    el.style.transform = `translate(${x - sh.w}px, ${y - sh.h}px) scaleX(${dx < 0 ? -1 : 1}) rotate(${tilt}deg)`;
    if (now - last > 45 && t > .04 && t < .95) { last = now; trail(bar, x, y, color); }
    if (t < 1) return requestAnimationFrame(frame);
    el.remove(); s1.classList.add('catch'); setTimeout(() => s1.classList.remove('catch'), 650);
  };
  requestAnimationFrame(frame);
}
function trail(bar, x, y, color) {
  const d = document.createElement('i'); d.className = 'ntrail'; d.style.cssText = `left:${x}px;top:${y}px;background:${color}`;
  bar.append(d); setTimeout(() => d.remove(), 700);
}
// 飞行动画只响应当前演示中的发送与放行，不轮播历史任务遮挡页面。
// 点击携带原按钮的 ID，快捷键使用上一次实际展开的 ID。
const decide = (ok, auto = false) => ({ d, e }) => {
  if (e.detail > 1 || d.qid !== shownID) return;
  doQueue(store, d.qid, ok, { mask: !!d.mask, raw: !!d.raw, auto });
};
// 快速派活发出后怎么说
const SENT = lazy({ paused: tk('hud.sent.paused'), offline: tk('hud.sent.offline'), no_target: tk('tasks.retry.noTarget'), snoozed: tk('snooze.refused') });

export function mountHud(s) {
  store = s; st = s.state; ui = st.ui;
  setFly(flyNotch);
  store.on(['ui.hud', 'SRV', 'Q', 'paused', 'S', 'T', 'DEV', 'SUB', 'RULES', 'RULES2', 'lead', 'settings.secrets', 'lang'], drawBody);
  store.on(['S', 'Q', 'T', 'paused', 'ui.hud', 'ui.set.dev', 'settings.light', 'settings.lightWhen', 'settings.ears', 'settings.shape', 'settings.bars', 'lang'], drawEars);
  // 打字时：规则自动换了对象就重画对象那几块；建议那一行跟着字走
  store.on(['hudTarget'], () => { if (ui.hud.state === 'compose') { part(hudEl(), 'cgrid', cgridHTML()); part(hudEl(), 'csug', csugHTML()); part(hudEl(), 'cfoot', cfootHTML()); } });
  store.on(['draft'], () => { if (ui.hud.state === 'compose') part(hudEl(), 'csug', csugHTML()); });
  drawEars(); drawBody();

  // 鼠标在不在面板上：键盘只在这时（或焦点在面板里）算数
  let over = false;
  $('.hud-top').addEventListener('mouseenter', () => { if (ui.hud.state === 'idle') store.hud('overview', false); });
  hudEl().addEventListener('mouseenter', () => { over = true; });
  hudEl().addEventListener('mouseleave', () => { over = false; if (!ui.hud.pinned) store.hud('idle'); });
  const inPanel = () => over || hudEl().contains(document.activeElement);

  registerAll({
    hud: ({ d }) => store.hud(d.state),
    // 菜单栏的鸽子图标（关掉刘海时才有）：有事等你就展开那一队，没有就展开总览
    mbq: () => store.hud(ui.hud.state === 'idle' ? (st.Q.length ? 'confirm' : 'overview') : 'idle'),
    'hud-q': ({ d }) => {
      const i = st.Q.findIndex(q => q.id === d.qid);
      if (i < 0) return;
      shownIndex = undefined;
      store.hudSel(i); store.hud('confirm');
    },
    qyes: decide(true),
    qno: decide(false),
    qauto: decide(true, true),
    dismiss: () => store.hud('idle'),
    fwd: () => { store.hud('idle'); toast(t('hud.reply.forwarded')); },
    target: ({ d }) => { store.setTarget(d.k); store.hud('compose'); },
    'pick-model': ({ d }) => { store.pickModel(d.m); store.hud('compose'); },
    'pick-think': ({ d }) => { store.pickThink(d.t); store.hud('compose'); },
    draft: [({ value }) => store.setDraft(value), 'input'],
    send: async () => {
      const k = store.target();
      if (!takes(st, k)) return toast(t('chan.pick.unavailable'));
      const snoozeOk = anySnoozed(st, [agOf(k)]);
      const draft = ui.hud.draft;
      if (snoozeOk && draft.trim()) {
        const saved = JSON.stringify(st.SRV?.snooze);
        if (!await askSnoozed(st, [agOf(k)]) || store.target() !== k || ui.hud.draft !== draft || JSON.stringify(st.SRV?.snooze) !== saved) return;
      }
      const p = store.pickOf(k), model = p.t ? t('common.modelThinking', { model: p.m, effort: TH[p.t][0] }) : p.m || SHORT[agOf(k)], r = store.send({ snoozeOk });
      if (r.empty) return toast(t('compose.needText'));
      if (r.result === 'flying') return toast(r.fresh ? t('hud.sent.fresh', { model, title: r.task.title.slice(0, 18) }) : t('hud.sent.existing', { title: by(st, r.task.to).title }));
      toast(r.result === 'asking' ? t('hud.sent.asking', { model }) : SENT[r.result]);
    },
    // 设置里的演示：来一件转派、拆活（规矩开着进队，关了直接做）
    'demo-in': ({ d }) => { const r = store.incoming(d.kind); if (!r.asked) toast(t('hud.demo.skippedConfirm', { message: r.msg })); },
  });

  // 刘海展开在“等你”、并且鼠标在面板上或焦点在面板里时：上下选、回车放行、⌫ 拦下。焦点在按钮上时回车交给那个按钮
  onKey(e => {
    if (ui.hud.state !== 'confirm' || !st.Q.length || !inPanel() || e.isComposing || e.target.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); store.hudStep(e.key === 'ArrowDown' ? 1 : -1); store.hud('confirm'); return true; }
    if (e.repeat && ['Enter', 'Backspace', 'Delete'].includes(e.key)) { e.preventDefault(); return true; }
    if (e.key === 'Enter') {
      if (e.target.closest?.('button, a, [role="button"]')) return false;
      e.preventDefault(); doQueue(store, shownID, true); return true;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); doQueue(store, shownID, false); return true; }
    return false;
  });
}
