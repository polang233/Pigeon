// 接入：先讲 agent，再讲设备。
// - 接入 agent：最上面选指挥；下面一个 agent 一张卡片：它是怎么接进来的（插件、Hook、统一 MCP、命令行或应用），
//   它在哪几台设备上（每台一行：能不能发能不能收、默认模型、订阅剩多少、开关），“设置”里是交给它的活怎么跑。
// - 设备：一张卡片一台设备，标题旁写怎么连的，卡片里列它上面的 agent；远程设备的设置里换中继对话。添加设备先选怎么连。
// - 协作的规矩，最后是用量：各 agent、各家用了多少、占多少。
// 最上面是连接检查（应用的 /api/setup；演示里是示例，?fresh=1 是全新安装），应用模式里移除的设备能恢复；演示模式里设置改的是页面上的示例。
// 几块：head 页头、setup 连接检查、agents 接入 agent、devs 设备、rules2 协作的规矩、usage 用量、sheet 添加设备、rm 移除确认。
import { html, raw, bool, fill } from '../html.js';
import { t, tk, lazy, has, fmtNum, locale } from '../i18n.js';
import { svg, IC, icon, brand } from '../icons.js';
import { $, part, mpart, patch, reduce } from '../dom.js';
import { AGENTS, AG, TH, CAP, isAcp } from '../core/labels.js';
import { named, shortDev, isPaused, levelsOf, online, leadKey, leadKeys, leadsOf, isLead, canLead, canReceiveAgent, leadOptions, nameOf, removalImpact, agOf, dvOf, customModelsOf } from '../core/names.js';
import { fmtTokens } from '../core/usage.js';
import { usageHTML } from './usage.js';
import { autoAgyQuota } from '../data/magpie.js';
import { devIc, quotaDisc, modelTag, thinkPick, howChip, LINK, icOf, cmdBox } from './parts.js';
import { mcpPresent } from '../backend/adapt.js';
import { addForCheck, receiverRow, setupLinks, verifyRow } from './first-order.js';
import { clientGuideHTML } from './client-guide.js';
import { cliOf, setupStatus, codexState, nodeState, nodeCmd, codexLoginCmd, NODE_MIN } from '../core/setup.js';
import { registerAll, guard } from '../actions.js';
import { startRename } from './rename.js';
import { toast, after } from './toast.js';
import { srv } from './settings.js';
import { snoozeTag, snoozeBtn } from './snooze.js';
import { outputsKeep, KEEP_CHOICES } from '../core/outputs.js';
import { famOf, addSheetHTML, recommended, matchesAgent, scanHTML, loginHTML, placesHTML, cardActionsHTML, removeAskHTML, prefsHTML, hasPrefs, changesHTML, initAgents, closeAdd, grokStatus, acpScope } from './agents.js';

export { fmtTokens };

// agent 描述（catalog）里的字：词表里有就按语言取，没有就用原文（自己接的、旧版应用给的）
const catText = (key, s) => (has(key) ? t(key) : s);
const agName = f => (f.a === 'other' ? catText('agents.other.name', f.name) : f.name);

let store, st, ui;
const live = () => st.mode === 'live';

const cap = (dir, k) => html`<i class="cap ${k}" role="img" aria-label="${CAP[dir][k]}" data-tip="${CAP[dir][k]}">${icon(dir)}</i>`;
// 接入页的“设备:agent”：设备 id 里可能有冒号，agent 在最后一个冒号后面
const mpKey = () => { const k = ui.conn.mp, i = k.lastIndexOf(':'); return { d: k.slice(0, i), a: k.slice(i + 1) }; };
const lb = (label, tip) => html`<span class="lb" ${tip ? html`data-tip="${tip}"` : ''}>${label}</span>`;
// 开关：data 是要带的参数，比如 { dev, a } 写成 data-dev、data-a
const sw = (on, action, label, data = {}, dis = false) => html`<button class="sw" type="button" role="switch" aria-checked="${bool(on)}" data-action="${action}" ${Object.entries(data).map(([k, v]) => html`data-${k}="${v}" `)}aria-label="${label}" ${dis ? raw('disabled') : ''}></button>`;

/* ---------- 默认模型：点设备一行里的模型，在下面展开 ---------- */
function mpanelHTML(c) {
  const grp = c.model.startsWith('group/'), list = st.MODELS[c.a] || [], { d } = mpKey(), mine = customModelsOf(st, c.a, d), remote = d !== st.home;
  const chip = (m, label, cls = '', tip = '') => html`<button class="mchip ${cls}" type="button" data-action="conn-model" data-m="${m}" aria-pressed="${bool(m === c.model)}" ${tip ? html`data-tip="${tip}"` : ''}>${label}</button>`;
  // 自己填的模型名：带一个去掉的小叉
  const own = m => html`<span class="mown">${chip(m, m, 'own', t('conn.model.ownTip'))}<button class="mx" type="button" data-action="conn-model-rm" data-m="${m}" aria-label="${t('conn.model.remove', { model: m })}">${icon('x')}</button></span>`;
  return html`<div class="mpanel"><span class="lb">${t('common.model')}<i class="htip" data-tip="${t('conn.model.note')}">${icon('help')}</i></span><span class="mpick">${live() ? chip('', t('conn.model.agentDefault', { name: AG[c.a].name }), '', t('conn.model.agentDefaultTip')) : ''}${list.map(([m, , label]) => chip(m, label || m))}${mine.map(own)}${live() && !list.length && !mine.length ? html`<span class="none">${t('conn.model.none')}</span>` : ''}</span>
    <span class="lb" data-tip="${remote ? t('conn.model.customTipRemote') : t('conn.model.customTip')}">${t('conn.model.custom')}</span><span><input class="txtin" data-action="conn-model-add" placeholder="${remote ? t('conn.model.customPhRemote') : t('conn.model.customPh')}" maxlength="80" autocomplete="off" spellcheck="false" aria-label="${t('conn.model.customAria')}"></span>
    ${!c.singleTurn && st.MAGPIE.on ? html`<span class="lb" data-tip="${t('conn.model.magpieTip')}">magpie</span><span class="mpick">${st.MAGPIE.groups.map(([m, tip]) => chip(m, m, 'mg', tip))}</span>` : ''}
    ${c.singleTurn ? '' : html`<span class="lb">${t('compose.effort')}</span><span>${grp ? html`<span class="none">${t('conn.model.byMagpie')}</span>` : !c.model && live() ? html`<span class="none">${t('conn.model.byAgent', { name: AG[c.a].name })}</span>` : thinkPick(levelsOf(st, c.a, c.model), c.think, 'conn-think')}</span>`}</div>`;
}

/* ---------- 接入方式：每个 agent 自己的几种接法 ---------- */
const relayTitle = id => ((st.RELAY?.relays || []).find(r => r.id === id) || {}).title || (st.S.find(s => s.id === id) || {}).title || (id ? id.slice(0, 8) + '…' : '');
const hasRemote = () => Object.keys(st.DEV).some(d => d !== st.home && st.DEV[d].link !== 'ssh');

// Windows 只有命令行 agy 能接活，没有应用那条路
const onWindows = () => st.SETUP?.platform === 'windows';
const agyByCli = via => onWindows() || via === 'cli' || (via === 'auto' && !!st.AGY_CLI);
function waysHTML(a, c) {
  const det = c && c.det && c.det.detail ? c.det.detail : '';
  if (a === 'claude') {
    const P = st.SETUP?.claudePlugin, cmd1 = st.SETUP?.marketplacePath ? `/plugin marketplace add ${st.SETUP.marketplacePath}` : '', cmd2 = '/plugin install pigeon@pigeon';
    const plug = !live() && P?.hookReceived ? html`<span class="mut">${t('conn.ways.claude.demo')}</span>`
      : !P ? html`<span class="mut">${det || t('conn.ways.claude.unknown')}</span>`
      : P.hookReceived ? html`<span class="ok">${t('conn.ways.claude.ok')}</span>`
      : P.installed ? html`<span class="warn">${t('conn.ways.claude.noHook')}</span>`
      : st.SETUP?.marketplaceTransient ? html`<span class="bad">${t('conn.ways.claude.notInstalledWhy', { why: t('conn.transient') })}</span>`
      : html`<span class="cmdcol"><span class="bad">${t('conn.ways.claude.install')}</span>${cmd1 ? cmdBox(cmd1) : ''}${cmdBox(cmd2)}</span>`;
    return html`<div class="cpanel ways">
      ${lb(t('conn.ways.claude.plugin'), t('conn.ways.claude.pluginTip'))}${c?.how.includes('plugin') ? plug
        : html`<span><button class="ghost sm" type="button" data-action="ag-readd" data-id="claude" data-place="plugin">${t('agents.place.add')}</button></span>`}
      ${lb(t('nav.route'), t('conn.ways.claude.rulesTip'))}<span class="mut">${t('agents.claude.send')} <button class="ghost sm" type="button" data-action="nav" data-v="route">${t('conn.goRoute')}</button></span>
      ${placesHTML(famOf('claude'))}
    </div>`;
  }
  if (a === 'minimax') {
    const f = famOf(a);
    return html`<div class="cpanel ways">
      ${lb('mmx')}<span class="${f?.detected ? 'mut' : 'warn'}">${f?.detected ? t('agents.pick.detected') : t('agents.minimax.missing')}
        ${live() ? html`<button class="ghost sm" type="button" data-action="ag-refresh">${t('conn.setup.recheck')}</button>` : ''}</span>
      ${loginHTML(f?.login)}
      ${lb(t('conn.ways.receive'))}<span class="mut">${t('agents.minimax.blurb')}</span>
    </div>`;
  }
  if (a === 'codex') {
    const loggedIn = st.SETUP?.codex?.loggedIn;
    const H = st.HOOKS || {}, relay = srv(st, ['post', 'relayThread'], '') || (live() ? '' : st.RELAY?.shared || '');
    return html`<div class="cpanel ways">
      ${lb(t('conn.ways.codex.app'), t('conn.ways.codex.appTip'))}<span class="mut">${det || t('conn.ways.codex.appDesc')}</span>
      ${loginHTML(loggedIn === true ? 'ok' : loggedIn === false ? 'loggedOut' : 'unknown')}
      ${st.SETUP?.capabilities?.codexHooks === false ? '' : html`${lb(t('conn.ways.codex.hooks'), t('conn.ways.codex.hooksTip'))}
      <span class="hookrow">${sw(!!H.installed, 'cx-hooks', t('conn.ways.codex.hooksAria'), {}, H.busy || H.installed == null)}<small class="${H.err ? 'bad' : 'mut'}" role="status">${H.err || (H.busy ? t('conn.loading') : H.detail || (H.installed == null ? '' : H.working ? t('conn.ways.codex.hooksWorking') : t('conn.ways.codex.hooksIdle')))}</small></span>`}
      ${placesHTML(famOf('codex'))}
      ${st.SETUP?.capabilities?.remote === false ? '' : html`${lb(t('conn.relay.title'), t('conn.relay.tip'))}<span class="mut">${relay ? t('conn.ways.codex.relayNow', { title: relayTitle(relay) }) : t('conn.ways.codex.relayNone')}${hasRemote() ? t('conn.ways.codex.relayWhere') : t('conn.ways.codex.relayAdd')}</span>`}
    </div>`;
  }
  if (a === 'dsh') {
    const mcpCmd = `${st.AGS?.wrapper || st.MCP?.wrapper || '~/.config/pigeon/pigeon-mcp'} --client deepseek --place mcp`;
    return html`<div class="cpanel ways">
      ${lb(t('conn.ways.dsh.cli'), t('conn.ways.dsh.cliTip'))}<span class="mut">${det || t('conn.ways.dsh.cliDesc')}</span>
      ${lb(t('conn.ways.dsh.mcp'), t('conn.ways.dsh.mcpTip'))}<span class="cmdcol"><span class="mut">${t('conn.ways.dsh.mcpDesc')}</span>${cmdBox(mcpCmd)}</span>
      ${placesHTML(famOf('dsh'))}
    </div>`;
  }
  if (a === 'antigravity') {
    const cli = !!st.AGY_CLI, useCli = agyByCli(srv(st, ['agents', 'antigravity', 'via'], 'auto'));
    return html`<div class="cpanel ways">
      ${onWindows() ? html`${lb(t('conn.ways.agy.cli'))}<span class="mut">${cli ? t('agents.pick.detected') : t('check.noCli', { bin: 'agy' })}</span>` : segRow('antigravity', 'via', t('conn.ways.agy.via'), [['auto', t('conn.auto')], ['cli', t('conn.ways.agy.cli')], ['app', t('conn.ways.agy.app')]], t('conn.ways.agy.viaTip'), 'auto', useCli ? t('conn.ways.agy.nowCli') : t('conn.ways.agy.nowApp'))}
      ${useCli && !cli ? html`<span></span>${onWindows() ? cmdBox(cliOf(st, a).cmd) : html`<small class="bad">${t('conn.ways.agy.missing')}</small>`}` : ''}
      ${placesHTML(famOf('antigravity'))}
    </div>`;
  }
  // ACP 的收发各自显示。其余几家和自定义客户端只经 MCP。
  const f = famOf(a);
  if (!f) return '';
  if (f.acp) return html`<div class="cpanel ways">${placesHTML(f)}</div>`;
  return html`<div class="cpanel ways">
      ${placesHTML(f)}
      ${lb(t('conn.ways.receive'))}<span class="mut">${t('conn.ways.mcp.receive', { name: agName(f) })}</span>
    </div>`;
}

/* ---------- 交给它的活怎么跑（卡片右上角的“设置”） ---------- */
const CODEX0 = { preferForImages: true, imageMode: 'builtin', imageModel: 'gpt-image-2', imageQuality: 'medium', imageAspect: 'square', imageTransparent: false, imageDir: '.local/generated', imageCopy: true,
  sessionMode: 'keep', openWhen: 'end', routeAll: true, model: '', effort: '', sandbox: 'auto', timeoutMin: 0, maxConcurrent: 2, summaryChars: 300 };
const EFFORT = lazy({ none: tk('conn.effort.none'), minimal: tk('conn.effort.minimal'), low: tk('effort.low'), medium: tk('effort.medium'), high: tk('effort.high'), xhigh: tk('effort.xhigh'), max: tk('effort.max'), ultra: tk('effort.ultra') });
const AG_WIRE = { dsh: 'deepseek', antigravity: 'antigravity' };
// 设置里的几种控件。path 是设置文件里的路径（codex.timeoutMin、agents.deepseek.cwd）
const segOf = (path, label, opts, cur, tip, after = '') => html`${lb(label, tip)}<span><span class="seg" role="group" aria-label="${label}">${opts.map(([v, l]) => html`<button type="button" data-action="srv-set" data-path="${path}" data-v="${v}" aria-pressed="${bool(cur === v)}">${l}</button>`)}</span>${after ? html` <small class="mut">${after}</small>` : ''}</span>`;
const segRow = (a, k, label, opts, tip, def = '', after = '') => segOf(`agents.${AG_WIRE[a]}.${k}`, label, opts, srv(st, ['agents', AG_WIRE[a], k], def), tip, after);
const numOf = (path, label, cur, min, max, unit, tip, after = '') => html`${lb(label, tip)}<span><input class="numin" type="number" min="${min}" max="${max}" step="1" data-action="srv-num" data-path="${path}" data-min="${min}" data-max="${max}" value="${cur}" aria-label="${label}"> ${unit}${after ? html` <small class="mut">${after}</small>` : ''}</span>`;
const textOf = (path, label, cur, def, ph, tip) => html`${lb(label, tip)}<span><input class="txtin" data-action="srv-text" data-path="${path}" data-def="${def}" value="${cur}" placeholder="${ph}" autocomplete="off" spellcheck="false" aria-label="${label}"></span>`;
const pickOf = (path, label, opts, cur, tip) => html`${lb(label, tip)}<span><select class="pick" data-action="srv-pick" data-path="${path}" aria-label="${label}">${opts.map(([v, l]) => html`<option value="${v}" ${String(v) === String(cur) ? raw('selected') : ''}>${l}</option>`)}</select></span>`;
const swOf = (path, label, on, tip) => html`${lb(label, tip)}<span>${sw(on, 'srv-sw', label, { path })}</span>`;

function codexRunHTML() {
  const cx = k => { const v = srv(st, ['codex', k], undefined); if (k === 'sessionMode' && v === undefined && srv(st, ['codex', 'showInCodex'], true) === false) return 'temp'; if (k === 'openWhen' && !v) return srv(st, ['codex', 'autoOpen'], false) ? 'end' : 'never'; return v === undefined ? CODEX0[k] : v; };
  const p = k => `codex.${k}`, api = cx('imageMode') === 'api';
  const m0 = cx('model'), M = (st.CODEXM || []).find(x => x.slug === m0), efforts = M && M.efforts.length ? M.efforts : ['low', 'medium', 'high', 'xhigh', 'max'];
  return html`<div class="cpanel aset">
    <h4>${t('conn.run.codex.title')}</h4>
    ${swOf(p('routeAll'), t('conn.run.codex.routeAll'), cx('routeAll'), t('conn.run.codex.routeAllTip'))}
    ${pickOf(p('model'), t('common.model'), [['', t('conn.run.codexDefault')], ...(st.CODEXM || []).map(m => [m.slug, m.name])], m0, t('conn.run.codex.modelTip'))}
    ${pickOf(p('effort'), t('conn.run.codex.effort'), [['', t('conn.run.codexDefault')], ...efforts.map(e => [e, t('conn.run.effortOpt', { name: EFFORT[e] || e, id: e })])], cx('effort'))}
    ${pickOf(p('sandbox'), t('conn.run.sandbox'), [['auto', t('conn.run.sandbox.auto')], ['read-only', t('conn.run.sandbox.readOnly')], ['workspace-write', t('conn.run.sandbox.write')]], cx('sandbox'), t('conn.run.codex.sandboxTip'))}
    ${segOf(p('sessionMode'), t('conn.run.codex.session'), [['keep', t('conn.run.codex.keep')], ['temp', t('conn.run.codex.temp')]], cx('sessionMode'), t('conn.run.codex.sessionTip'))}
    ${cx('sessionMode') === 'temp' ? '' : segOf(p('openWhen'), t('conn.run.codex.open'), [['start', t('conn.run.codex.openStart')], ['end', t('conn.run.codex.openEnd')], ['never', t('conn.run.codex.openNever')]], cx('openWhen'), t('conn.run.codex.openTip'))}
    ${(() => { const tm = Number(cx('timeoutMin')) || 0; return html`${lb(t('conn.run.timeout'), t('conn.run.codex.timeoutTip'))}<span><input class="numin" type="number" min="1" max="120" step="1" data-action="srv-num" data-path="${p('timeoutMin')}" data-min="1" data-max="120" data-optional="1" value="${tm > 0 ? tm : ''}" placeholder="${t('conn.run.codex.timeoutPh')}" aria-label="${t('conn.run.timeout')}"> ${t('unit.min')} <small class="mut">${tm > 0 ? t('conn.run.codex.timeoutAll') : t('conn.run.codex.timeoutDefault')}</small></span>`; })()}
    ${numOf(p('maxConcurrent'), t('conn.run.codex.maxConcurrent'), cx('maxConcurrent'), 1, 8, t('conn.unit.item'))}
    ${numOf(p('summaryChars'), t('conn.run.codex.summaryChars'), cx('summaryChars'), 60, 2000, t('conn.unit.char'))}
    <h4>${t('conn.run.image.title')}</h4>
    ${lb(t('conn.run.image.who'))}<span class="mut">${t('conn.run.image.whoDesc')}<button class="ghost sm" type="button" data-action="nav" data-v="route">${t('conn.goRoute')}</button></span>
    ${segOf(p('imageMode'), t('conn.run.image.mode'), [['builtin', t('conn.run.image.builtin')], ['api', 'API']], cx('imageMode'), t('conn.run.image.modeTip'))}
    ${api ? textOf(p('imageModel'), t('conn.run.image.model'), cx('imageModel'), CODEX0.imageModel, CODEX0.imageModel) : ''}
    ${api ? segOf(p('imageQuality'), t('conn.run.image.quality'), [['low', t('effort.low')], ['medium', t('effort.medium')], ['high', t('effort.high')]], cx('imageQuality')) : ''}
    ${segOf(p('imageAspect'), t('conn.run.image.aspect'), [['square', t('conn.run.image.square')], ['landscape', t('conn.run.image.landscape')], ['portrait', t('conn.run.image.portrait')]], cx('imageAspect'))}
    ${swOf(p('imageTransparent'), t('conn.run.image.transparent'), cx('imageTransparent'))}
    ${swOf(p('imageCopy'), t('conn.run.image.copy'), cx('imageCopy') !== false, t('conn.run.image.copyTip'))}
    ${textOf(p('imageDir'), t('conn.run.image.dir'), cx('imageDir'), CODEX0.imageDir, CODEX0.imageDir, t('conn.run.image.dirTip'))}
  </div>`;
}
function agRunHTML(a) {
  const w = AG_WIRE[a], v = (k, def) => srv(st, ['agents', w, k], def), path = k => `agents.${w}.${k}`;
  const timeout = numOf(path('timeoutMin'), t('conn.run.timeout'), v('timeoutMin', 0), 0, 240, t('unit.min'), t('conn.run.ag.timeoutTip'), t('conn.run.ag.timeoutAfter'));
  const cwd = (tip) => textOf(path('cwd'), t('conn.run.ag.cwd'), v('cwd', ''), '', t('conn.run.ag.cwdPh'), tip);
  if (a === 'dsh') return html`<div class="cpanel aset">
    <h4>${t('conn.run.ag.title', { name: 'DeepSeek Harness' })}</h4>
    ${swOf(path('attachMcp'), t('conn.run.dsh.attachMcp'), v('attachMcp', true) !== false, t('conn.run.dsh.attachMcpTip'))}
    ${segRow('dsh', 'sandbox', t('conn.run.sandbox'), [['', t('conn.run.ownDefault')], ['read-only', t('conn.run.sandbox.readOnly')], ['workspace-write', t('conn.run.dsh.write')]], t('conn.run.dsh.sandboxTip'))}
    ${cwd(t('conn.run.dsh.cwdTip'))}
    ${timeout}
    <span></span><small class="mut">${t('conn.run.dsh.modelNote')}</small>
  </div>`;
  const useCli = agyByCli(v('via', 'auto'));
  return html`<div class="cpanel aset">
    <h4>${t('conn.run.ag.title', { name: 'Antigravity' })}</h4>
    ${useCli ? segRow('antigravity', 'mode', t('conn.run.agy.mode'), [['', t('conn.run.ownDefault')], ['accept-edits', t('conn.run.agy.acceptEdits')], ['plan', t('conn.run.agy.plan')]], t('conn.run.agy.modeTip')) : ''}
    ${useCli ? cwd(t('conn.run.agy.cwdTip')) : ''}
    ${timeout}
    ${useCli ? '' : html`${lb(t('conn.run.agy.approve'))}<span class="mut">${t('conn.run.agy.approveDesc')}</span>`}
  </div>`;
}
// 更多设置：交给它的活怎么跑（Codex、DeepSeek Harness、Antigravity）。能不能派活、读对话直接放在卡片展开的第一屏
const runHTML = a => (a === 'codex' ? codexRunHTML() : agRunHTML(a));
const hasRun = (a, c) => !!c && !c.na && ['codex', 'dsh', 'antigravity'].includes(a);

/* ---------- 怎么连的：发消息走什么、会在哪留下文件、存储设置 ---------- */
function fmtBytes(n) {
  if (!n || n <= 0) return t('conn.storage.empty');
  if (n < 1024) return `${fmtNum(n)} B`;
  if (n < 1048576) return `${fmtNum(Math.round(n / 1024))} KB`;
  const mb = new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${mb.format(n / 1048576)} MB`;
}
function keepText(it) {
  // 派活产出的天数可以是 0（不留）、-1（永久）
  if (it.keep === 'days' && Number(it.keepDays) === 0) return t('conn.outputs.keep.noneChip');
  if (it.keep === 'days' && Number(it.keepDays) < 0) return t('conn.storage.keep.forever');
  if (it.keep === 'days') return t('conn.storage.keep.days', { n: it.keepDays });
  if (it.keep === 'entries') return t('conn.storage.keep.entries', { n: it.maxEntries });
  if (it.keep === 'forever') return t('conn.storage.keep.forever');
  return t('conn.storage.keep.tmp');
}
function transportLines(a) {
  const wrapper = st.STORAGE?.wrapper || st.AGS?.wrapper || st.MCP?.wrapper || '~/.config/pigeon/pigeon-mcp';
  if (a === 'minimax') return { out: t('conn.how.minimax.out'), inn: t('conn.how.minimax.in') };
  const f = famOf(a);
  if (f?.acp) return {
    out: a === 'opencode' ? t('agents.acp.only') : mcpPresent(f) ? t('conn.how.other.out', { wrapper }) : t('agents.acp.noSend'),
    inn: `${f.grokAcp?.enabled || f.grokAcp?.available === true ? 'Grok Build ACP' : f.acp.command} · ${acpScope(f)}`,
  };
  if (a === 'claude') return { out: t('conn.how.claude.out'), inn: t(f?.claudeCode ? 'conn.how.claude.in' : 'agents.claude.unsupported') };
  if (a === 'codex') return { out: t('conn.how.codex.out', { wrapper }), inn: t('conn.how.codex.in') };
  if (a === 'dsh') {
    const attachMcp = srv(st, ['agents', 'deepseek', 'attachMcp'], true) !== false;
    const patch = st.STORAGE?.dshPatch || '~/.config/pigeon/dsh-mcp.patch.yml';
    return {
      out: t(attachMcp ? 'conn.how.dsh.out' : 'conn.how.dsh.outOff', { wrapper, patch }),
      inn: t('conn.how.dsh.in'),
    };
  }
  if (a === 'antigravity') {
    const via = srv(st, ['agents', 'antigravity', 'via'], 'auto');
    const viaLabel = via === 'cli' ? t('conn.ways.agy.cli') : via === 'app' ? t('conn.ways.agy.app') : t('conn.auto');
    return { out: t('conn.how.agy.out', { wrapper }), inn: t('conn.how.agy.in', { via: viaLabel }) };
  }
  return { out: t('conn.how.other.out', { wrapper }), inn: t('conn.how.other.in') };
}
function fallbackStorage() {
  const cfg = srv(st, ['storage'], {}) || {};
  const keepDays = Math.max(1, Math.min(365, Math.round(Number(cfg.keepDays)) || 7));
  const configuredDataDir = typeof cfg.dataDir === 'string' ? cfg.dataDir.trim() : '';
  const dataDirDisplay = configuredDataDir || '~/.config/pigeon';
  const configuredTmpDir = typeof cfg.tmpDir === 'string' ? cfg.tmpDir.trim() : '';
  const tmpDirDisplay = configuredTmpDir || `${dataDirDisplay}/tmp`;
  const imageDir = srv(st, ['codex', 'imageDir'], '.local/generated') || '.local/generated';
  return {
    dataDir: dataDirDisplay, dataDirDisplay, defaultDataDir: '~/.config/pigeon', defaultDataDirDisplay: '~/.config/pigeon', configuredDataDir, envOverride: false,
    keepDays, tmpDir: tmpDirDisplay, tmpDirDisplay, configuredTmpDir, wrapper: '~/.config/pigeon/pigeon-mcp', hookScript: '~/.config/pigeon/codex-hook.sh', dshPatch: '~/.config/pigeon/dsh-mcp.patch.yml', imageDir,
    items: [
      { id: 'journal', display: `${dataDirDisplay}/journal.json`, size: 0, files: 0, keep: 'days', keepDays },
      { id: 'bodies', display: `${dataDirDisplay}/bodies`, size: 0, files: 0, keep: 'days', keepDays },
      { id: 'answers', display: `${dataDirDisplay}/answers`, size: 0, files: 0, keep: 'days', keepDays },
      { id: 'trails', display: `${dataDirDisplay}/trails`, size: 0, files: 0, keep: 'days', keepDays },
      { id: 'runs', display: `${dataDirDisplay}/runs`, size: 0, files: 0, keep: 'days', keepDays },
      { id: 'outputs', display: `${dataDirDisplay}/outputs`, size: 0, files: 0, keep: 'days', keepDays: outputsKeep(st.SRV) },
      { id: 'tmp', display: tmpDirDisplay, size: 0, files: 0, keep: 'tmp' },
      { id: 'changes', display: `${dataDirDisplay}/changes`, size: 0, files: 0, keep: 'entries', maxEntries: 300 },
      { id: 'images', display: imageDir, size: 0, files: 0, keep: 'forever' },
    ],
  };
}
function storageRowHTML(it) {
  return html`<div class="strow">
    <div class="stmain"><b>${t(`conn.storage.item.${it.id}`)}</b><code class="stpath">${it.display}</code><small class="mut">${t(`conn.storage.item.${it.id}.what`)}</small></div>
    <div class="stmeta"><span class="num">${it.files ? fmtBytes(it.size) : t('conn.storage.empty')}</span><span class="chip2">${keepText(it)}</span></div>
  </div>`;
}
// 每张 agent 卡片里只留“怎么连的”那几行，以及这家 agent 自己特有的文件（如 Codex 的 hook 脚本、生图目录）
function howBlockHTML(a) {
  const tr = transportLines(a);
  const S = st.STORAGE || fallbackStorage();
  const imgItem = a === 'codex' ? (S.items || []).find(it => it.id === 'images') : null;
  return html`<div class="cpanel howblock">
    <h4>${t('conn.how.title')} · ${t('conn.how.transport')}</h4>
    ${lb(t('conn.how.outLabel'))}<span class="mut">${tr.out}</span>
    ${lb(t('conn.how.inLabel'))}<span class="mut">${tr.inn}</span>
    ${a === 'codex' ? html`<h4>${t('conn.how.codex.ownFiles')}</h4>
      <div class="stfiles">
        <div class="strow">
          <div class="stmain"><b>${t('conn.how.codex.hookScript')}</b><code class="stpath">${S.hookScript || '~/.config/pigeon/codex-hook.sh'}</code><small class="mut">${t('conn.how.codex.hookScriptWhat')}</small></div>
          <div class="stmeta"><span class="chip2">${t('conn.storage.keep.fixed')}</span></div>
        </div>
        ${imgItem ? storageRowHTML(imgItem) : ''}
      </div>` : ''}
    ${a === 'dsh' ? html`<h4>${t('conn.how.dsh.ownFiles')}</h4>
      <div class="stfiles">
        <div class="strow">
          <div class="stmain"><b>${t('conn.how.dsh.patchFile')}</b><code class="stpath">${S.dshPatch || '~/.config/pigeon/dsh-mcp.patch.yml'}</code><small class="mut">${t('conn.how.dsh.patchFileWhat')}</small></div>
          <div class="stmeta"><span class="chip2">${t('conn.storage.keep.fixed')}</span></div>
        </div>
      </div>` : ''}
  </div>`;
}
// 全局的“会在哪留下文件”与存储设置：单独一节放在页面下面，不在每张 agent 卡片里重复
function storageErrHTML(err) {
  if (!err) return '';
  const hasDetail = err.partialRollback || (Array.isArray(err.inNewDir) && err.inNewDir.length) || (Array.isArray(err.rollbackErrors) && err.rollbackErrors.length);
  return html`<div class="sterr" role="alert">
    <div class="sterr-head"><p class="bad">${err.error || t('conn.storage.moveFailed')}</p><button class="ghost icon sm" type="button" data-action="storage-err-close" aria-label="${t('menu.close')}">${icon('x')}</button></div>
    ${hasDetail ? html`
      ${Array.isArray(err.inNewDir) && err.inNewDir.length ? html`<div class="sterr-list"><b>${t('conn.storage.rollbackNewDir', { dir: err.toDisplay || err.to || '' })}</b><ul>${err.inNewDir.map(f => html`<li><code>${f}</code></li>`)}</ul></div>` : ''}
      ${Array.isArray(err.inOldDir) && err.inOldDir.length ? html`<div class="sterr-list"><b>${t('conn.storage.rollbackOldDir', { dir: err.fromDisplay || err.from || '' })}</b><ul>${err.inOldDir.map(f => html`<li><code>${f}</code></li>`)}</ul></div>` : ''}
      ${Array.isArray(err.rollbackErrors) && err.rollbackErrors.length ? html`<div class="sterr-list"><b>${t('conn.storage.rollbackErrors')}</b><ul>${err.rollbackErrors.map(e => html`<li><code>${e}</code></li>`)}</ul></div>` : ''}
    ` : ''}
  </div>`;
}
function storageAbandonResHTML(res) {
  if (!res) return '';
  const listHTML = (dirLabel, accessible, files, err) => html`<div class="sterr-list">
    <b>${dirLabel}</b>
    ${!accessible
      ? html`<p class="mut">${t('conn.storage.abandonInaccessible', { error: err || '' })}</p>`
      : (Array.isArray(files) && files.length
        ? html`<ul>${files.map(f => html`<li><code>${f}</code></li>`)}</ul>`
        : html`<p class="mut">${t('conn.storage.empty')}</p>`)}
  </div>`;
  return html`<div class="sterr" role="status">
    <div class="sterr-head"><p>${t('conn.storage.abandonDone')}</p><button class="ghost icon sm" type="button" data-action="storage-abandon-close" aria-label="${t('menu.close')}">${icon('x')}</button></div>
    ${res.fromDisplay ? listHTML(t('conn.storage.abandonOldDir', { dir: res.fromDisplay }), res.fromAccessible !== false, res.inOldDir, res.fromError) : ''}
    ${res.toDisplay ? listHTML(t('conn.storage.abandonNewDir', { dir: res.toDisplay }), res.toAccessible !== false, res.inNewDir, res.toError) : ''}
  </div>`;
}
// 派活产出留几天（outputs.keepDays）、原图草稿也留（outputs.keepRaw）。没开“跑完复制到项目”时不能选“不留”，不然图就没了
const KEEP_LABEL = lazy({ 0: tk('conn.outputs.keep.none'), 7: tk('conn.outputs.keep.d7'), 30: tk('conn.outputs.keep.d30'), 90: tk('conn.outputs.keep.d90'), '-1': tk('conn.outputs.keep.forever') });
function outputsKeepHTML() {
  const cur = outputsKeep(st.SRV), copy = srv(st, ['codex', 'imageCopy'], true) !== false, label = t('conn.outputs.keepDays');
  const btn = v => { const off = v === 0 && !copy;
    return html`<button type="button" data-action="srv-set" data-path="outputs.keepDays" data-v="${v}" data-num="1" aria-pressed="${bool(cur === v)}" ${off ? raw('disabled') : ''} data-tip="${off ? t('conn.outputs.keep.noneOff') : ''}">${KEEP_LABEL[v]}</button>`; };
  return html`${lb(label, t('conn.outputs.keepDaysTip'))}<span><span class="seg" role="group" aria-label="${label}">${KEEP_CHOICES.map(btn)}</span></span>
    ${swOf('outputs.keepRaw', t('conn.outputs.keepRaw'), srv(st, ['outputs', 'keepRaw'], false) === true, t('conn.outputs.keepRawTip'))}`;
}
function storageSectionHTML() {
  const S = st.STORAGE || fallbackStorage();
  if (st.SETUP?.capabilities?.storageMove === false) return html`<section class="foldsec" id="sec-storage" data-part="storage"><div class="foldsec-main static">${icon('storage')}<h2>${t('conn.storage.files')}</h2><span class="sp"></span><code class="stpath">${S.dataDirDisplay || S.dataDir}</code></div></section>`;
  const cfg = srv(st, ['storage'], {}) || {};
  const cfgDataDir = typeof cfg.dataDir === 'string' ? cfg.dataDir.trim() : (S.configuredDataDir || '');
  const draft = ui.conn.storageDraft != null ? ui.conn.storageDraft : cfgDataDir;
  const cfgKeep = Math.max(1, Math.min(365, Math.round(Number(cfg.keepDays)) || S.keepDays || 7));
  const cfgTmpDir = typeof cfg.tmpDir === 'string' ? cfg.tmpDir.trim() : (S.configuredTmpDir || '');
  const items = (S.items || []).filter(it => it.id !== 'images');
  const backToDefault = !draft.trim() && !!cfgDataDir;
  const prog = ui.conn.storageMoveProgress || (S.moving ? { done: S.moving.done, total: S.moving.total, phase: S.moving.phase } : null);
  const moving = !!ui.conn.movingStorage || !!S.moving;
  const im = S.interruptedMove || null;
  const recovering = !!ui.conn.recoveringStorage;
  const movingText = prog && prog.total > 0 ? t('conn.storage.movingProgress', { done: prog.done, total: prog.total }) : t('conn.storage.moving');
  const moveLabel = moving ? movingText : backToDefault ? t('conn.storage.moveDefault') : t('conn.storage.moveHere');
  const canMove = !moving && !im && !S.envOverride && !S.volumeUnmounted && (draft.trim() !== cfgDataDir);
  const totalBytes = items.reduce((sum, it) => sum + (Number(it.size) || 0), 0);
  const forceOpen = !!(moving || ui.conn.storageMoveErr || im || S.volumeUnmounted);
  const open = !!ui.conn.open?.storage || forceOpen;
  const entryTip = t('conn.storage.entryNote', { mcp: S.wrapper || '~/.config/pigeon/pigeon-mcp', hook: S.hookScript || '~/.config/pigeon/codex-hook.sh', dshPatch: S.dshPatch || '~/.config/pigeon/dsh-mcp.patch.yml' });
  return html`<section class="foldsec ${open ? 'open' : 'fold'}" id="sec-storage" data-part="storage">
    <div class="foldsec-h">
      <button type="button" class="foldsec-main" data-action="storage-toggle" aria-expanded="${bool(open)}">
        ${icon('storage')}<h2>${t('conn.storage.files')}</h2>
        <span class="foldsec-meta mut mono">${S.dataDirDisplay || '~/.config/pigeon'}</span>
        ${totalBytes > 0 ? html`<span class="chip2 num">${fmtBytes(totalBytes)}</span>` : ''}
        ${im || S.volumeUnmounted ? html`<span class="sdot err"></span>` : ''}
        <span class="sp"></span>
        ${icon(open ? 'up' : 'down')}
      </button>
      <i class="htip" data-tip="${entryTip}">${icon('help')}</i>
    </div>
    ${open ? html`<div class="foldsec-body"><div class="panel storage-sec">
      <div class="cpanel howblock">
        ${im ? html`<div class="stwarn" role="alert">
          <p class="bad">${t('conn.storage.interrupted', { from: im.fromDisplay || im.from || '—', to: im.toDisplay || im.to || '—', reason: im.reason || '' })}</p>
          <div class="stwarn-act">
            <button class="btn sm" type="button" data-action="storage-recover" ${moving || recovering ? raw('disabled') : ''}>${recovering ? t('conn.storage.recovering') : t('conn.storage.retryRecoverBtn')}</button>
            <button class="ghost sm" type="button" data-action="storage-abandon" ${moving || recovering ? raw('disabled') : ''}>${t('conn.storage.abandonMoveBtn')}</button>
            <small class="mut">${t('conn.storage.abandonNote')}</small>
          </div>
        </div>` : ''}
        ${storageAbandonResHTML(ui.conn.storageAbandonRes)}
        ${S.volumeUnmounted ? html`<div class="stwarn" role="alert">
          <p class="bad">${t('conn.storage.volumeUnmounted', { volume: S.volume || '', dir: S.dataDirDisplay })}</p>
          <div class="stwarn-act">
            <button class="btn sm" type="button" data-action="storage-reset-default" ${moving || !!im ? raw('disabled') : ''}>${t('conn.storage.resetDefaultBtn')}</button>
            <small class="mut">${t('conn.storage.resetDefaultNote', { volume: S.volume || '' })}</small>
          </div>
        </div>` : ''}
        ${S.legacyPending ? html`<div class="stwarn" role="status">
          <p class="mut">${t('conn.storage.legacyPending', { oldDir: S.legacyPending.display, newDir: S.legacyPending.targetDisplay })}</p>
        </div>` : ''}
        ${S.legacyDirRemaining ? html`<div class="stwarn" role="alert">
          <p class="bad">${t('conn.storage.legacyRemaining', { oldDir: S.legacyDirRemaining.display, newDir: S.legacyDirRemaining.targetDisplay })}</p>
        </div>` : ''}
        ${Array.isArray(S.legacyPathRefs) && S.legacyPathRefs.length && !S.legacyPending ? html`<div class="stwarn" role="alert">
          <p class="bad">${t('conn.storage.legacyPathRefs', { files: [...new Set(S.legacyPathRefs.map(r => r.file))].join(t('common.listSep')), dir: S.entryDirDisplay || S.defaultDataDirDisplay || '~/.config/pigeon' })}</p>
        </div>` : ''}
        <div class="stfiles">${items.map(storageRowHTML)}</div>
        <h4>${t('conn.storage.settings')}</h4>
        ${lb(t('conn.storage.dataDir'), `${t('conn.storage.dataDirTip')} · ${t('conn.storage.dataDirNote')}`)}
        <span class="stcol">
          <span class="stmove">
            <input class="txtin" data-action="storage-datadir-input" value="${draft}" placeholder="${S.defaultDataDirDisplay || '~/.config/pigeon'}" autocomplete="off" spellcheck="false" aria-label="${t('conn.storage.dataDir')}" ${S.envOverride || moving || !!im ? raw('disabled') : ''}>
            <button class="btn sm" type="button" data-action="storage-move" ${canMove ? '' : raw('disabled')}>${moveLabel}</button>
          </span>
          ${moving ? html`<small class="mut" role="status">${movingText}</small>` : ''}
          ${S.envOverride ? html`<small class="bad">${t('conn.storage.envOverride', { dir: S.dataDirDisplay })}</small>` : ''}
          ${storageErrHTML(ui.conn.storageMoveErr)}
        </span>
        ${numOf('storage.keepDays', t('conn.storage.keepDays'), cfgKeep, 1, 365, t('conn.storage.unitDay'), t('conn.storage.keepDaysTip'))}
        ${outputsKeepHTML()}
        ${textOf('storage.tmpDir', t('conn.storage.tmpDir'), cfgTmpDir, '', `${S.dataDirDisplay || '~/.config/pigeon'}/tmp`, t('conn.storage.tmpDirTip'))}
      </div>
    </div></div>` : ''}
  </section>`;
}
function chgSectionHTML() {
  const C = st.CHG, list = C?.list || [], open = !!ui.conn.open?.chg;
  const cliTip = t('changes.note', { dir: `${st.STORAGE?.dataDirDisplay || '~/.config/pigeon'}/changes`, list: 'pigeon changes', show: `pigeon changes show <${t('changes.idArg')}>`, restore: `pigeon changes restore <${t('changes.idArg')}>` });
  return html`<section class="foldsec ${open ? 'open' : 'fold'}" id="sec-chg" data-part="chg">
    <div class="foldsec-h">
      <button type="button" class="foldsec-main" data-action="chg-toggle" aria-expanded="${bool(open)}">
        ${icon('history')}<h2>${t('conn.chg.title')}</h2>
        ${C?.list ? html`<span class="chip2 num">${t('conn.chg.count', { n: list.length })}</span>` : ''}
        <span class="sp"></span>
        ${icon(open ? 'up' : 'down')}
      </button>
      <i class="htip" data-tip="${cliTip}">${icon('help')}</i>
    </div>
    ${open ? html`<div class="foldsec-body">${changesHTML()}</div>` : ''}
  </section>`;
}

/* ---------- 接入 agent ---------- */
// 保留演示里的历史对话，远程设备不提供本机接收位置。
const remoteAgent = a => a !== 'claude' && !isAcp(a);
const connections = d => (st.CONN[d] || []).filter(c => d === st.home || (st.DEV[d]?.link !== 'ssh' && remoteAgent(c.a)));
// 一台设备上的这个 agent：设备、接法、默认模型、能发能收、订阅、开关
function devRowHTML(d, c) {
  const k = `${d}:${c.a}`, D = st.DEV[d], home = d === st.home;
  const mdl = c.inn === 'nope' || c.a === 'claude' || isAcp(c.a) ? '' : html`<button type="button" class="mdlbtn" data-action="model-panel" data-dev="${d}" data-a="${c.a}" aria-expanded="${bool(ui.conn.mp === k)}">${c.model ? modelTag({ m: c.model, t: c.think }, TH[c.think] ? t('conn.dev.modelTipThink', { model: c.model, effort: TH[c.think][0] }) : t('conn.dev.modelTip', { model: c.model })) : html`<span class="mdl" data-tip="${t('conn.dev.noModelTip')}"><span>${t('conn.dev.defaultModel')}</span></span>`}</button>`;
  const isLeadHere = isLead(st, c.a, d);
  return html`<div class="arow drow ${c.role || ''} ${c.on ? '' : 'off'} ${c.na ? 'na' : ''}">
    <span class="g dev">${devIc(st, d)}</span><b data-tip="${home ? (D.os === 'win' ? D.host : t('device.thisMac')) : `${D.host} · ${LINK[D.link].label}`}">${shortDev(st, d, true)}</b>
    <span class="chips">${c.role === 'gate' ? html`<i class="flag gate" data-tip="${t('conn.dev.gateTip')}">${icon('door')}</i>` : ''}${isLeadHere ? html`<span class="chip2 lead" data-tip="${t('conn.dev.leadTip')}">${t('stage.leader')}</span>` : ''}${c.na
      ? html`<span class="chip2 na" data-tip="${t('conn.dev.naTip', { name: AG[c.a].name })}">${t('conn.notWired')}</span>`
      : html`${mdl}${c.a === 'minimax' ? html`<span class="chip2" data-tip="${t('agents.minimax.blurb')}">${icon('term')}<span>mmx</span></span>` : c.how.map(k => howChip(k, k === 'acp' ? acpScope(famOf(c.a)) : undefined))}`}</span>
    <span class="caps">${cap('out', c.out)}${cap('in', c.inn)}</span>
    ${st.SUB[`${c.a}@${d}`] ? quotaDisc(st, c.a, d) : html`<i class="quota none" data-tip="${live() ? t('conn.dev.noQuota') : t('common.noSubscription')}"></i>`}
    ${c.na ? html`<button class="sw" type="button" role="switch" aria-checked="false" disabled aria-label="${t('compose.notConnected', { name: AG[c.a].name })}"></button>` : sw(c.on, 'conn-on', t('conn.dev.switchAria', { dev: D.name, name: AG[c.a].name }), { dev: d, a: c.a })}</div>
    ${mdl && ui.conn.mp === k ? mpanelHTML(c) : ''}`;
}
function agentCardHTML(a) {
  const rows = Object.keys(st.DEV).map(d => [d, connections(d).find(c => c.a === a)]).filter(([, c]) => c);
  const home = (rows.find(([d]) => d === st.home) || [])[1], open = ui.conn.ap === a, run = hasRun(a, home);
  const f = famOf(a);
  const na = !rows.length || rows.every(([, c]) => c.na), off = !na && rows.every(([, c]) => !c.on || c.na);
  const expanded = !!ui.conn.open?.ag?.[a];
  const isLeadAny = rows.some(([d, c]) => isLead(st, c.a, d));
  const canRecv = canReceiveAgent(a, rows, f);
  const prim = home ? [st.home, home] : rows[0];
  const problem = f?.places.find(p => p.st?.error || p.st?.disabled || p.st?.present && !p.st.configured ||
    p.kind !== 'manual' && f.added?.places?.includes(p.id) && !p.st?.present);
  const missingPlugin = home && a === 'claude' && home.how.includes('plugin') && st.SETUP?.claudePlugin?.installed === false && !st.SETUP.claudePlugin.hookReceived;
  const codex = home && a === 'codex' && codexState(st.SETUP);
  const noNode = home && st.SETUP?.node && nodeState(st.SETUP) !== 'ok';
  const needsSetup = !!f?.receiverError || (f?.claudeCode?.enabled && !canRecv) || missingPlugin || codex === 'missing' || codex === 'login' || noNode;
  const info = [];
  if (!home) info.push(t('conn.card.remoteOnly'));
  if (home && f?.receiverError) info.push(f.receiverError);
  else if (home && f?.claudeCode) {
    const cli = f.claudeCode;
    if (home.on || !canRecv) info.push(!cli.available ? t('agents.claude.missing') : !cli.enabled ? t('agents.claude.disabled')
      : canRecv ? t('agents.claude.once') : `CLI · ${t(`agents.login.${cli.login}`)}`);
  } else if (home && f?.receive === 'text') info.push(t('access.text'), t(`agents.login.${f.login || 'unknown'}`));
  else if (codex === 'login') info.push(t('agents.login.loggedOut'));
  else if (codex === 'missing') info.push(t('access.noCli'));
  else if (noNode) info.push(t('access.noNode'));
  else if (canRecv && a === 'opencode' && live() && st.SRV?.agents?.opencode?.resume === true)
    info.push(catText('agents.opencode.resumeOn', 'ACP · 已允许频道续聊'));
  else if (!missingPlugin && canRecv) info.push(t(f?.acp ? 'agents.acp.once' : 'conn.card.canReceive'));
  if (home && f?.acp && !canRecv) info.push(f.grokAcp?.enabled || (!f.acp.available && f.grokAcp?.detected)
    ? grokStatus(f) : t(f.acp.available ? 'agents.acp.disabled' : 'agents.acp.missing', { command: f.acp.command }));
  if (home && problem) info.push(t('access.repair'));
  else if (home && f?.custom && !f.seen) info.push(t('access.waiting'));
  else if (home && mcpPresent(f)) info.push('MCP', t(f.seen ? 'access.seen' : 'access.waiting'));
  else if (home && a === 'claude' && home.how.includes('plugin')) info.push(t(missingPlugin ? 'access.noPlugin' : 'conn.ways.claude.plugin'));
  if (rows.length > 1) info.push(t('access.devices', { n: rows.length }));
  const statText = info.join(' · ') || t('agents.pick.added');
  return html`<section class="acard ${na ? 'na' : ''} ${expanded ? 'open' : 'fold'}" id="ag-${a}">
    <header>
      <button type="button" class="acard-main" data-action="ag-card-toggle" data-a="${a}" aria-expanded="${bool(expanded)}">
        <span class="g lg">${brand(a)}</span>
        <span class="acard-id"><h3>${AG[a].name}</h3>${isLeadAny ? html`<span class="chip2 lead" data-tip="${t('conn.dev.leadTip')}">${t('stage.leader')}</span>` : ''}${na ? html`<span class="chip2 na">${t('conn.notWired')}</span>` : off ? html`<span class="chip2 offc" data-tip="${t('conn.card.allOffTip')}">${t('conn.card.allOff')}</span>` : ''}${snoozeTag(st, a)}<span class="ag-stat ${needsSetup || (home && problem) ? 'warn' : 'mut'}">${statText}</span></span>
      </button>
      ${prim && !prim[1].na ? sw(prim[1].on, 'conn-on', t('conn.dev.switchAria', { dev: st.DEV[prim[0]].name, name: AG[a].name }), { dev: prim[0], a }) : ''}
      <button type="button" class="ghost icon chev" data-action="ag-card-toggle" data-a="${a}" aria-expanded="${bool(expanded)}" aria-label="${t(expanded ? 'conn.card.collapse' : 'conn.card.expand', { name: AG[a].name })}">${icon(expanded ? 'up' : 'down')}</button>
    </header>
    ${expanded ? html`<div class="acard-body">
      <div class="acard-acts">
        ${run ? html`<button type="button" class="chip2 cxbtn" data-action="ag-panel" data-a="${a}" aria-expanded="${bool(open)}" data-tip="${t('conn.card.settingsTipRun')}">${icon('gear')}<span>${t('set.title')}</span></button>` : ''}
        ${snoozeBtn(st, a)}${cardActionsHTML(famOf(a))}
      </div>
      ${f?.receiverError ? html`<p class="warn">${f.receiverError}</p>` : ''}
      ${removeAskHTML(famOf(a))}
      ${run && open ? runHTML(a) : ''}
      ${f?.added && hasPrefs(f) ? html`<div class="cpanel aset">${prefsHTML(f)}</div>` : ''}
      ${home || f?.added ? waysHTML(a, home) : ''}
      <div class="arows">${rows.map(([d, c]) => devRowHTML(d, c))}</div>
      ${clientGuideHTML(f, ui.conn.test?.[a], live())}
      <details class="howfold"><summary>${icon('plug')}<span>${t('conn.how.title')}</span><span class="sp"></span>${icon('down')}</summary>${howBlockHTML(a)}</details>
    </div>` : ''}
  </section>`;
}
function leadChipsHTML(setup = false) {
  const opts = leadOptions(st);
  const configured = Array.isArray(st.ALL_LEADS)
    ? st.ALL_LEADS.filter(l => l.agent !== 'minimax' && l.agent !== 'opencode')
    : leadsOf(st).map(l => ({ agent: l.agent, dev: l.dev, ...(l.place ? { place: l.place } : {}), online: opts.includes(`${l.agent}@${l.dev}`) && online(st, l.dev) }));
  const confKeys = new Set(configured.map(l => `${l.agent}@${l.dev}:${l.place || ''}`));
  const items = [];
  const seen = new Set();
  for (const k of opts) {
    const a = agOf(k), d = dvOf(k), fullKey = `${a}@${d}:`;
    if (seen.has(fullKey) || (a === 'claude' && !connections(d).find(c => c.a === a)?.how.includes('plugin'))) continue;
    seen.add(fullKey);
    items.push({ agent: a, dev: d, place: '', on: confKeys.has(fullKey), online: online(st, d) });
  }
  // Claude Code 插件和桌面 MCP 是不同入口。桌面应用的指挥权限必须明确写成 desktop。
  if ((live() || !seen.has(`claude@${st.home}:`)) && opts.includes(`claude@${st.home}`) && famOf('claude')?.places.some(p => p.id === 'desktop' && p.st?.configured)) {
    const k = `claude@${st.home}:desktop`;
    seen.add(k);
    items.push({ agent: 'claude', dev: st.home, place: 'desktop', on: confKeys.has(k), online: true });
  }
  for (const l of configured) {
    const place = l.place || '', fullKey = `${l.agent}@${l.dev}:${place}`;
    if (seen.has(fullKey)) continue;
    seen.add(fullKey);
    items.push({ agent: l.agent, dev: l.dev, place, on: true, online: !!l.online });
  }
  return html`<span class="leadchips" role="group" aria-label="${t('stage.leader')}">
    ${items.map(it => {
      const a = it.agent, d = it.dev, place = it.place, on = it.on, ok = it.online;
      const baseName = AG[a]?.name || a;
      const devLabel = d === st.home ? '' : ` · ${shortDev(st, d)}`;
      const placeLabel = place ? ` (${place})` : '';
      const label = a === 'claude' && place === 'desktop' ? t('check.desktop') : `${baseName}${devLabel}${placeLabel}`;
      const tip = !ok
        ? (on ? t('conn.lead.offlineTip', { name: label }) : t('conn.lead.cantSend', { name: nameOf(st, `${a}@${d}`) }))
        : t(on ? 'conn.lead.unsetTip' : 'conn.lead.setTip');
      return html`<button type="button" class="chip2 leadtog ${on ? 'on' : ''} ${!ok ? 'off' : ''}" data-action="toggle-lead" data-a="${a}" data-dev="${d}" data-place="${place}" aria-pressed="${bool(on)}" ${!ok && !on ? raw('disabled') : ''} data-tip="${tip}">${brand(a)}<span>${label}</span>${!ok ? html`<em class="mut">${t('common.offline')}</em>` : ''}${on ? icon('check') : ''}</button>`;
    })}
    ${setup ? '' : html`<span class="chip2 leadpigeon" data-tip="${t('conn.lead.pigeonAlwaysTip')}">${brand('you')}<span>${t('agent.you')}</span></span>`}
  </span>`;
}
function leadHTML() {
  const names = (st.ALL_LEADS || leadsOf(st)).map(l => l.agent === 'claude' && l.place === 'desktop'
    ? t('check.desktop') : nameOf(st, `${l.agent}@${l.dev}`));
  const open = !!ui.conn.leadOpen;
  return html`<div class="access-leads">
    <button type="button" data-action="access-leads" aria-expanded="${bool(open)}">
      ${icon('shield')}<b>${t('stage.leader')}</b><span>${names.join(t('common.listSep')) || t('conn.lead.you')}</span>
      ${icon(open ? 'up' : 'down')}</button>
    ${open ? html`<p class="mut">${t('conn.lead.note')}</p>${leadChipsHTML()}` : ''}
  </div>`;
}
function agentsHTML() {
  const inConn = (a, remote = false) => Object.keys(st.DEV).some(d => (!remote || d !== st.home) && connections(d).some(c => c.a === a));
  const loading = st.agentLoad === 'loading', failed = st.agentLoad === 'failed';
  const ags = st.AGS, order = ags ? [...ags.list, ...ags.custom].map(f => f.a) : AGENTS;
  const here = order.filter(a => (ags ? !!famOf(a)?.added : inConn(a)) || (AGENTS.includes(a) && inConn(a, true)));
  const query = ui.conn.search || '';
  const visible = here.filter(a => matchesAgent(famOf(a) || { a, name: AG[a]?.name, places: [] }, query));
  const detected = (ags?.list || []).filter(f => recommended(f) && matchesAgent(f, query));
  return html`<div data-part="agents" class="access">
    <div class="sechead access-head"><h2 id="sec-ag">${t('access.connected')} <span class="num">${!ags && (loading || failed) ? '—' : visible.length}</span></h2>
      <span class="sp"></span><input class="field2" type="search" data-action="access-search" autocomplete="off" spellcheck="false"
        value="${query}" placeholder="${t('access.search')}" aria-label="${t('access.search')}">
      ${scanHTML()}<button class="btn sm" type="button" data-action="ag-open" data-query="${query}" ${!ags && (loading || failed) ? raw('disabled') : ''}>${icon('plus')}${t('conn.agents.add')}</button></div>
    ${loading || failed ? html`<p class="note" role="status">${t(loading ? 'access.starting' : ags ? 'access.staleCatalog' : 'access.noCatalog')}</p>` : ''}
    ${detected.length ? html`<div class="access-quick"><span class="mut">${t('access.detected')}</span>
      ${detected.map(f => html`<button type="button" data-action="ag-pick" data-id="${f.id}" data-tip="${f.detectedBy.join(t('common.listSep')) || f.blurb}">
        <span class="g sm">${brand(f.a)}</span>${agName(f)}${icon('plus')}</button>`)}</div>` : ''}
    <div class="acards">
      ${here.length || st.ALL_LEADS?.length ? leadHTML() : ''}
      ${visible.length ? visible.map(agentCardHTML) : loading || failed ? ''
        : html`<div class="agempty" role="status"><p>${t(query ? 'access.empty' : 'conn.agents.empty')}</p>
          <button class="ghost sm" type="button" data-action="ag-open" data-query="${query}">${icon('plus')}${t('conn.agents.add')}</button></div>`}
    </div></div>`;
}

/* ---------- 远程设备的设置：经哪条中继对话转发、它多大、用过的几条 ---------- */
// 中继对话的候选：用过的（没归档、本机还在）加上本机 Codex 最近的对话
function relayChoices() {
  const R = st.RELAY || {}, out = new Map();
  for (const r of R.relays || []) if (!r.archived && !r.missing) out.set(r.id, r.title || r.id.slice(0, 8));
  for (const s of st.S) if (s.agent === 'codex' && s.dev === st.home && !s.stub && !out.has(s.id)) out.set(s.id, s.title);
  return [...out];
}
const kTok = n => (n == null ? t('conn.unreadable') : fmtTokens(n));
const effortZh = e => (e ? t('conn.relay.effort', { effort: (TH[e] || [e])[0] }) : '');
// 正在用的那条：模型、思考强度、上一轮读了多少；太大了提醒换
function relayNow(r, warnAt) {
  const big = r.context != null && r.context > warnAt;
  return html`<span class="lb">${t('conn.relay.now')}<i class="htip" data-tip="${t('conn.relay.modelNote')}">${icon('help')}</i></span><span class="rnow"><b>${r.title || r.id.slice(0, 8)}</b><span class="mono mut">${[r.model || t('conn.modelUnknown'), effortZh(r.effort)].filter(Boolean).join(' · ')}</span><span class="${big ? 'bad' : 'mut'}" data-tip="${t('conn.relay.sizeTip')}">${r.context == null ? t('conn.relay.sizeUnknown') : r.window ? t('conn.relay.sizeWin', { tokens: kTok(r.context), window: kTok(r.window) }) : t('conn.relay.size', { tokens: kTok(r.context) })}</span><button class="ghost sm" type="button" data-action="relay-open" data-id="${r.id}">${icon('jump')}${t('conn.run.codex.open')}</button></span>
    ${big ? html`<span></span><p class="rwarn">${t('conn.relay.tooBig')}</p>` : ''}`;
}
function relayOld(r) {
  const used = r.shared || (r.hosts || []).length, del = ui.conn.rdel === r.id;
  const acts = used ? html`<span class="mut">${t('conn.relay.inUse')}</span>` : r.missing ? html`<span class="mut">${t('conn.relay.missing')}</span>`
    : html`${r.archived ? '' : html`<button class="ghost sm" type="button" data-action="relay-use" data-id="${r.id}" data-host="${ui.conn.dp}">${t('conn.relay.useHere')}</button>`}
      <button class="ghost sm" type="button" data-action="relay-arch" data-id="${r.id}" data-v="${r.archived ? 'unarchive' : 'archive'}" data-tip="${r.archived ? t('conn.relay.unarchiveTip') : t('conn.relay.archiveTip')}">${r.archived ? t('conn.restore') : t('conn.relay.archive')}</button>
      ${del ? html`<button class="btn danger sm" type="button" data-action="relay-del-ok" data-id="${r.id}">${t('conn.relay.delOk')}</button><button class="ghost sm" type="button" data-action="relay-del" data-id="">${t('common.cancel')}</button>`
        : html`<button class="ghost sm" type="button" data-action="relay-del" data-id="${r.id}" data-tip="${t('conn.relay.delTip')}">${t('conn.relay.del')}</button>`}`;
  return html`<div class="rrow ${r.archived ? 'arch' : ''}"><b>${r.title || r.id.slice(0, 8)}</b><small class="mono mut">${[r.model, effortZh(r.effort), r.context != null ? t('conn.relay.last', { tokens: kTok(r.context) }) : ''].filter(Boolean).join(' · ')}</small>${r.archived ? html`<small class="mut">${t('conn.relay.archived')}</small>` : ''}<span class="sp"></span><span class="racts">${acts}</span></div>
    ${del ? html`<p class="rwarn">${t('conn.relay.delWarn')}</p>` : ''}`;
}
function devPanelHTML(d) {
  const R = st.RELAY;
  if (!R || (R.busy && !R.relays)) return html`<div class="cpanel devpanel"><small class="mut" role="status">${t('conn.loading')}</small></div>`;
  if (R.err && !R.relays) return html`<div class="cpanel devpanel"><small class="bad" role="status">${R.err}</small></div>`;
  const by = R.byHost || {}, own = by[d] || '', cur = own || R.shared || '', row = (R.relays || []).find(r => r.id === cur), warnAt = R.warnAt || 150000;
  const ch = relayChoices(), opt = (v, l, sel) => html`<option value="${v}" ${v === sel ? raw('selected') : ''}>${l}</option>`;
  const withCur = (id) => (id && !ch.some(([v]) => v === id) ? [[id, relayTitle(id)]] : []);
  const old = (R.relays || []).filter(r => r.id !== cur);
  return html`<div class="cpanel devpanel" aria-busy="${bool(!!R.busy)}">
    <h4 data-tip="${t('conn.relay.panelTip')}">${t('conn.relay.title')} <button class="ghost sm" type="button" data-action="refresh-local">${icon('undo')}${t('conn.refreshLocal')}</button></h4>
    <span class="lb" data-tip="${t('conn.relay.thisViaTip')}">${t('conn.relay.thisVia')}</span><span><select class="pick" data-action="relay-pick" data-host="${d}" aria-label="${t('conn.relay.pickAria', { name: st.DEV[d].name })}">${opt('', R.shared ? t('conn.relay.followShared', { title: relayTitle(R.shared) }) : t('conn.relay.followSharedNone'), own)}${[...ch, ...withCur(own)].map(([v, l]) => opt(v, l, own))}</select></span>
    <span class="lb" data-tip="${t('conn.relay.sharedTip')}">${t('conn.relay.shared')}</span><span><select class="pick" data-action="relay-pick" data-host="" aria-label="${t('conn.relay.sharedAria')}">${opt('', t('conn.relay.unset'), R.shared || '')}${[...ch, ...withCur(R.shared)].map(([v, l]) => opt(v, l, R.shared || ''))}</select></span>
    ${row ? relayNow(row, warnAt) : html`<span></span><small class="mut">${cur ? t('conn.relay.notFound') : t('conn.relay.howTo')}</small>`}
    ${old.length ? html`<h4>${t('conn.relay.used', { n: old.length })}</h4><div class="rlist">${old.map(relayOld)}</div>` : ''}
    ${R.err ? html`<small class="bad" role="status">${R.err}</small>` : ''}
  </div>`;
}

/* ---------- 设备 ---------- */
function devCardHTML(d) {
  const D = st.DEV[d], L = LINK[D.link], home = d === st.home, ssh = D.link === 'ssh', list = ssh ? st.CONN[d] || [] : connections(d);
  const expanded = !!ui.conn.open?.dev?.[d];
  const onN = list.filter(c => c.on && !c.na).length;
  const devStat = list.length ? t('conn.dev.agentCount', { n: onN, total: list.length }) : t(live() ? 'conn.dev.noApps' : 'conn.dev.noAgents');
  const retry = live() ? html`<button class="ghost sm" type="button" data-action="reconnect" data-dev="${d}" data-tip="${t('common.reconnectTip')}">${t('common.reconnect')}</button>` : html`<button class="ghost sm" type="button" data-action="reconnect" data-dev="${d}">${t('common.retry')}</button>`;
  const agChip = c => html`<button type="button" class="agchip ${c.on && !c.na ? '' : 'off'}" data-action="ag-jump" data-a="${c.a}" data-tip="${c.na ? t('conn.notWired') : c.on ? t(c.role === 'gate' ? 'conn.dev.chipTipGate' : c.role === 'via' ? 'conn.dev.chipTipVia' : 'conn.dev.chipTip') : t('conn.dev.off')}">${brand(c.a)}<span>${AG[c.a].name}</span>${c.role === 'gate' ? html`<i class="flag gate">${icon('door')}</i>` : ''}</button>`;
  const receive = srv(st, ['remote', 'accept'], 'off');
  return html`<section class="dcard ${ui.conn.fresh === d ? 'fresh' : ''} ${expanded ? 'open' : 'fold'}">
    <header>
      <button type="button" class="dcard-main" data-action="dev-card-toggle" data-dev="${d}" aria-expanded="${bool(expanded)}">
        <span class="g dev lg">${devIc(st, d)}</span>
        <span class="dcard-id"><b class="dtitle">${D.name}</b><span class="chip2 link" data-tip="${t('common.labelTip', { label: L.label, tip: L.tip })}">${icOf(L)}<span>${L.label}</span></span>${isPaused(st, d) ? html`<span class="chip2 pz">${icon('pause')}<span>${t('ear.paused')}</span></span>` : ''}${online(st, d) ? '' : html`<span class="chip2 off" role="status">${icon('x')}<span>${t('common.offline')}</span></span>`}<span class="ag-stat mut">${devStat}</span></span>
      </button>
      ${ssh ? html`<button class="ghost sm" type="button" data-action="ssh-check" data-dev="${d}">${t('conn.ssh.check')}</button>` : online(st, d) ? '' : retry}
      <button class="ghost icon ${st.paused.dev[d] ? 'on' : ''}" type="button" data-action="pause-dev" data-dev="${d}" data-tip="${st.paused.dev[d] ? t('conn.dev.resumeTip') : t('conn.dev.pauseTip')}">${icon(st.paused.dev[d] ? 'play' : 'pause')}</button>
      <button class="ghost icon chev" type="button" data-action="dev-card-toggle" data-dev="${d}" aria-expanded="${bool(expanded)}" aria-label="${t(expanded ? 'conn.dev.collapse' : 'conn.dev.expand', { name: D.name })}">${icon(expanded ? 'up' : 'down')}</button>
    </header>
    ${expanded ? html`<div class="dcard-body">
      <div class="dcard-acts">
        <h2 class="dname" data-action="rename" data-dev="${d}" data-tip="${named(st, d) ? t('conn.dev.renameTipHost', { host: D.host }) : t('conn.dev.renameTip')}"><span>${D.name}</span>${icon('pen')}</h2>
        <span class="sp"></span>
        ${home || ssh ? '' : html`<button class="chip2 cxbtn" type="button" data-action="dev-panel" data-dev="${d}" aria-expanded="${bool(ui.conn.dp === d)}" data-tip="${t('conn.dev.settingsTip')}">${icon('gear')}<span>${t('conn.relay.title')}</span></button>`}
        ${home ? '' : html`<button class="ghost ${ssh ? 'sm' : 'icon'}" type="button" data-action="rm-dev" data-dev="${d}" data-tip="${ssh ? t('conn.ssh.remove') : live() ? t('conn.dev.removeTipLive') : t('conn.dev.removeTip')}">${ssh ? t('conn.ssh.remove') : icon('more')}</button>`}
      </div>
      ${home ? html`<div class="trow"><label for="ssh-receive">${t('conn.ssh.receive')}</label>
        <select class="pick" id="ssh-receive" data-action="ssh-receive">${['off', 'ask', 'auto'].map(v => html`<option value="${v}" ${v === receive ? raw('selected') : ''}>${t(`conn.ssh.${v}`)}</option>`)}</select></div>`
        : !ssh && ui.conn.dp === d ? devPanelHTML(d) : ''}
      <div class="dags ${ssh ? 'ssh-agents' : ''}">${list.length ? list.map(c => ssh
        ? html`<span class="agchip ${c.on ? '' : 'off'}">${brand(c.a)}<span>${AG[c.a].name}</span>${c.on ? '' : html`<small class="mut">${t('conn.ssh.unavailable')}</small>`}</span>` : agChip(c))
        : html`<p class="note">${ssh ? t(D.checked ? 'conn.ssh.noAgents' : 'conn.ssh.unchecked') : live() ? t('conn.dev.noApps') : t('conn.dev.noAgents')}</p>`}</div>
    </div>` : ''}</section>`;
}
// 应用模式下移除过的设备列在下面，能恢复
const hiddenHTML = () => (st.HIDDEN || []).length ? html`<div class="panel hiddendev"><span class="mut">${t('conn.hidden')}</span>${st.HIDDEN.map(h => html`<span class="hd"><b>${h.name}</b><button class="ghost sm" type="button" data-action="restore-dev" data-dev="${h.id}">${icon('undo')}${t('conn.restore')}</button></span>`)}</div>` : '';
const devsHTML = () => html`<div data-part="devs"><div class="sechead"><h2 id="sec-dev">${t('conn.devs.title')}</h2><span class="sp"></span><button class="btn sm" type="button" data-action="adddev">${icon('plus')}${t('common.addDevice')}</button></div>
  <div class="dcards">${Object.keys(st.DEV).filter(d => st.DEV[d].configured !== false).map(devCardHTML)}</div>${live() ? hiddenHTML() : ''}</div>`;

/* ---------- 页头：跳到哪一节、magpie 连没连上、图例 ---------- */
function headHTML() {
  const M = st.MPQ, bird = icon('bird');
  const mv = { ver: M.ver, n: M.cards, at: M.at, groups: st.MAGPIE.groups.length };
  const liveTip = st.MAGPIE.on ? t('conn.head.mpLiveGroups', mv) : t('conn.head.mpLive', mv);
  const chipState = M.state === 'live' ? ['conn.head.mpOn', liveTip]
    : M.state === 'off' ? ['conn.head.mpOff', t('conn.head.mpOffTipLive')]
    : M.state === 'demo' && st.MAGPIE.on ? ['conn.head.mpExample', t('conn.head.mpDemoTip', { n: st.MAGPIE.groups.length })] : null;
  const chip = chipState ? html`<button type="button" data-action="open-integrations" aria-label="${t(chipState[0])}"
      class="chip2 mgc ${M.state === 'off' ? 'off' : ''}" data-tip="${chipState[1]}">${bird}<span>${t(chipState[0])}</span></button>` : '';
  const jump = (id, l) => html`<button type="button" data-action="conn-jump" data-v="${id}">${l}</button>`;
  return html`<div class="head access-top" data-part="head"><h1>${t('nav.conn')}</h1><span class="seg cjump" role="group" aria-label="${t('conn.head.jump')}">${jump('sec-ag', t('conn.head.jumpAgents'))}${jump('sec-dev', t('conn.devs.title'))}${jump('sec-storage', t('conn.head.jumpStorage'))}${jump('sec-chg', t('conn.head.jumpChg'))}${jump('sec-rules', t('conn.head.jumpRules'))}${jump('sec-use', t('conn.usage.title'))}</span><span class="sp"></span>${chip}
    <span class="legend">${['yes', 'part', 'nope'].map(k => html`<i class="cap ${k}" role="img" aria-label="${t('conn.head.legend', { label: CAP.legend[k] })}" data-tip="${CAP.legend[k]}">${icon('out')}</i>`)}</span></div>`;
}
const rules2HTML = () => {
  const list = live() ? st.RULES2.filter(r => r.id !== 'split') : st.RULES2;
  return html`<div class="panel rules2" data-part="rules2">${list.map(r => html`<div class="trow"><span data-tip="${r.tip}">${r.t}</span>${r.kind === 'sw'
    ? html`<button class="sw" type="button" role="switch" aria-checked="${bool(r.on)}" data-action="rule2" data-id="${r.id}" aria-label="${r.t}"></button>`
    : r.kind === 'pick' ? html`<span class="pickunit"><select class="pick" data-action="rule2-pick" data-id="${r.id}" aria-label="${r.t}">${r.opts.map(v => html`<option value="${v}" ${v === r.v ? raw('selected') : ''}>${v}</option>`)}</select>${r.unit ? html` <span class="mut">${r.unit}</span>` : ''}</span>`
    : html`<span class="lock" data-tip="${t('conn.rules2.locked')}">${icon('check')}</span>`}</div>`)}</div>`;
};

/* ---------- 连接检查：放在接入页最上面。必须的几步没做完时默认展开，做完了收成一行“都好了” ---------- */
// 判断哪步好了、还差几步在 core/setup.js。每一步没好时给能照做的下一步：命令能复制，按钮能重新检查。
// 应用是从安装包里（或被系统挪到临时位置）打开的：装插件用的路径推出安装包后就没了，不给命令，改说 conn.transient 那句（GET /api/setup 的 marketplaceTransient）
const extLink = (href, text) => html`<a class="extl" href="${href}" target="_blank" rel="noopener">${text}${icon('ext')}</a>`;
const nodeOrg = () => extLink('https://nodejs.org', 'nodejs.org');
// id 是哪一步（演示里点了就当那一步做好了；应用里都是重读一遍）
const recheckBtn = (id = '') => html`<button class="ghost sm" type="button" data-action="setup-recheck" data-id="${id}" ${ui.conn.checking ? raw('disabled') : ''}>${icon('undo')}${t(ui.conn.checking ? 'conn.setup.checking' : 'conn.setup.recheck')}</button>`;
function nodeRow(S0, s) {
  const cmd = nodeCmd(S0), n = S0.node || {};
  if (s === 'ok') return { desc: [n.version, n.path].filter(Boolean).join(' · ') };
  const desc = s === 'old' ? t(cmd ? 'conn.setup.nodeOldCmd' : 'conn.setup.nodeOld', { ver: n.version, min: NODE_MIN }) : s === 'broken' ? t('conn.setup.nodeBroken', { path: n.path }) : t('conn.setup.nodeMissing');
  return { desc, act: recheckBtn('node'), body: cmd
    ? html`<div class="cmdlist">${cmdBox(cmd)}</div><small class="mut">${fill(t('conn.setup.nodeOr'), { link: nodeOrg() })}</small>`
    : html`<small class="mut">${fill(t('conn.setup.nodeGet'), { link: nodeOrg() })}</small>` };
}
function claudeRow(S0, s) {
  if (s === 'ok') return { desc: t('conn.setup.claudeOk') };
  if (s === 'noHook') return { desc: t('conn.setup.claudeInst'), act: recheckBtn('claude') };
  if (s === 'transient') return { desc: t('conn.transient'), act: recheckBtn('claude') };
  const cmd1 = S0.marketplacePath ? `/plugin marketplace add ${S0.marketplacePath}` : '';
  return { desc: t('conn.setup.claudeInstall'), act: recheckBtn('claude'),
    body: html`<div class="cmdlist">${cmd1 ? cmdBox(cmd1) : ''}${cmdBox('/plugin install pigeon@pigeon')}</div><small class="mut">${t('conn.setup.claudeThen')}</small>` };
}
function codexRow(S0, s) {
  if (s === 'ok') return { desc: t('conn.setup.codexOk') };
  if (s === 'unsure') return { desc: t('conn.setup.codexUnsure') };
  const missing = s === 'missing';
  return { desc: t(missing ? 'conn.setup.codexMissing' : 'conn.setup.codexLogin'), act: recheckBtn('codex'),
    body: html`<div class="cmdlist">${cmdBox(missing ? 'npm i -g @openai/codex' : codexLoginCmd(S0))}</div><small class="mut">${t(missing ? 'conn.setup.codexMissingThen' : 'conn.setup.codexThen')}</small>` };
}
function leadRow(s) {
  const names = (st.ALL_LEADS || leadsOf(st)).filter(l => l.dev === st.home && canLead(st, l.agent, l.dev)).map(l => l.agent === 'claude' && l.place === 'desktop' ? t('check.desktop') : AG[l.agent]?.name || l.agent).join(t('common.listSep'));
  return { desc: s === 'ok' ? t('conn.setup.leadOk', { names }) : t('conn.setup.leadNone'), body: html`<small class="mut">${t('conn.lead.note')}</small><div class="leadin check-links">${leadChipsHTML(true)}${s === 'ok' ? '' : setupLinks(st)}</div>`, act: s === 'ok' ? '' : addForCheck() };
}
function setupHTML() {
  const S = setupStatus(st);
  if (!S.known) return html`<div data-part="setup" hidden></div>`;
  const S0 = st.SETUP, H = st.HOOKS || {}, open = !!ui.conn.open?.setup;
  const TITLE = { node: t('conn.setup.node'), claude: t('conn.setup.claude'), codex: t('conn.setup.codexLoginTitle'),
    lead: t('conn.setup.lead'), receiver: t('check.receiver'), verify: t('check.title') };
  if (!open) {
    return html`<div data-part="setup"><div class="setup-bar access-check ${S.ok ? 'ok' : 'todo'}">
      <span class="sdot ${S.ok ? 'ok' : 'warn'}"></span>
      <b>${t('conn.setup.title')}</b>
      <span class="mut">${S.ok ? t('conn.setup.allOk') : t('conn.setup.pending', { n: S.pending })}</span>
      ${S.ok ? '' : html`<span>${TITLE[S.steps.find(s => !s.ok).id]}</span>`}
      <span class="sp"></span><button class="ghost sm" type="button" data-action="setup-toggle" aria-expanded="false">${t(S.ok ? 'conn.setup.details' : 'access.continue')}</button></div></div>`;
  }
  const rows = { node: s => nodeRow(S0, s), claude: s => claudeRow(S0, s), codex: s => codexRow(S0, s),
    lead: leadRow, receiver: s => receiverRow(st, S.route, s, recheckBtn('receiver')), verify: () => verifyRow(st, S) };
  // 一步：编号（好了是勾，说不准是问号），标题、一句话、照做的命令，右边重新检查
  const step = (cls, mark, title, r) => html`<div class="setup-row ${cls}"><span class="snum">${mark}</span><div class="smeta"><b>${title}</b>${r.desc ? html`<small class="mut">${r.desc}</small>` : ''}${r.body || ''}</div>${r.act ? html`<span class="sp"></span>${r.act}` : ''}</div>`;
  const must = S.steps.map((s, i) => {
    const waiting = s.id === 'verify' && S.steps.some(x => x.id !== 'verify' && !x.ok);
    const cls = s.state === 'unsure' ? 'warn' : s.ok ? 'ok' : waiting ? 'dim' : s.id === 'verify' ? 'next' : 'todo';
    return step(cls, s.state === 'unsure' ? '?' : s.ok ? icon('check') : String(i + 1), TITLE[s.id], rows[s.id](s.state));
  });
  // 可选的几项：不算进“还差几步”
  const ags = (st.AGS?.list || []).filter(f => f.receive !== 'text');
  const mcpOn = ags.filter(f => f.added && mcpPresent(f)), notYet = ags.filter(f => !f.added && f.detected);
  const opt = (ok, title, desc, act = '') => html`<div class="setup-row optrow"><span class="sdot ${ok ? 'ok' : ''}"></span><div class="smeta"><b>${title}</b><small class="mut">${desc}</small></div><span class="sp"></span>${act}</div>`;
  const opts = S.opt.map(o => o.id === 'hooks'
    ? opt(o.ok, t('conn.setup.codex'), H.installed ? (H.working ? t('conn.setup.codexWorking') : t('conn.setup.codexInstalled')) : t('conn.setup.codexOff'),
      H.installed ? '' : html`<button class="ghost sm" type="button" data-action="setup-cx-hooks" ${H.busy ? raw('disabled') : ''}>${t('conn.setup.codexOn')}</button>`)
    : o.id === 'mcp'
      ? opt(o.ok, t('conn.setup.mcp'),
        mcpOn.length ? (notYet.length ? t('conn.setup.mcpOnMore', { names: mcpOn.map(agName).join(t('common.listSep')), more: notYet.map(agName).join(t('common.listSep')) }) : t('conn.setup.mcpOn', { names: mcpOn.map(agName).join(t('common.listSep')) }))
          : t('conn.setup.mcpOff'),
        html`<button class="ghost sm" type="button" data-action="ag-open">${t('conn.agents.add')}</button>`)
      : opt(o.ok, t('conn.setup.sessions'), o.ok ? t('conn.setup.sessionsN', { n: S.sessN }) : t('conn.setup.sessionsNone'),
        html`<button class="ghost sm" type="button" data-action="refresh-local">${icon('undo')}${t('conn.refreshLocal')}</button>`));
  return html`<div data-part="setup"><section class="panel setup-card ${S.ok ? 'ok' : 'todo'}" aria-labelledby="setup-h">
    <header><div><b id="setup-h" tabindex="-1">${t('conn.setup.title')}</b><small class="mut">${S.ok ? t('conn.setup.subDone') : t('conn.setup.subPending', { n: S.pending })}</small></div><span class="sp"></span>
      ${recheckBtn()}<button class="ghost sm" type="button" data-action="setup-toggle" aria-expanded="true">${t('common.collapse')}</button></header>
    <h4 class="setup-h">${t('conn.setup.must')}</h4>
    ${must}
    <details class="access-optional"><summary class="setup-h">${t('conn.setup.optional')}</summary>${opts}</details>
  </section></div>`;
}

/* ---------- 移除设备：先在页内确认，写清会一起去掉多少；指挥在那台上时不让删 ---------- */
function rmHTML() {
  const d = ui.conn.rm, D = d && st.DEV[d];
  if (!D) return html`<div data-part="rm" hidden></div>`;
  const imp = removalImpact(st, d);
  return html`<div data-part="rm"><div class="scrim" data-action="rm-cancel"></div>
    <div class="sheet confirm" role="alertdialog" aria-label="${t('conn.rm.aria', { name: D.name })}" aria-describedby="rm-desc">
      <div class="sheet-head"><h2>${t('conn.rm.title', { name: D.name })}</h2><span class="sp"></span><button class="x" type="button" data-action="rm-cancel" aria-label="${t('menu.close')}">${icon('x')}</button></div>
      <div class="sheet-body"><p id="rm-desc">${imp.isLead
        ? t('conn.rm.isLead', { name: leadsOf(st).filter(l => l.dev === d).map(l => nameOf(st, `${l.agent}@${l.dev}`)).join(t('common.listSep')) })
        : D.link === 'ssh' ? t('conn.ssh.removeTip')
        : fill(t(live() ? 'conn.rm.live' : 'conn.rm.demo'), { sessions: html`<b>${fmtNum(imp.sessions)}</b>`, tasks: html`<b>${fmtNum(imp.tasks)}</b>`, queue: html`<b>${fmtNum(imp.queue)}</b>` })}</p></div>
      <div class="sheet-foot"><span class="sp"></span>${imp.isLead
        ? html`<button class="btn" type="button" data-action="rm-cancel" data-focus="rm-ok">${t('notch.over.gotIt')}</button>`
        : html`<button class="ghost" type="button" data-action="rm-cancel">${t('common.cancel')}</button><button class="btn danger" type="button" data-action="rm-dev-ok" data-dev="${d}" data-focus="rm-ok">${t('conn.rm.ok')}</button>`}</div>
    </div></div>`;
}

/* ---------- 添加设备：先选怎么连，再选哪台 ---------- */
// 每种连法一句说明；应用里还没做的两种置灰，写清楚为什么
const LINK_DESC = lazy({ codex: tk('conn.sheet.link.codex'), ssh: tk('conn.sheet.link.ssh'), magpie: tk('conn.sheet.link.magpie') });
function sheetReady(sh) {
  if (sh.link === 'ssh') return !sh.busy && (sh.step === 1 || Boolean(sh.host.trim()) && (!sh.port || /^\d{1,5}$/.test(sh.port) && +sh.port > 0 && +sh.port <= 65535));
  if (live()) return sh.step === 1 ? sh.link === 'codex' : !!srv(st, ['post', 'relayThread'], '');
  const codex = sh.link === 'codex', viaMp = sh.link === 'magpie', mf = st.MP_FOUND.find(f => f.id === sh.mp);
  const mpApps = mf ? sh.apps.filter(a => mf.apps.includes(a)) : [];
  return sh.step === 1 ? !!sh.link : viaMp ? !!(mf && mf.mcp && mf.helper && mpApps.length) : (codex ? !!sh.name : !!(sh.host || '').trim()) && !!(sh.apps.length || (codex && sh.only));
}
// 应用模式的第二步：说明会做什么、花 token，列出现在知道的远程电脑（移除过的能恢复）
function liveStep2() {
  const relay = srv(st, ['post', 'relayThread'], ''), known = Object.keys(st.DEV).filter(d => d !== st.home && st.DEV[d].link === 'codex');
  return html`<h3>${t('conn.sheet.viaCodex')}</h3>
    <p class="mpnote">${t('conn.sheet.liveNote')}</p>
    <p class="snote">${icon('key')}<span>${t('conn.sheet.cost')}</span></p>
    <h3>${t('conn.relay.title')} <button class="ghost sm" type="button" data-action="refresh-local">${icon('undo')}${t('conn.refreshLocal')}</button></h3>
    <select class="pick" data-action="relay-pick" data-host="" aria-label="${t('conn.relay.title')}"><option value="" ${relay ? '' : raw('selected')}>${t('conn.relay.unset')}</option>${relayChoices().concat(relay && !relayChoices().some(([v]) => v === relay) ? [[relay, relayTitle(relay)]] : []).map(([v, l]) => html`<option value="${v}" ${v === relay ? raw('selected') : ''}>${l}</option>`)}</select>
    ${relay ? '' : html`<p class="snote">${icon('x')}<span>${t('conn.sheet.noRelay')}</span></p>`}
    <h3>${t('conn.sheet.known')}</h3>
    <div class="found">${known.map(d => html`<span class="fd on" data-tip="${st.DEV[d].host}">${devIc(st, d)}<span>${st.DEV[d].name}</span></span>`)}${(st.HIDDEN || []).map(h => html`<button type="button" class="fd" data-action="restore-dev" data-dev="${h.id}" data-tip="${t('conn.sheet.restoreTip')}">${icon('undo')}<span>${h.name}</span></button>`)}${known.length || (st.HIDDEN || []).length ? '' : html`<span class="mut">${t('conn.sheet.noneYet')}</span>`}</div>`;
}
function sheetHTML() {
  const sh = ui.conn.sheet;
  if (!sh) return html`<div data-part="sheet" hidden></div>`;
  const codex = sh.link === 'codex', ssh = sh.link === 'ssh', viaMp = sh.link === 'magpie', mpOff = st.MPQ.state === 'off';
  const opts = ['codex', 'ssh', 'magpie'].filter(k => k !== 'codex' || st.SETUP?.capabilities?.remote !== false).map(k => {
    const no = k !== 'magpie' ? '' : live() ? t('conn.sheet.liveNo.magpie') : mpOff ? t('conn.sheet.mpOff') : '';
    const demoOnly = !live() && k === 'magpie';
    return html`<button type="button" class="opt ${sh.link === k && !no ? 'on' : ''}" data-action="sheet-link" data-link="${k}" ${no ? raw('disabled') : ''} aria-describedby="opt-${k}">
      <span class="opt-ic">${icOf(LINK[k])}</span><b>${LINK[k].label}</b>${no ? html`<em>${live() ? t('conn.sheet.notYet') : t('conn.sheet.off')}</em>` : demoOnly ? html`<em data-tip="${t('conn.sheet.demoTip')}">${t('conn.sheet.demo')}</em>` : ''}
      <small id="opt-${k}" class="${no ? 'optno' : 'mut'}">${no || LINK_DESC[k]}</small></button>`; });
  const mf = st.MP_FOUND.find(f => f.id === sh.mp);
  const chk = (ok, text, fix) => html`<li class="${ok ? 'ok' : 'no'}"><i>${ok ? icon('check') : '!'}</i><span>${text}${!ok && fix ? html`<small>${fix}</small>` : ''}</span></li>`;
  const mpWhere = html`<div class="found">${st.MP_FOUND.map(f => html`<button type="button" class="fd ${sh.mp === f.id ? 'on' : ''}" data-action="sheet-mp" data-id="${f.id}" ${f.added ? html`disabled data-tip="${t('conn.sheet.added')}"` : html`data-tip="${f.host} · ${f.addr}"`}>${svg(IC[f.os])}<span>${f.id}</span><small class="mut">${f.host}</small></button>`)}</div>
    ${mf ? html`<ul class="mpchk">${chk(true, t('conn.sheet.mp.added', { id: mf.id, addr: mf.addr }))}
      ${chk(mf.mcp, t('conn.sheet.mp.mcp'), t('conn.sheet.mp.mcpFix'))}
      ${chk(mf.helper, mf.helper ? t('conn.sheet.mp.helperFound', { names: mf.apps.map(a => AG[a].name).join(t('common.listSep')) }) : t('conn.sheet.mp.helper'), t('conn.sheet.mp.helperFix'))}</ul>` : ''}
    <p class="mpnote mut">${t('conn.sheet.mp.note')}</p>`;
  const where = viaMp ? mpWhere
    : html`<div class="found">${st.FOUND.map(f => html`<button type="button" class="fd ${sh.name === f.name ? 'on' : ''}" data-action="sheet-found" data-name="${f.name}" ${f.added ? html`disabled data-tip="${t('conn.sheet.added')}"` : ''}>${svg(IC[f.os])}<span>${f.name}</span></button>`)}</div>`;
  const apps = AGENTS.filter(remoteAgent).map(a => {
    const gate = codex && sh.only && a === 'codex', on = gate || sh.apps.includes(a), miss = viaMp && mf && !mf.apps.includes(a);
    return html`<button type="button" class="app ${on && !miss ? 'on' : ''}" data-action="sheet-app" data-a="${a}" ${gate || miss ? raw('disabled') : ''} ${miss ? html`data-tip="${t('conn.sheet.appMissing')}"` : ''} aria-pressed="${bool(on && !miss)}">
      <span class="g">${brand(a)}</span><b>${AG[a].name}</b>${gate ? html`<i class="flag gate" data-tip="${t('stage.group.gate')}">${icon('door')}</i>` : codex && sh.only && on ? html`<em data-tip="${t('conn.sheet.viaTip')}">${icon('via')}</em>` : ''}<i class="tick">${icon('check')}</i></button>`;
  });
  const alias = (viaMp ? mf && mf.host : codex ? sh.name : (sh.host || '').trim().split('@').pop()) || t('conn.sheet.aliasPh');
  const step2 = ssh ? html`<div class="ssh-endpoint">
      <label>${t('conn.ssh.host')}<input class="field2" data-action="sheet-text" data-f="host" maxlength="255" placeholder="user@host" value="${sh.host}" spellcheck="false" autocomplete="off"></label>
      <label>${t('conn.ssh.port')}<input class="field2" type="number" data-action="sheet-text" data-f="port" min="1" max="65535" placeholder="22" value="${sh.port}"></label>
      <label>${t('conn.ssh.platform')}<select class="pick" data-action="sheet-os"><option value="unix" ${sh.os === 'unix' ? raw('selected') : ''}>macOS / Linux</option><option value="win" ${sh.os === 'win' ? raw('selected') : ''}>Windows</option></select></label>
    </div><h3>${t('conn.ssh.name')}</h3><input class="field2" data-action="sheet-text" data-f="alias" maxlength="24" value="${sh.alias}" aria-label="${t('conn.ssh.name')}">
    ${sh.err ? html`<p class="ssh-err" role="alert">${sh.err}</p>` : ''}
    <p class="mpnote">${t(live() ? 'conn.ssh.help' : 'conn.ssh.demoHelp')}</p>` : live() ? liveStep2() : html`<h3>${t('conn.sheet.which')}</h3>${where}
             <h3>${t('conn.sheet.name')}</h3><input class="field2" id="dev-alias" data-action="sheet-text" data-f="alias" maxlength="24" placeholder="${alias}" value="${sh.alias || ''}" autocomplete="off" aria-label="${t('conn.sheet.nameAria')}">
             <h3>${t('conn.sheet.apps')} ${codex ? html`<span class="sp"></span><label class="only" data-tip="${t('conn.sheet.onlyTip')}"><span>${t('conn.sheet.only')}</span><button class="sw" type="button" role="switch" aria-checked="${bool(sh.only)}" data-action="sheet-only"></button></label>` : ''}</h3>
             <div class="apps">${apps}</div>`;
  const step = sh.step;
  return html`<div data-part="sheet"><div class="scrim" data-action="closesheet"></div>
    <div class="sheet" role="dialog" aria-label="${t('common.addDevice')}">
      <div class="sheet-head"><h2>${t('common.addDevice')}</h2><span class="dots"><i class="${step === 1 ? 'on' : ''}"></i><i class="${step === 2 ? 'on' : ''}"></i></span><span class="sp"></span><button class="x" type="button" data-action="closesheet" aria-label="${t('menu.close')}">${icon('x')}</button></div>
      <div class="sheet-body step-${step}">
        ${step === 1 ? html`<h3>${t('conn.sheet.how')}</h3><div class="opts">${opts}</div>` : step2}
      </div>
      <div class="sheet-foot">${step === 2 ? html`<button class="ghost" type="button" data-action="sheetback">${t('conn.sheet.back')}</button>` : ''}<span class="sp"></span>
        <button class="btn" type="button" data-action="${step === 1 ? 'sheetnext' : live() && !ssh ? 'sheet-refresh' : 'sheetdone'}" ${sheetReady(sh) ? '' : raw('disabled')}>${step === 1 ? t('conn.sheet.next') : sh.busy ? t('conn.ssh.pending') : live() && !ssh ? t('common.reconnect') : t('conn.sheet.add')}</button></div>
    </div></div>`;
}

/* ---------- 浮层（添加设备、移除确认）：焦点放进去，Tab 不出去，Esc 一次只关最上面一层 ---------- */
const focusables = box => [...box.querySelectorAll('button:enabled, a[href], input:enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]')].filter(el => el.getClientRects().length);
function trapTab(e, box) {
  const items = focusables(box), index = items.indexOf(document.activeElement);
  if (index < 0 || (e.shiftKey ? index === 0 : index === items.length - 1)) {
    e.preventDefault();
    items.at(e.shiftKey ? -1 : 0)?.focus();
  }
}
// 焦点不在浮层里就放进去：移除确认放主按钮，添加设备放选中的那种连法
function focusLayer(name) {
  const box = $(`[data-part="${name}"] .sheet`);
  if (!box || box.contains(document.activeElement)) return;
  ($('[data-focus="rm-ok"], .opt.on', box) || focusables($('.sheet-body', box) || box)[0] || focusables(box)[0])?.focus({ preventScroll: true });
}
// 关浮层后焦点还给打开它的元素；那个元素不在了（比如设备删掉了）就给 fallback
function focusBack(from, fallback) {
  const el = from?.isConnected && from !== document.body ? from : fallback;
  el?.focus({ preventScroll: true });
}
// Esc：关掉最上面那层（移除确认盖在添加设备上面），关了返回 true
export function escTop() {
  // 浮层只画在接入页；在别的页按 Esc 不去关看不见的东西
  if (ui?.view !== 'conn') return false;
  if (ui?.conn.rm) { store.cancelRemove(); return true; }
  if (ui?.conn.sheet) { store.closeSheet(); return true; }
  return false;
}

export function mountConn(main) {
  // 搜索时保留输入法组合和光标。切换开关、模型时只给新展开的行加动效。
  const agents = ch => {
    if (ch && store.touched(ch, 'ui.conn.search') && document.activeElement?.dataset?.action === 'access-search') {
      mpart(main, 'agents', agentsHTML());
    } else {
      const expanded = new Set([...(main.querySelectorAll?.('.acard.open') || [])].map(el => el.id));
      const root = part(main, 'agents', agentsHTML());
      if (ch && !reduce) for (const el of root.querySelectorAll('.acard.open')) {
        if (!expanded.has(el.id)) el.classList.add('access-enter');
      }
    }
  };
  const devs = () => { part(main, 'devs', devsHTML()); if (ui.conn.fresh) store.set('ui.conn.fresh', '', true); };
  const setup = () => {
    const keepOptional = $('.access-optional', main)?.open;
    const root = part(main, 'setup', setupHTML());
    if (keepOptional && $('.access-optional', root)) $('.access-optional', root).open = true;
  };
  const storage = () => part(main, 'storage', storageSectionHTML());
  patch(main, html`<div data-part="head"></div>
    <div class="body conn">
      <div data-part="setup"></div>
      <div data-part="agents"></div>
      <div data-part="devs"></div>
      <div data-part="storage"></div>
      <div data-part="chg"></div>
      <h2 id="sec-rules">${t('conn.rules2')}</h2>
      <div data-part="rules2"></div>
      <div data-part="usage"></div>
    </div><div data-part="sheet"></div><div data-part="rm"></div><div data-part="agsheet"></div>`);
  const chg = () => part(main, 'chg', chgSectionHTML());
  // 同一步就地更新，等待计划、切权限时保留滚动位置、输入法和已展开的差异。
  let lastStep = '', opener;
  const agsheet = () => {
    const step = ui.conn.add?.step || '';
    if (step && !lastStep) opener = document.activeElement;
    const root = (step && lastStep ? mpart : part)(main, 'agsheet', addSheetHTML());
    if (step && step !== lastStep) {
      const body = $('.sheet-body', root);
      body.scrollTop = 0;
      const target = $('[data-action="ag-search"], [data-action="ag-name"]', root) || $('#access-title', root);
      target?.focus({ preventScroll: true });
    }
    if (lastStep && !step) {
      const target = opener?.isConnected && opener !== document.body ? opener : $('.access-head [data-action="ag-open"]', main);
      target?.focus({ preventScroll: true });
    }
    lastStep = step;
  };
  const sheetKeys = e => {
    if (e.isComposing) return;
    // 添加设备、移除确认：Tab 在里面转（Esc 由 main.js 一层层关）
    if (!ui.conn.add && e.key === 'Tab') {
      const box = $(`[data-part="${ui.conn.rm ? 'rm' : 'sheet'}"] .sheet`, main);
      if (box && (ui.conn.rm || ui.conn.sheet)) trapTab(e, box);
      return;
    }
    if (!ui.conn.add) return;
    const dialog = $('.access-sheet', main);
    if (!dialog) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      $('button[data-action="ag-close"]', dialog)?.click();
    } else if (e.key === 'Tab') {
      trapTab(e, dialog);
    } else if (e.key === 'Enter' && e.target.dataset.action === 'ag-search') {
      e.preventDefault();
      ($('.access-options button', dialog) || $('.access-other', dialog))?.click();
    }
  };
  document.addEventListener?.('keydown', sheetKeys, true);
  // 打开时记下焦点在哪，关了还回去
  let lastRm = ui.conn.rm || '', rmFrom = null, lastSheet = !!ui.conn.sheet, sheetFrom = null;
  const rm = ch => {
    const now = ui.conn.rm || '';
    if (now && !lastRm) rmFrom = document.activeElement;
    part(main, 'rm', rmHTML());
    if (now && store.touched(ch, 'ui.conn.rm')) focusLayer('rm');
    if (lastRm && !now && !ui.conn.sheet && !ui.conn.add) focusBack(rmFrom, $(`[data-action="rm-dev"][data-dev="${lastRm}"]`, main) || $('[data-action="adddev"]', main));
    lastRm = now;
  };
  const sheet = () => {
    const open = !!ui.conn.sheet;
    if (open && !lastSheet) sheetFrom = document.activeElement;
    part(main, 'sheet', sheetHTML());
    if (open) focusLayer('sheet');
    else if (lastSheet && !ui.conn.rm && !ui.conn.add) focusBack(sheetFrom, $('[data-action="adddev"]', main));
    lastSheet = open;
  };
  if (!st.AGS && !st.agentLoad) store.reloadAgents?.();
  autoAgyQuota(store);
  part(main, 'head', headHTML()); setup(); agents(); devs(); storage(); chg(); agsheet(); part(main, 'rules2', rules2HTML()); mpart(main, 'usage', usageHTML(st, ui)); part(main, 'sheet', sheetHTML()); part(main, 'rm', rmHTML());
  // 从别的页带着开着的浮层翻过来：焦点放进去
  if (ui.conn.rm || ui.conn.sheet) { sheetFrom = rmFrom = $('[data-action="adddev"]', main); focusLayer(ui.conn.rm ? 'rm' : 'sheet'); }
  if (st.SETUP?.capabilities?.codexHooks !== false) store.loadCodexHooks?.();
  if (ui.conn.dp) store.loadRelay();
  const offs = [
    store.on(['DEV'], () => { autoAgyQuota(store); }), // agy 在不在可能晚一步才知道
    store.on(['SUB', 'DEV'], () => part(main, 'head', headHTML())),
    // 确认框打开时把焦点放到主按钮上
    store.on(['ui.conn.rm', 'DEV', 'S', 'T', 'Q', 'lead'], rm),
    store.on(['DEV', 'paused', 'SUB', 'ui.conn.search', 'ui.conn.rmag', 'ui.conn.leadOpen', 'ui.conn.claudeLogin', 'ui.conn.scanning', 'ui.conn.plan', 'ui.conn.mp', 'ui.conn.open', 'SRV', 'HOOKS', 'RELAY', 'SETUP', 'lead', 'MCP', 'STORAGE'], agents),
    store.on(['STORAGE', 'SRV', 'ui.conn.open', 'ui.conn.movingStorage', 'ui.conn.storageDraft', 'ui.conn.storageMoveProgress', 'ui.conn.storageMoveErr', 'ui.conn.recoveringStorage', 'ui.conn.storageAbandonRes'], storage),
    store.on(['CHG', 'ui.conn.chg', 'ui.conn.open', 'DEV', 'STORAGE'], chg),
    store.on(['ui.conn.add', 'ui.conn.scanning', 'ui.conn.claudeLogin', 'DEV'], agsheet),
    store.on(['DEV', 'paused', 'ui.conn.mp', 'ui.conn.open', 'RELAY', 'SRV'], devs),
    store.on(['SETUP', 'HOOKS', 'S', 'T', 'DEV', 'lead', 'ui.conn.open', 'ui.conn.checking', 'ui.conn.checkLead', 'ui.conn.checkAgent'], setup),
    store.on(['RULES2'], () => part(main, 'rules2', rules2HTML())),
    store.on(['ui.conn.sheet', 'SUB', 'DEV', 'SRV', 'RELAY'], sheet),
    store.on(['USAGE', 'AGY_QUOTA', 'SUB', 'DEV', 'S', 'T', 'ui.conn.up', 'ui.conn.um', 'ui.conn.ut', 'SETUP', 'MPQ'], () => mpart(main, 'usage', usageHTML(st, ui))),
    // 输入框打字：只改“添加”按钮能不能点
    store.on(['sheetText'], () => { const b = $('[data-action="sheetdone"]', main); if (b && ui.conn.sheet) b.disabled = !sheetReady(ui.conn.sheet); }),
  ];
  // 远程设备的设置里有本机对话列表（中继对话的候选），对话变了要跟着换；正在下拉时不动
  if (live()) offs.push(store.on(['S'], () => { if (ui.conn.dp && !main.querySelector('.devpanel select:focus')) devs(); }));
  return () => {
    document.removeEventListener?.('keydown', sheetKeys, true);
    offs.forEach(f => f());
  };
}

export function initConn(s) {
  store = s; st = s.state; ui = st.ui;
  initAgents(s);
  const said = c => { const v = { name: AG[c.a].name, dev: shortDev(st, mpKey().d, true), model: c.model || t('conn.toast.ownModel') }; return TH[c.think] ? t('conn.toast.modelThink', { ...v, effort: TH[c.think][0] }) : t('conn.toast.model', v); };
  const say = v => after(v, msg => { if (msg) toast(msg); });
  // 连着跳：先收掉上一下的闪烁和定时器，免得旧定时器提前把新的闪烁去掉
  let flashT, flashEl;
  const flash = el => {
    if (!el) return;
    clearTimeout(flashT); flashEl?.classList.remove('fresh'); flashEl = el;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); el.classList.remove('fresh'); void el.offsetWidth; el.classList.add('fresh');
    flashT = setTimeout(() => el.classList.remove('fresh'), 900);
  };
  registerAll({
    // 已经开着就留在原来那一步，只把焦点放回去；三个浮层（添加设备、移除确认、添加 agent）同时只开一个
    adddev: () => {
      if (!ui.conn.sheet) {
        if (ui.conn.add?.saving) return;
        closeAdd(); if (ui.conn.rm) store.cancelRemove();
        store.openSheet();
        store.sheetSet({ apps: ui.conn.sheet.apps.filter(remoteAgent) });
      }
      if (ui.view !== 'conn') store.setView('conn');
      else focusLayer('sheet');
    },
    'ag-refresh': async () => {
      if (ui.conn.scanning) return;
      store.set('ui.conn.scanning', true);
      try {
        const ok = await store.reloadAgents?.();
        toast(ok !== false && st.AGS ? t('access.found', { n: st.AGS.list.filter(f => f.detected && !f.added).length }) : t('access.noCatalog'));
      } catch (e) { toast(e.message || String(e)); }
      finally { store.set('ui.conn.scanning', false); }
    },
    'refresh-local': guard(() => after(store.refreshLocal().then(async msg => { if (ui.conn.dp || ui.conn.sheet) await store.loadRelay(); return msg; }), msg => { if (msg) toast(msg); })),
    'check-lead': [({ value }) => store.set('ui.conn.checkLead', value), 'change'],
    'check-agent': [({ value }) => store.set('ui.conn.checkAgent', value), 'change'],
    'setup-toggle': () => store.toggleConnSetup(),
    'access-leads': () => store.set('ui.conn.leadOpen', !ui.conn.leadOpen),
    'access-search': [({ value }) => store.set('ui.conn.search', value), 'input'],
    'access-verify': () => {
      if (!live() && store.simulateVerification?.()) toast(verifyRow(st, setupStatus(st)).desc);
    },
    // 整体复查也重读接入清单，带回在应用外改过的 MCP 配置、握手与登录状态。
    'setup-recheck': ({ d }) => {
      if (ui.conn.checking || !store.recheckSetup) return;
      store.set('ui.conn.checking', true);
      const done = () => store.set('ui.conn.checking', false);
      const checks = [store.recheckSetup(d.id || '')];
      if (live() && !d.id) checks.push(store.reloadAgents?.());
      after(Promise.all(checks).then(() => setupStatus(st)).finally(done),
        r => toast(r?.pending ? t('conn.setup.recheckLeft', { n: r.pending }) : t('conn.setup.recheckDone')));
    },
    'storage-toggle': () => store.toggleConnStorage(),
    'chg-toggle': () => store.toggleConnChg(),
    'ag-card-toggle': ({ d }) => {
      if (ui.conn.rmag) store.set('ui.conn.rmag', '');
      store.toggleConnAg(d.a);
    },
    'dev-card-toggle': ({ d }) => { const willOpen = !ui.conn.open?.dev?.[d.dev]; store.toggleConnDev(d.dev); if (willOpen && st.DEV[d.dev]?.link === 'codex') store.loadRelay?.(); },
    'setup-cx-hooks': guard(() => after(store.setCodexHooks(true), h => toast(h.installed ? t('conn.toast.hooksOn') : t('conn.toast.hooksFail'))), 'cx-hooks'),
    'copy-cmd': ({ d }) => { navigator.clipboard?.writeText(d.v || '').then(() => toast(t('conn.toast.copied')), () => toast(t('conn.toast.copyManual'))); },
    'conn-jump': ({ d }) => {
      if (d.v === 'sec-storage') { store.toggleConnStorage(true); store.flush(); }
      if (d.v === 'sec-chg') { store.toggleConnChg(true); store.flush(); }
      const el = document.getElementById(d.v);
      if (el) el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    },
    'ag-jump': ({ d }) => { store.set('ui.conn.search', ''); store.toggleConnAg(d.a, true); store.flush(); flash(document.getElementById(`ag-${d.a}`)); },
    'use-set': ({ d }) => store.set(`ui.conn.${d.k}`, d.v),
    closesheet: () => store.closeSheet(),
    sheetnext: () => store.sheetSet({ step: 2 }),
    sheetback: () => store.sheetSet({ step: 1, err: '' }),
    sheetdone: guard(async () => {
      const sh = ui.conn.sheet;
      if (!sh || !sheetReady(sh)) return;
      if (sh.link === 'ssh') store.sheetSet({ busy: true, err: '' });
      try { const name = await store.addDevice(); if (name) toast(t('conn.toast.added', { name })); }
      // SSH 连不上的原因留在弹窗里，方便改了再试；弹窗已关就用底部提示
      catch (e) { if (sh.link === 'ssh' && ui.conn.sheet === sh) store.sheetSet({ err: e.message }); else toast(e.message); }
      finally { if (ui.conn.sheet === sh && sh.busy) store.sheetSet({ busy: false }); }
    }),
    'sheet-os': [({ value }) => store.sheetText('os', value), 'change'],
    'ssh-receive': [guard(async ({ value, el }) => {
      el.disabled = true;
      try { await store.setSSHReceive(value); }
      catch (e) { toast(e.message); el.value = srv(st, ['remote', 'accept'], 'off'); }
      finally { el.disabled = false; }
    }, 'ssh-receive'), 'change'],
    'ssh-check': guard(async ({ d, el }) => {
      el.disabled = true; el.textContent = t('conn.ssh.pending');
      try { const msg = await store.checkSSH(d.dev); if (msg) toast(msg); }
      catch (e) { toast(e.message); }
      finally { el.disabled = false; el.textContent = t('conn.ssh.check'); }
    }, ({ d }) => `ssh-check:${d.dev}`),
    // 应用模式的“添加设备”：经中继对话重新读一次远程电脑
    'sheet-refresh': guard(() => after(store.refreshRemote(), msg => { store.closeSheet(); toast(msg); })),
    'sheet-link': ({ d }) => store.sheetSet({ link: d.link, only: d.link === 'codex' }),
    'sheet-found': ({ d }) => store.sheetSet({ name: d.name }),
    'sheet-mp': ({ d }) => store.sheetSet({ mp: d.id }),
    'sheet-app': ({ d }) => store.sheetToggleApp(d.a),
    'sheet-only': () => store.sheetSet({ only: !ui.conn.sheet.only }),
    'sheet-text': [({ d, value }) => store.sheetText(d.f, value), 'input'],
    rename: ({ d, el }) => startRename(store, d.dev, el),
    'rm-dev': ({ d }) => {
      if (ui.conn.add?.saving) return;
      closeAdd(); if (ui.conn.sheet) store.closeSheet();
      store.askRemove(d.dev);
    },
    'rm-cancel': () => store.cancelRemove(),
    // 确认框已经收起（第一下生效了）就不再删一遍
    'rm-dev-ok': guard(({ d }) => {
      if (ui.conn.rm !== d.dev) return;
      const ssh = st.DEV[d.dev]?.link === 'ssh';
      return after(store.removeDevice(d.dev), name => { if (name) toast(t(ssh ? 'conn.ssh.removed' : live() ? 'conn.toast.removedLive' : 'conn.toast.removed', { name })); });
    }),
    'restore-dev': guard(({ d }) => after(store.restoreDevice(d.dev), n => toast(t('conn.toast.restored', { name: n })))),
    'pause-dev': guard(({ d }) => { const n = st.DEV[d.dev].name; return after(store.togglePauseDev(d.dev), r => toast(r.paused ? t('conn.toast.paused', { name: n }) : r.sent ? t('conn.toast.resumedSent', { name: n, n: r.sent }) : t('conn.toast.resumed', { name: n }))); }),
    plan: () => store.togglePlan(),
    // 一键接入（演示）：改完给一个“撤回”
    apply: () => { const before = store.applyPlan(); toast(t('conn.toast.applied', { n: st.PLAN.length, agents: (st.CONN[st.home] || []).length }), { label: t('conn.toast.undo'), run: () => { store.undoPlan(before); toast(t('conn.toast.undone')); } }); },
    // 多个指挥：点一下勾选或取消（支持带接入位置 place 和不在线/远程设备）；保留旧的 set-lead 兼容
    'toggle-lead': guard(({ d }) => {
      const dev = d.dev || st.home, place = d.place || '';
      if (d.a === 'claude' && place === 'cli') return;
      const baseName = st.DEV[dev] ? nameOf(st, `${d.a}@${dev}`) : `${AG[d.a]?.name || d.a}（${shortDev(st, dev)}）`;
      const disp = place ? `${baseName} (${place})` : baseName;
      return after(store.toggleLead(d.a, dev, place), r => {
        if (!r?.ok) return;
        if (r.on && dev === st.home) store.set('ui.conn.checkLead', d.a === 'claude' && place === 'desktop' ? 'claude:desktop' : d.a);
        toast(t(r.on ? 'conn.toast.leadOn' : 'conn.toast.leadOff', { name: disp }));
      });
    }, ({ d }) => `toggle-lead:${d.a}@${d.dev || ''}:${d.place || ''}`),
    'set-lead': [({ value }) => after(store.setLead(value === 'you' ? { kind: 'you' } : { kind: 'agent', agent: agOf(value), dev: dvOf(value) }), ok => { if (ok) toast(value === 'you' ? t('conn.toast.leadYou') : t('conn.toast.lead', { name: nameOf(st, value) })); }), 'change'],
    'model-panel': ({ d }) => store.toggleModelPanel(`${d.dev}:${d.a}`),
    'conn-model': guard(({ d }) => { const { d: dv, a } = mpKey(); return after(store.setConnModel(dv, a, d.m), c => { if (c) toast(said(c)); }); }, ({ d }) => `conn-model:${ui.conn.mp}:${d.m}`),
    'conn-think': ({ d }) => { const { d: dv, a } = mpKey(); after(store.setConnThink(dv, a, d.t), c => { if (c) toast(said(c)); }); },
    'conn-on': guard(({ d }) => after(store.toggleConn(d.dev, d.a)), ({ d }) => `conn-on:${d.a}@${d.dev}`),
    'ag-panel': ({ d }) => store.toggleAgentPanel(d.a),
    'dev-panel': ({ d }) => { store.toggleDevPanel(d.dev); if (ui.conn.dp) store.loadRelay(); },
    'relay-pick': [({ d, value }) => say(store.relayDo('use', value, d.host)), 'change'],
    // 中继对话的几样写操作共用一把锁：一次只改一处
    'relay-use': guard(({ d }) => say(store.relayDo('use', d.id, d.host)), 'relay'),
    'relay-arch': guard(({ d }) => say(store.relayDo(d.v, d.id)), 'relay'),
    'relay-del': ({ d }) => store.askRelayDelete(d.id),
    'relay-del-ok': guard(({ d }) => { if (ui.conn.rdel !== d.id) return; store.askRelayDelete(''); return say(store.relayDo('delete', d.id)); }, 'relay'),
    'relay-open': ({ d }) => say(store.openRelay(d.id)),
    'conn-model-add': [({ el }) => { const v = el.value.trim(); if (!v) return; const { d: dv, a } = mpKey(); el.value = ''; say(store.addCustomModel(dv, a, v)); }, 'change'],
    'conn-model-rm': ({ d }) => { const { d: dv, a } = mpKey(); say(store.removeCustomModel(dv, a, d.m)); },
    'cx-hooks': guard(({ el }) => after(store.setCodexHooks(el.getAttribute('aria-checked') !== 'true'), h => toast(h.installed ? t('conn.toast.hooksOn') : t('conn.toast.hooksOff'))), 'cx-hooks'),
    'srv-set': ({ d }) => after(store.setServer(d.path.split('.'), d.num ? Number(d.v) : d.v)),
    'storage-datadir-input': [({ el }) => {
      ui.conn.storageDraft = el.value;
      const btn = el.closest('.stmove')?.querySelector('[data-action="storage-move"]');
      const S = st.STORAGE || fallbackStorage();
      const cfg = srv(st, ['storage'], {}) || {};
      const cfgDataDir = typeof cfg.dataDir === 'string' ? cfg.dataDir.trim() : (S.configuredDataDir || '');
      if (btn) {
        const draft = el.value.trim();
        btn.disabled = !!ui.conn.movingStorage || !!S.moving || !!S.interruptedMove || !!S.envOverride || !!S.volumeUnmounted || draft === cfgDataDir;
        btn.textContent = !draft && cfgDataDir ? t('conn.storage.moveDefault') : t('conn.storage.moveHere');
      }
    }, 'input'],
    'storage-err-close': () => { store.set('ui.conn.storageMoveErr', null); },
    'storage-abandon-close': () => { store.set('ui.conn.storageAbandonRes', null); },
    'storage-recover': () => {
      if (!store.recoverStorageMove || ui.conn.recoveringStorage || ui.conn.movingStorage) return;
      store.set('ui.conn.recoveringStorage', true);
      after(Promise.resolve(store.recoverStorageMove()).then(r => {
        store.set('ui.conn.recoveringStorage', false);
        if (r && r.recovered) {
          store.set('ui.conn.storageMoveErr', null);
          return t('conn.storage.recoverSuccess');
        }
        return t('conn.storage.recoverFailed', { reason: r?.error || '' });
      }, e => {
        store.set('ui.conn.recoveringStorage', false);
        throw e;
      }), msg => { if (msg) toast(msg); });
    },
    'storage-abandon': () => {
      if (!store.abandonStorageMove || ui.conn.recoveringStorage || ui.conn.movingStorage) return;
      store.set('ui.conn.recoveringStorage', true);
      after(Promise.resolve(store.abandonStorageMove()).then(r => {
        store.set('ui.conn.recoveringStorage', false);
        if (r && r.ok) {
          store.set('ui.conn.storageAbandonRes', r);
          store.set('ui.conn.storageMoveErr', null);
          return t('conn.storage.abandonDone');
        }
        throw new Error(r?.error || t('conn.storage.moveFailed'));
      }, e => {
        store.set('ui.conn.recoveringStorage', false);
        throw e;
      }), msg => { if (msg) toast(msg); });
    },
    'storage-reset-default': () => {
      if (!store.resetStorageDir || ui.conn.movingStorage) return;
      const vol = st.STORAGE?.volume || '';
      after(Promise.resolve(store.resetStorageDir()).then(r => {
        if (r && r.ok) {
          store.set('ui.conn.storageDraft', null);
          store.set('ui.conn.storageMoveErr', null);
          return (r.volume || vol)
            ? t('conn.storage.resetDefaultDone', { volume: r.volume || vol })
            : t('conn.storage.resetDefaultDonePlain');
        }
        throw new Error(r?.error || t('conn.storage.moveFailed'));
      }), msg => { if (msg) toast(msg); });
    },
    'storage-move': () => {
      if (!store.moveStorage || ui.conn.movingStorage) return;
      const S = st.STORAGE || fallbackStorage();
      const cfg = srv(st, ['storage'], {}) || {};
      const cfgDataDir = typeof cfg.dataDir === 'string' ? cfg.dataDir.trim() : (S.configuredDataDir || '');
      const target = (ui.conn.storageDraft != null ? ui.conn.storageDraft : cfgDataDir).trim();
      store.set('ui.conn.storageMoveErr', null);
      store.set('ui.conn.storageMoveProgress', { phase: 'preparing', done: 0, total: 0 });
      store.set('ui.conn.movingStorage', true);
      after(Promise.resolve(store.moveStorage(target, {
        onProgress: p => store.set('ui.conn.storageMoveProgress', p),
      })).then(r => {
        store.set('ui.conn.movingStorage', false);
        store.set('ui.conn.storageMoveProgress', null);
        if (r && r.ok) {
          store.set('ui.conn.storageDraft', null);
          store.set('ui.conn.storageMoveErr', null);
          const dir = r.toDisplay || target || '~/.config/pigeon';
          if (r.recoveredAfterRestart) return t('conn.storage.movedAfterRestart', { dir });
          return r.moved ? t('conn.storage.moved', { moved: r.moved, dir }) : t('conn.storage.movedNone', { dir });
        }
        store.set('ui.conn.storageMoveErr', r || { error: t('conn.storage.moveFailed') });
        throw new Error(r?.error || t('conn.storage.moveFailed'));
      }, e => {
        store.set('ui.conn.movingStorage', false);
        store.set('ui.conn.storageMoveProgress', null);
        store.set('ui.conn.storageMoveErr', e?.body || { error: e?.message || t('conn.storage.moveFailed') });
        throw e;
      }), msg => { if (msg) toast(msg); });
    },
    reconnect: guard(({ d }) => say(store.reconnect(d.dev))),
    rule2: ({ d }) => store.toggleRule2(d.id),
    'rule2-pick': [({ d, value }) => store.setRule2(d.id, +value), 'change'],
  });
}
