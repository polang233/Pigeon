// 接入页里“添加 agent”这一套：添加的面板、每家卡片上的接法和更多设置、“Pigeon 改过的文件”。
// 数据：state.AGS（GET /api/agents，插件的 pigeon agents list 换成界面的样子，见 backend/adapt.js 的 agentsFromWire），
//       state.CHG（GET /api/changes，改过的文件）。演示模式由 backend/demo.js 在内存里模拟。
// 界面状态：ui.conn.add 添加面板（pick 挑选 / confirm 预览并授权 / done 后续操作）、ui.conn.rmag 等确认移除的那家、
//          ui.conn.test 每家“试一下”的结果、ui.conn.chg 改过的文件（open 展开对比的那笔、cmp 跟改完比还是跟现在比、ask 等确认还原的那笔、ag 只看哪家）。
import { html, raw, bool, fill } from '../html.js';
import { reduce } from '../dom.js';
import { icon, brand } from '../icons.js';
import { SHORT, catText } from '../core/labels.js';
import { isLead, leadsOf, canLead, canTake, acpEnabled, claudeEnabled, canReceiveAgent,
  GROK_ACP_PLACE, acpSetupPlace, isAcpPlace, legacyAcpAvailable } from '../core/names.js';
import { lineDiff, hunks, diffCount } from '../core/diff.js';
import { whenZh } from '../core/time.js';
import { registerAll, guard } from '../actions.js';
import { toast, after } from './toast.js';
import { toWire, fromWire, mcpPresent } from '../backend/adapt.js';
import { t, tk, lazy } from '../i18n.js';
import { installOf } from '../core/setup.js';

let store, st, ui;
const live = () => st.mode === 'live';
const A = () => st.AGS || { list: [], custom: [], other: {}, wrapper: '' };
export const famOf = a => [...A().list, ...A().custom].find(f => f.a === a) || null;
const filePlaces = f => f.places.filter(p => p.kind !== 'manual');
const hasFilePlace = f => filePlaces(f).some(p => f.added?.places?.includes(p.id));
export const hasPrefs = f => !!f && f.receive !== 'text'
  && (!f.claudeCode || mcpPresent(f) || (Array.isArray(f.added?.places) && f.added.places.some(p => p === 'plugin' || p === 'desktop')))
  && (!f.acp || mcpPresent(f) || hasFilePlace(f));
const cliOnly = ad => ad.agent === 'claude' && ad.places?.length === 1 && ad.places[0] === 'cli';
const acpOnly = ad => ad.places?.length === 1 && isAcpPlace(ad.places[0]);
const grokOnly = ad => ad.places?.length === 1 && ad.places[0] === GROK_ACP_PLACE;
// 空选会让后端改用默认位置。只允许本来就不写客户端配置的接法留空。
const validPlaces = (ad, f) => {
  if (ad.agent === 'other') return !!ad.name?.trim();
  if (!f) return false;
  if (!ad.places?.length) return f.receive === 'text' || f.id === 'deepseek';
  if (ad.places.includes(GROK_ACP_PLACE)) return grokOnly(ad) && f.grokAcp?.setupSupported && f.grokAcp.available === true;
  return ad.places.every(id => f.places.some(p => p.id === id) && (id !== 'acp' || legacyAcpAvailable(f))
    && (id !== 'cli' || f.claudeCode?.available));
};
const withPrefs = ad => ad.agent !== 'minimax' && !acpOnly(ad) && (ad.agent !== 'claude' || ad.places?.includes('desktop'));
const duplicate = ad => ad.agent === 'other' && A().custom.some(f => f.id === ad.plan?.agent);
function matchesCopilotPlan(ad) {
  const files = ad.plan.files.map(fp => fp.place);
  const manual = (ad.plan.manual || []).map(p => p.id);
  return files.length + manual.length === ad.places.length &&
    ad.places.every(id => (id === 'acp' ? manual : files).includes(id));
}
const absent = ad => { const f = famOf(fromWire(ad.agent)); return !!f && !f.detected && !f.added; };
const ready = ad => ad.step === 'confirm' && !absent(ad) && !ad.busy && !ad.saving && ad.plan?.ok &&
  validPlaces(ad, famOf(fromWire(ad.agent))) && !duplicate(ad) && !ad.plan.files.some(x => x.error)
  && (ad.agent !== 'copilot' || matchesCopilotPlan(ad))
  && (!(cliOnly(ad) || grokOnly(ad)) || (!ad.plan.files.length && ad.plan.manual?.length === 1 && ad.plan.manual[0].id === ad.places[0]));
const SURF = lazy({ cli: tk('agents.surface.cli'), desktop: tk('agents.surface.desktop'), both: tk('agents.surface.both') });
const SEND = lazy([['ask', tk('agents.send.ask')], ['yes', tk('agents.send.yes')], ['no', tk('agents.send.no')]]);
const READ = lazy([['off', tk('agents.read.off')], ['masked', tk('agents.read.masked')]]);
const ago = at => { const s = Math.max(0, (Date.now() - at) / 1000); return s < 90 ? t('time.justNow') : s < 3600 ? t('time.minAgo', { n: Math.round(s / 60) }) : s < 86400 ? t('time.hourAgo', { n: Math.round(s / 3600) }) : whenZh(at); };
// agent 描述里的字（插件 catalog.mjs 的原文）：按统一的键取词，取不到用原文
const blurbOf = f => catText(`agents.${f.id}.blurb`, f.blurb);
const placeText = (fid, pid, k, text) => catText(`agents.${fid}.place.${pid}${k ? '.' + k : ''}`, text);
// 手动接法里的命令：只有还带着中文占位（catalog 的原样）的才取词，换成真路径的照原样
const cmdText = (fid, pid, i, c) => (/[\u4e00-\u9fff]/.test(c) ? placeText(fid, pid, `cmd${i}`, c) : c);
const copyBox = (text, label = t('common.copy')) => html`<span class="cmdbox"><code>${text}</code><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${text}">${icon('copy')}${label}</button></span>`;

/* ---------- 对比 ---------- */
export function diffHTML(before, after, { ctx = 3, title = '' } = {}) {
  const d = lineDiff(before, after), n = diffCount(d), h = hunks(d, ctx);
  if (!n.add && !n.del) return html`<p class="mut dfnone">${title ? t('changes.diff.sameTitled', { title }) : t('changes.diff.same')}</p>`;
  return html`<div class="dfwrap">${title ? html`<div class="dfhead"><span>${title}</span><span class="sp"></span><span class="dfn"><b class="add">+${n.add}</b> <b class="del">−${n.del}</b></span></div>` : ''}
    <pre class="diff" role="region" aria-label="${t('changes.diff.aria')}">${h.map(x => (x.t === '…' ? html`<span class="dl skip">${t('changes.diff.skip', { n: x.n })}</span>`
      : html`<span class="dl ${x.t === '+' ? 'add' : x.t === '-' ? 'del' : ''}"><i aria-hidden="true">${x.t === ' ' ? '' : x.t}</i>${x.s || ' '}</span>`))}</pre></div>`;
}

/* ---------- 添加的面板 ---------- */
// 一次只建议一个入口。有可用命令时优先本机接活，单独申请指挥时优先 MCP。
export function defaultPlaces(f, setup = '') {
  if (!f || !f.places.length || f.id === 'deepseek') return [];
  const acp = acpSetupPlace(f);
  if (setup !== 'lead' && acp && (f.id !== 'copilot' || setup === 'receiver')) return [acp];
  if (setup === 'receiver' && f.acp) return [];
  if (f.id === 'claude') {
    if (setup === 'receiver') return f.claudeCode?.available ? ['cli'] : [];
    const s = f.places.find(p => p.id === 'desktop')?.st;
    return [s && (s.configured || f.detectedBy?.includes('Claude.app') && !s.error && !s.present) ? 'desktop' : 'plugin'];
  }
  const places = filePlaces(f);
  if (f.id === 'cline' && f.acp?.available) places.sort((a, b) => Number(b.id === 'cli-config') - Number(a.id === 'cli-config'));
  const p = places.find(p => (f.id === 'copilot' ? p.st?.detected : !p.optional || p.st?.detected)
    && !p.st?.error && !p.st?.disabled &&
    (!p.st?.present || p.st.configured || (p.st.ours && p.st.identity && p.st.old)));
  return p ? [p.id] : [];
}
const normalize = s => String(s).toLowerCase().replace(/[\s_-]+/g, '');
export const matchesAgent = (f, query) => !query || [f.name, f.a, f.id, SHORT[f.a], f.claudeCode && 'CLI', f.acp?.command, f.acp && 'ACP',
  (f.custom || filePlaces(f).length || f.id === 'deepseek') && 'MCP', f.receive === 'text' && 'mmx',
  ...f.places.map(p => placeText(f.id, p.id, '', p.label)), ...(f.detectedBy || [])]
  .some(s => s && normalize(s).includes(normalize(query)));

export const recommended = (f, setup = '') => {
  if (!f.detected || f.added || !validPlaces({ places: defaultPlaces(f, setup) }, f)) return false;
  if (setup === 'receiver') return f.receive !== 'none' && (!f.acp || !!acpSetupPlace(f));
  return setup !== 'lead' || !['minimax', 'opencode', 'deepseek'].includes(f.id);
};
const roleText = f => {
  if (f.receive === 'text') return t('access.text');
  if (f.claudeCode) return t('agents.claude.role');
  if (f.id === 'opencode') return t('agents.acp.only');
  if (acpSetupPlace(f)) return t('access.both');
  if (f.id === 'deepseek') return t('access.cli');
  if (f.receive === 'none' || f.acp) return t(f.id === 'claude' ? 'access.plugin' : 'access.mcp');
  return t('access.inOut');
};
function pickHTML(ad) {
  const match = f => matchesAgent(f, ad.query);
  const available = A().list.filter(f => !f.added && match(f));
  const detected = available.filter(f => recommended(f, ad.setup));
  const others = available.filter(f => !detected.includes(f));
  const added = [...A().list, ...A().custom].filter(f => f.added && match(f));
  const group = (key, list) => !list.length ? '' : html`<section id="access-${key}">
    <h3>${t(key)} <span class="num">${list.length}</span></h3>
    <div class="access-options">${list.map(f => html`<button id="pick-${f.id}" type="button" class="access-option"
      data-action="${f.added ? 'ag-manage' : 'ag-pick'}" data-id="${f.id}" data-tip="${blurbOf(f)}">
      <span class="g lg">${brand(f.a)}</span><span><b>${f.name}</b><small class="mut">${f.added ? t('access.manage') : roleText(f)}</small></span>
      ${icon(f.added ? 'gear' : 'plus')}</button>`)}</div></section>`;
  return html`<div class="access-find"><input type="search" class="field2" data-action="ag-search" aria-label="${t('access.search')}" placeholder="${t('access.search')}" value="${ad.query || ''}" autocomplete="off" spellcheck="false">
    ${live() ? scanHTML() : ''}</div>
    <p class="agp-lead mut">${t(ad.setup === 'receiver' ? 'access.pickReceive' : ad.setup === 'lead' ? 'access.pickLead' : 'agents.pick.lead')}</p>
    ${!st.AGS ? html`<p role="status">${t('access.noCatalog')}</p>` : !available.length && !added.length ? html`<p role="status">${t('access.empty')}</p>` : ''}
    ${group('access.detected', detected)}${group('access.others', others)}
    <button type="button" class="access-option access-other" data-action="ag-pick" data-id="other">
      <span class="g lg">${icon('plug')}</span><span><b>${catText('agents.other.name', A().other.name)}</b><small class="mut">${t('agents.pick.otherBlurb')}</small></span>${icon('plus')}</button>
    ${group('access.connected', added)}`;
}
export const scanHTML = () => html`<button type="button" class="ghost sm access-scan" data-action="ag-refresh" ${ui.conn.scanning || st.agentLoad === 'loading' ? raw('disabled') : ''}>
  ${icon('undo')}${t(ui.conn.scanning || st.agentLoad === 'loading' ? 'conn.setup.checking' : 'access.scan')}</button>`;

function fileHTML(fp, fid) {
  if (fp.error) return html`<div class="agfile bad"><b class="mono">${fp.file}</b><p class="bad">${fp.error}</p></div>`;
  return html`<div class="agfile"><div class="agf-head"><b class="mono">${fp.file}</b>${fp.exists ? '' : html`<span class="chip2">${t('agents.file.new')}</span>`}${fp.already ? html`<span class="chip2" data-tip="${t('agents.file.alreadyTip')}">${t('agents.file.already')}</span>` : ''}<span class="sp"></span><small class="mut">${placeText(fid, fp.place, '', fp.label)}</small></div>
    ${fp.same ? html`<p class="mut">${t('agents.file.same')}</p>` : diffHTML(fp.before, fp.after, { ctx: 2 })}
    ${fp.restart ? html`<small class="mut">${t('agents.file.restart', { how: placeText(fid, fp.place, 'restart', fp.restart) })}</small>` : ''}</div>`;
}
// fid 是哪一家（接口里的 id）；自己接的客户端（别的支持 MCP 的）没有
function manualHTML(m, fid) {
  const cmds = m.commands || [];
  const label = fid ? placeText(fid, m.id, '', m.label) : m.id === 'manual' ? t('agents.custom.manualLabel') : m.label;
  return html`<div class="agfile manual"><div class="agf-head"><b>${label}</b><span class="chip2">${t('agents.manual.chip')}</span></div>
    ${m.how ? html`<p class="mut">${fid ? placeText(fid, m.id, 'how', m.how) : m.how}</p>` : ''}
    ${cmds.map((c, i) => copyBox(fid ? cmdText(fid, m.id, i, c) : c))}
    ${m.json ? html`<p class="mut">${t('agents.manual.json')}</p><div class="snip"><pre class="mono">${m.json}</pre><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${m.json}">${icon('copy')}${t('common.copy')}</button></div>
      <p class="mut">${t('agents.manual.toml')}</p><div class="snip"><pre class="mono">${m.toml}</pre><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${m.toml}">${icon('copy')}${t('common.copy')}</button></div>
      <p class="mut">${t('agents.manual.command')}</p>${copyBox(m.command)}` : ''}</div>`;
}

function placeOptions(f, ad) {
  if (!f.places.length || f.id === 'deepseek') return '';
  const chosen = ad.places || [];
  // 只有一种接法就不用选
  const only = f.places.length === 1 && filePlaces(f)[0];
  if (only && chosen.includes(only.id) && !only.st?.error && !only.st?.disabled)
    return html`<p class="mut">${t('agents.confirm.places')} · ${placeText(f.id, only.id, '', only.label)}</p>`;
  const suggested = defaultPlaces(f, ad.setup);
  return html`<h3>${t('agents.confirm.places')}</h3>
    <div class="agplaces">${f.places.map(p => {
      const receive = isAcpPlace(p.id), grok = p.id === GROK_ACP_PLACE, checked = chosen.includes(p.id);
      const cli = f.id === 'claude' && p.id === 'cli';
      const missing = cli ? !f.claudeCode?.available : grok ? !f.grokAcp?.setupSupported || f.grokAcp.available !== true : receive && !legacyAcpAvailable(f);
      const label = f.acp && !receive && f.id !== 'copilot' ? t('agents.acp.send') : placeText(f.id, p.id, '', p.label);
      const hint = cli ? missing ? t('agents.claude.install') : placeText(f.id, p.id, 'how', p.how)
        : grok ? missing ? grokStatus(f) : placeText(f.id, p.id, 'how', p.how)
        : receive ? missing ? t('agents.acp.missing', { command: f.acp.command }) : f.acp.command
        : p.st?.error || (p.st?.disabled ? t('agents.place.disabled', { file: p.file })
          : p.file || t('agents.manual.chip'));
      return html`<label class="agplace"><input type="checkbox" data-action="ag-place" data-id="${p.id}" ${checked ? raw('checked') : ''} ${(missing && !checked) || ad.saving ? raw('disabled') : ''}>
        <span><b>${label}${suggested.includes(p.id) && f.detected && !f.added ? html`<small class="access-rec">${t('access.recommend')}</small>` : ''}</b>
          <small class="${missing || p.st?.error || p.st?.disabled ? 'bad' : 'mut'}">${hint}</small></span></label>`;
    })}</div>
    ${!validPlaces(ad, f) ? html`<p class="bad">${t('agents.acp.choose')}</p>` : ''}
    ${live() && ((f.acp && !f.acp.available) || (f.claudeCode && !f.claudeCode.available)) ? scanHTML() : ''}
    ${chosen.includes('cli') ? html`<p class="mut">${t('agents.claude.consent')}</p>` : ''}
    ${chosen.some(isAcpPlace) ? html`<p class="mut">${acpScope(f)} ${t('agents.acp.permissions')}</p>${grokOnly(ad) ? '' : loginHTML(f.login)}` : ''}`;
}

// 能不能派活、能不能读别家对话先用稳妥的默认值，添加后在卡片里改。这里只说一句现在是什么样
function defaultsHTML(ad, f) {
  if (!withPrefs(ad) || f?.added) return '';
  const lead = (st.ALL_LEADS || leadsOf(st)).some(l => l.dev === st.home && l.agent === (f?.a || ad.plan?.agent));
  return html`<p class="mut">${t(lead ? 'access.existingLead' : 'access.defaults')}</p>`;
}
// 本机没有它：说清缺什么、怎么装。这时不给别的选项，也不能添加，免得写了配置却用不了
function missingHTML(f) {
  const cli = installOf(st, f.a);
  return html`<p class="warn">${cli ? t('check.noCli', { bin: cli.bin }) : t('access.notDetected')}</p>
    ${cli ? copyBox(cli.cmd) : ''}<p class="mut">${t('access.installThen')}</p>`;
}
function previewHTML(ad, f) {
  const p = ad.plan;
  if (ad.busy) return html`<p class="mut" role="status">${t('agents.confirm.planning')}</p>`;
  if (duplicate(ad)) return html`<p class="bad" role="alert">${t('access.duplicate')}</p>`;
  if (!p?.ok) return p?.error ? html`<p class="bad" role="alert">${p.error}</p>` : '';
  // 要用户自己敲的命令放在添加后的那一页，这里只预告一句
  const manual = (p.manual || []).some(m => !isAcpPlace(m.id) && m.id !== 'cli' && (!f || ad.places.includes(m.id)));
  return html`${p.files.map(fp => fp.error || fp.same ? fileHTML(fp, f.id) : html`<details class="access-diff" id="preview-${fp.place}">
      <summary>${t('access.preview')} <span class="mono">${fp.file}</span></summary>${fileHTML(fp, f.id)}</details>`)}
    ${p.files.some(fp => !fp.error && !fp.same) ? html`<small class="mut">${t('agents.confirm.filesNote')}</small>` : ''}
    ${acpOnly(ad) ? html`<p class="mut">${t('agents.acp.noConfig')}</p>` : ''}
    ${manual ? html`<p class="mut">${t('access.manualNext')}</p>` : ''}`;
}
function confirmHTML(ad) {
  const f = famOf(fromWire(ad.agent));
  if (ad.agent === 'other') return html`<h3>${t('agents.custom.nameTitle')}</h3>
    <input class="field2" data-action="ag-name" data-focus="ag-name" maxlength="24" value="${ad.name || ''}" placeholder="${t('agents.custom.namePlaceholder')}" autocomplete="off" aria-label="${t('agents.custom.nameAria')}" ${ad.saving ? raw('disabled') : ''}>
    <small class="mut">${t('agents.custom.nameNote')}</small>
    ${previewHTML(ad)}${defaultsHTML(ad)}`;
  if (!f) return html`<p class="bad">${t('access.noCatalog')}</p>`;
  return html`<div class="agsum"><span class="g">${brand(f.a)}</span><div><b>${f.name}</b><small class="mut">${blurbOf(f)}</small></div></div>
    ${absent(ad) ? missingHTML(f) : html`${f.detected ? html`<p class="mut access-source">${icon('check')}${t('agents.pick.detected')} ${f.detectedBy.join(t('common.listSep'))}</p>`
      : html`<p class="warn">${t(f.receive === 'text' ? 'agents.minimax.missing' : 'access.notDetected')}</p>`}
    ${f.receiverError ? html`<p class="warn">${f.receiverError}</p>` : ''}
    ${f.receive === 'text' ? html`<p class="mut">${t('conn.how.minimax.out')}</p>${loginHTML(f.login)}` : placeOptions(f, ad)}
    ${previewHTML(ad, f)}${defaultsHTML(ad, f)}`}`;
}
function simulateHTML(f) {
  return !live() && f && (f.custom || mcpPresent(f)) && !f.seen
    ? html`<button type="button" class="ghost sm" data-action="ag-simulate" data-id="${f.id}">${t('access.handshake')}</button>` : '';
}
function doneHTML(ad) {
  const f = famOf(fromWire(ad.result.agent));
  const name = f?.name || ad.plan.name;
  const failures = (ad.result.results || []).filter(x => !x.ok);
  const restart = ad.plan.files.filter(fp => fp.restart && !failures.some(x => x.place === fp.place));
  const manual = ad.plan.manual?.filter(m => !isAcpPlace(m.id) && m.id !== 'cli' && (!f || f.custom || ad.places.includes(m.id)));
  const cli = ad.agent === 'claude' && ad.places.includes('cli');
  const receiver = cli || ad.places.some(isAcpPlace) || f?.receive === 'text' || f?.id === 'deepseek';
  const next = f?.receive === 'text' && !f.detected ? 'agents.minimax.missing' : receiver ? 'access.nextReceive' : 'access.nextLead';
  return html`<div role="status" class="access-result">
    ${failures.length ? html`<p class="bad">${t('agents.add.partial', { name, n: failures.length, error: failures[0].error })}</p>`
      : html`<b>${icon('check')}${t(live() ? 'agents.add.done' : 'agents.add.doneDemo', { name })}</b>`}
    ${restart.map(fp => html`<p>${placeText(ad.agent, fp.place, 'restart', fp.restart)}</p>`)}
    ${manual?.map(m => manualHTML(m, f?.custom ? undefined : f?.id))}
    ${cli && !claudeReady(f) ? html`<p class="warn">${claudeStatus(f)} ${live() ? scanHTML() : ''}</p>`
      : html`<p class="mut">${t(next)}</p>`}
    ${cliOnly(ad) || grokOnly(ad) ? '' : simulateHTML(f)}
    ${!cliOnly(ad) && !grokOnly(ad) && f?.seen && (f.custom || mcpPresent(f))
      && (f.id !== 'copilot' || ad.places.includes(f.seen.place)) ? html`<small>${t('agents.seen.label')} · ${ago(f.seen.at)}</small>` : ''}
    </div>`;
}
export function addSheetHTML() {
  const ad = ui.conn.add;
  if (!ad) return html`<div data-part="agsheet"></div>`;
  const pick = ad.step === 'pick', done = ad.step === 'done';
  const n = ad.plan?.files?.filter(x => !x.error && !x.same).length || 0;
  const label = ad.agent === 'other' ? t('agents.add.save')
    : cliOnly(ad) ? t('agents.claude.enable')
    : ad.places?.some(isAcpPlace) ? n ? t('agents.acp.confirmFiles', { n }) : t('agents.acp.enable')
    : n ? t('agents.add.confirmFiles', { n }) : t('agents.add.confirm');
  const lock = ad.saving ? raw('disabled') : '';
  return html`<div data-part="agsheet"><div class="scrim" data-action="ag-close"></div>
    <div class="sheet agsheet access-sheet" role="dialog" aria-modal="true" aria-labelledby="access-title">
      <div class="sheet-head"><h2 id="access-title" tabindex="-1">${t(done ? 'access.next' : 'agents.add.title')}</h2>
        ${!live() ? html`<small class="mut">${t('access.demo')}</small>` : ''}<span class="sp"></span>
        <button class="x" type="button" data-action="ag-close" aria-label="${t('agents.add.close')}" ${lock}>${icon('x')}</button></div>
      <div class="sheet-body" id="access-${ad.step}">${pick ? pickHTML(ad) : done ? doneHTML(ad) : confirmHTML(ad)}
        ${ad.err ? html`<p class="bad" role="alert">${ad.err} <button class="ghost sm" type="button" data-action="ag-retry">${t('changes.retry')}</button></p>` : ''}</div>
      ${pick ? '' : html`<div class="sheet-foot">${done ? html`<button class="ghost" type="button" data-action="ag-manage" data-id="${ad.result.agent}">${t('access.manage')}</button>
          <span class="sp"></span>${st.SETUP ? html`<button class="btn" type="button" data-action="ag-next">${t('conn.setup.title')}${icon('jump')}</button>` : ''}` :
        html`<button class="ghost" type="button" data-action="ag-back" ${lock}>${t('agents.add.back')}</button><span class="sp"></span>
        ${absent(ad) ? html`<button class="btn" type="button" data-action="ag-refresh" ${ui.conn.scanning ? raw('disabled') : ''}>${icon('undo')}${t(ui.conn.scanning ? 'conn.setup.checking' : 'access.scan')}</button>` : html`<button class="btn" type="button" data-action="ag-go" ${ready(ad) ? '' : raw('disabled')}>${ad.saving ? t('agents.add.busy') : label}</button>`}`}</div>`}
    </div></div>`;
}

/* ---------- 卡片上：接在哪儿、最近一次连上来、试一下 ---------- */
export function loginHTML(login) {
  const state = ['ok', 'expired', 'loggedOut'].includes(login) ? login : 'unknown';
  return html`<span class="lb">${t('agents.login.label')}</span> <span class="${state === 'ok' ? 'ok' : 'warn'}">${t(`agents.login.${state}`)}</span>`;
}

// 命令来源和登录只看 Claude Code 自己的状态，桌面聊天的 MCP 握手不参与。
const claudeLocal = () => st.CONN[st.home]?.find(c => c.a === 'claude');
const claudeReady = f => canReceiveAgent('claude', [], f) && claudeLocal()?.on;
// 登录只能由主窗口发起。网页和演示没有原生入口，始终不尝试打开客户端。
const loginBridge = () => live() && globalThis.window?.webkit?.messageHandlers?.pigeonClaudeLogin;
async function loginClaude() {
  const f = famOf('claude'), bridge = loginBridge();
  if (!bridge?.postMessage || ui.conn.claudeLogin || !claudeEnabled(f) ||
      f.claudeCode?.login !== 'loggedOut' || !f.claudeCode.available) return;
  store.set('ui.conn.claudeLogin', true);
  try {
    const result = await bridge.postMessage('login');
    if (result?.code === 'cancelled') return;
    await store.reloadAgents();
    if (result?.ok && famOf('claude')?.claudeCode?.login === 'ok') toast(t('agents.claude.signedIn'));
    else toast(t(result?.code === 'timeout' ? 'agents.claude.timedOut' : 'agents.claude.loginFailed'));
  } catch {
    toast(t('agents.claude.loginFailed'));
  } finally { store.set('ui.conn.claudeLogin', false); }
}
function claudeStatus(f) {
  const cli = f?.claudeCode;
  if (!cli?.available) return t('agents.claude.install');
  if (!claudeEnabled(f)) return t('agents.claude.disabled');
  if (cli.login === 'ok') {
    if (!claudeLocal()?.on) return t('conn.card.allOff');
    return t(live() ? 'agents.claude.ready' : 'agents.claude.demo');
  }
  if (cli.login === 'unknown') return t('agents.claude.recheck');
  if (cli.login === 'loggedOut' && loginBridge()?.postMessage) {
    const waiting = ui.conn.claudeLogin;
    return html`${t('agents.claude.separate')}
      <button class="btn sm" type="button" data-action="ag-claude-login" ${waiting ? raw('disabled aria-busy="true"') : ''}>
        ${t(waiting ? 'agents.claude.signingIn' : 'agents.claude.signIn')}
      </button>`;
  }
  if (cli.source === 'desktop') return html`${t('agents.claude.separate')} ${t('agents.claude.useApp')}`;
  return html`${t(`agents.login.${cli.login}`)} · ${t('agents.claude.login')} ${copyBox('claude auth login')}`;
}
function claudeRows(f) {
  const { available, source } = f.claudeCode, enabled = claudeEnabled(f);
  const ready = claudeReady(f);
  return html`<span class="lb">Claude Code CLI</span><span class="cmdcol">
    ${available && source ? html`<small class="mut">${t(source === 'desktop' ? 'agents.claude.bundled' : 'agents.claude.terminal')}</small>` : ''}
    <span role="status" class="${ready ? 'ok' : enabled || !available ? 'warn' : 'mut'}">${claudeStatus(f)}</span>
    <span>${enabled ? html`<button class="ghost sm" type="button" data-action="ag-claude-off">${t('agents.claude.disable')}</button>`
      : available ? html`<button class="ghost sm" type="button" data-action="ag-readd" data-id="claude" data-place="cli">${t('agents.claude.enable')}</button>` : ''}
      ${live() ? scanHTML() : ''}</span>
    </span>
    <span class="lb">${t('conn.ways.receive')}</span><span class="mut">${t('agents.claude.scope')}</span>`;
}

export const grokStatus = f => f.grokAcp?.error || (f.grokAcp?.available === true
  ? t(f.grokAcp?.enabled ? 'agents.acp.enabled' : 'agents.acp.disabled')
  : f.grokAcp?.available === null
    ? catText('agents.grokAcp.unknown', '当前接入接口尚未报告新版 Grok Build 的可用性。')
    : catText('agents.grokAcp.unavailable', 'Grok Build 本机接活当前不可用。'));

export const acpScope = f => f?.acp?.analysisMode ? t('agents.acp.analysisScope', { mode: f.acp.analysisMode }) : live() && f?.id === 'opencode'
  ? catText('agents.opencode.scope', '默认在本机项目目录中新开对话。模型和思考强度由 OpenCode 决定。')
  : t('agents.acp.scope');
const resumeOn = () => st.SRV?.agents?.opencode?.resume === true;
const canEnableResume = () => canTake(st.CONN[st.home]?.find(c => c.a === 'opencode'));

function resumeRow() {
  const on = resumeOn(), label = catText('agents.opencode.resume', '允许频道续聊');
  return html`<span class="lb">${label}</span><span>
    <button class="sw" type="button" role="switch" aria-checked="${bool(on)}" aria-label="${label}"
      aria-describedby="opencode-resume-help" data-action="ag-opencode-resume" data-on="${bool(on)}"
      ${!on && !canEnableResume() ? raw('disabled') : ''}></button>
    <span class="mut" id="opencode-resume-help">${catText('agents.opencode.resumeHelp', '仅限本机同一项目。开启后，只有 OpenCode 声明可加载且已回信的新任务，才能在频道中手动选择续聊。加载仍可能失败，失败时绝不另开对话。关闭或重新接入后，旧对话失效。')}</span>
  </span>`;
}

function acpTestResult(tr, f) {
  if (tr.busy) return t('agents.test.busy');
  if (!tr.ok) return tr.error || t('agents.test.noReply');
  if (!live()) return t('agents.acp.okDemo');
  const load = tr.protocolVersion === 1 ? tr.agentCapabilities?.loadSession : undefined;
  const capability = load === true
    ? catText('agents.acp.loadDeclared', 'agent 声明支持加载会话（session/load）。')
    : load === false
      ? catText('agents.acp.loadAbsent', 'agent 未声明支持加载会话（session/load）。')
      : catText('agents.acp.loadUnknown', '加载会话能力未知。');
  const scope = f.id === 'opencode' ? catText('agents.opencode.probe', '自测只检查握手，未尝试加载对话。')
    : catText('agents.acp.singleTurn', '未验证本机续聊。默认仅支持 ACP 单轮对话。');
  return html`<span class="ok">${t(tr.sessionReady ? 'agents.acp.sessionReady' : 'agents.acp.ok')}</span><br>${capability}<br>${scope}`;
}

function acpRows(f) {
  const grok = f.grokAcp?.enabled || (!legacyAcpAvailable(f) && f.grokAcp?.detected);
  const place = grok ? GROK_ACP_PLACE : 'acp';
  const available = grok ? f.grokAcp.available === true : legacyAcpAvailable(f);
  const enabled = grok ? f.grokAcp.enabled : acpEnabled(f);
  const { command } = f.acp;
  const status = grok ? grokStatus(f) : available ? t(enabled ? 'agents.acp.enabled' : 'agents.acp.disabled') : t('agents.acp.missing', { command });
  const tr = ui.conn.test?.[`${f.id}:${place}`];
  return html`<span class="lb">${grok ? 'Grok Build ACP' : 'ACP'}</span><span>
    ${available ? html`${!grok || enabled ? html`<code class="mono">${command}</code> · ` : ''}${status}`
      : html`<span class="warn">${status}</span>`}
    ${available && !enabled ? html`<button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${place}">${t('agents.acp.enable')}</button>` : ''}
    ${enabled && hasFilePlace(f) ? html`<button class="ghost sm" type="button" data-action="ag-acp-off" data-id="${f.id}" data-place="${place}">${t('agents.acp.disable')}</button>` : ''}
    ${live() ? html`<button class="ghost sm" type="button" data-action="ag-refresh">${t('conn.setup.recheck')}</button>` : ''}
    </span>
    ${grok ? '' : loginHTML(tr?.login || f.login)}
    <span class="lb">${t('conn.ways.receive')}</span><span class="mut">${acpScope(f)} ${t('agents.acp.permissions')}</span>
    ${live() && st.SETUP?.capabilities?.opencodeResume !== false && f.id === 'opencode' && enabled ? resumeRow() : ''}
    ${enabled && available && tr ? html`<span class="lb">${t('agents.acp.test')}</span><span class="${tr.busy ? 'mut' : tr.ok ? '' : 'bad'}" role="status">${acpTestResult(tr, f)}</span>` : ''}`;
}

// 接法一行行：每个位置写着配置里那一项在不在；手动的给命令
export function placesHTML(f) {
  if (!f || f.receive === 'text') return '';
  const lb = (text, tip) => html`<span class="lb" ${tip ? html`data-tip="${tip}"` : ''}>${text}</span>`;
  const rows = filePlaces(f).map(p => {
    const s = p.st || {};
    const state = s.error ? html`<span class="bad">${s.error}</span>`
      : s.configured ? html`<span class="ok">${t('agents.place.present', { file: p.file })}</span>`
      : s.present ? html`<span class="warn">${t(s.disabled ? 'agents.place.disabled' : s.ours && s.identity && s.old ? 'agents.place.presentOld' : 'agents.place.invalid', { file: p.file })}
          ${s.ours && s.identity && s.old && !s.disabled ? html`<button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">${t('agents.place.readd')}</button>` : ''}</span>`
      : (f.added?.places || []).includes(p.id) ? html`<span class="warn">${t('agents.place.gone', { file: p.file })} <button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">${t('agents.place.readd')}</button></span>`
      : html`<span class="mut">${t('agents.place.none')} <button class="ghost sm" type="button" data-action="ag-readd" data-id="${f.id}" data-place="${p.id}">${t('agents.place.add')}</button></span>`;
    const label = placeText(f.id, p.id, '', p.label);
    if (f.id === 'copilot') {
      const tr = ui.conn.test?.[`${f.id}:${p.id}`];
      return html`${lb(label, p.file)}<span>${state}
        ${s.configured ? html`<button class="ghost sm" type="button" data-action="ag-test" data-id="${f.id}" data-place="${p.id}" data-tip="${t('agents.test.tip')}" ${tr?.busy ? raw('disabled') : ''}>${t('agents.test.label')}</button>` : ''}
        ${s.configured || s.ours || f.added?.places?.includes(p.id) ? html`<button class="ghost sm" type="button" data-action="ag-rm" data-id="${f.id}" data-place="${p.id}" aria-label="${t('conn.rm.aria', { name: label })}">${t('conn.rm.ok')}</button>` : ''}
        ${s.configured && tr ? testResult(tr) : ''}</span>`;
    }
    return html`${lb(SURF[p.surface] ? `MCP · ${SURF[p.surface]}` : 'MCP', label)}${state}`;
  });
  if (f.custom) rows.push(html`${lb('MCP', t('agents.place.customTip'))}<span class="cmdcol"><span class="mut">${t('agents.place.customHow')}</span>${copyBox(f.snippets?.command || '')}</span>`);
  const seen = f.seen;
  const seenPlace = seen?.place && f.places.length > 1 ? f.places.find(x => x.id === seen.place) : null;
  const fp0 = filePlaces(f).find(p => p.st?.configured) || filePlaces(f)[0];
  if (seen || (fp0 && (!f.acp || hasPrefs(f))) || f.custom) rows.push(html`${lb(t('agents.seen.label'), t('agents.seen.tip'))}<span class="${seen ? 'mut' : 'warn'}">${seen ? `${ago(seen.at)} · ${seen.clientName || t('agents.seen.noName')} ${seen.clientVersion || ''}${seen.place && f.places.length > 1 ? ` · ${seenPlace?.label ? placeText(f.id, seenPlace.id, '', seenPlace.label) : seen.place}` : ''}` : (mcpPresent(f) || f.custom ? t('agents.seen.never', { how: fp0?.restart ? placeText(f.id, fp0.id, 'restart', fp0.restart) : t('agents.seen.newSession') }) : t('agents.seen.noMcp'))} ${simulateHTML(f)}</span>`);
  const tr = (ui.conn.test || {})[f.id];
  if (tr) rows.push(html`${lb(t('agents.test.label'))}${testResult(tr)}`);
  if (f.acp) rows.push(acpRows(f));
  if (f.claudeCode) rows.push(claudeRows(f));
  return rows;
}

const testResult = tr => html`<span class="${tr.busy ? 'mut' : tr.ok ? 'ok' : 'bad'}" role="status">${tr.busy ? t('agents.test.busy') : tr.ok ? t('agents.test.ok', { n: (tr.tools || []).length }) : tr.error}</span>`;

// 卡片右上角：试一下、看改动、移除
export function cardActionsHTML(f) {
  if (!f?.added) return '';
  const canTest = f.id !== 'copilot' && f.receive !== 'text' && (mcpPresent(f) || f.custom);
  const acpPlace = f.grokAcp?.enabled ? GROK_ACP_PLACE : 'acp';
  const canTestAcp = f.acp && canReceiveAgent(f.a, [], f) && (acpPlace !== GROK_ACP_PLACE || f.grokAcp.setupSupported);
  return html`${canTest ? html`<button type="button" class="chip2" data-action="ag-test" data-id="${f.id}" ${ui.conn.test?.[f.id]?.busy ? raw('disabled') : ''} data-tip="${t('agents.test.tip')}">${icon('plug')}<span>${t('agents.test.label')}</span></button>` : ''}
    ${canTestAcp ? html`<button type="button" class="chip2" data-action="ag-test" data-id="${f.id}" data-place="${acpPlace}" data-tip="${t('agents.acp.testTip')}" ${ui.conn.test?.[`${f.id}:${acpPlace}`]?.busy ? raw('disabled') : ''}>${icon('term')}<span>${t('agents.acp.test')}</span></button>` : ''}
    ${f.custom || !hasPrefs(f) ? '' : html`<button type="button" class="chip2" data-action="chg-of" data-id="${f.id}" data-tip="${t('agents.changes.tip')}">${icon('undo')}<span>${t('agents.changes.btn')}</span></button>`}
    <button type="button" class="ghost icon" data-action="ag-rm" data-id="${f.id}" aria-label="${t('agents.remove.tip')}" data-tip="${t('agents.remove.tip')}">${icon('trash')}</button>`;
}
const removalKey = ({ id, place }) => place ? `${id}:${place}` : id;
export function removeAskHTML(f) {
  if (!f) return '';
  const single = filePlaces(f).find(p => ui.conn.rmag === removalKey({ id: f.id, place: p.id }));
  if (!single && ui.conn.rmag !== f.id) return '';
  const files = (single ? [single] : filePlaces(f)).filter(p => p.st?.present && p.st.ours !== false).map(p => p.file);
  const name = single ? placeText(f.id, single.id, '', single.label) : f.name;
  const ask = files.length ? fill(t('agents.remove.askFiles', { name }), { files: html`<span class="mono">${files.join(t('common.listSep'))}</span>` }) : t('agents.remove.askNoFiles', { name });
  return html`<div class="rmask" role="alert"><p>${ask}${!single && acpEnabled(f) ? t('agents.acp.remove') : ''}${!single && isLead(st, f.a, st.home) ? t('agents.remove.leadNote') : ''}</p>
    <span><button class="btn danger sm" type="button" data-action="ag-rm-ok" data-id="${f.id}" ${single ? html`data-place="${single.id}"` : ''}>${t('agents.remove.ok')}</button><button class="ghost sm" type="button" data-action="ag-rm" data-id="">${t('common.cancel')}</button></span></div>`;
}

// 更多设置里的一块：能不能派活、能不能读别家的对话、是不是指挥
export function prefsHTML(f) {
  if (!hasPrefs(f)) return '';
  const lb = (text, tip) => html`<span class="lb" data-tip="${tip}">${text}</span>`;
  // 真实设置按 agent、设备和入口精确切换。不能把桌面 MCP 的勾显示在插件开关上。
  const local = (st.ALL_LEADS || leadsOf(st)).filter(l => l.dev === st.home && l.agent === f.a
    && !isAcpPlace(l.place) && !(f.a === 'claude' && l.place === 'cli'));
  const places = new Set(['', ...local.map(l => l.place || '')]);
  if (f.claudeCode && !claudeLocal()?.how.includes('plugin') && !local.some(l => !l.place)) places.delete('');
  if (f.a === 'claude' && (live() || !places.has('')) && mcpPresent(f)) places.add('desktop');
  const leadSwitch = place => {
    const on = local.some(l => (l.place || '') === place);
    const label = f.a === 'claude' && place === 'desktop' ? t('check.desktop') : place ? `${f.name} (${place})` : f.name;
    return html`<span class="access-lead-switch"><button class="sw" type="button" role="switch" aria-checked="${bool(on)}"
      data-action="toggle-lead" data-a="${f.a}" data-dev="${st.home}" data-place="${place}"
      aria-label="${t('agents.prefs.lead')} · ${label}" ${on || canLead(st, f.a, st.home) ? '' : raw('disabled')}></button>
      ${label}${on ? html`<small class="ok">${t('agents.prefs.isLead')}</small>` : ''}</span>`;
  };
  return html`<h4>${t('agents.prefs.title')}</h4>
    <small class="mut access-policy">${t('agents.send.note')}</small>
    ${lb(t('agents.prefs.send'), t('agents.prefs.sendTip'))}<span>${segHTML2(f.id, 'send', SEND, f.prefs.send)}</span>
    ${lb(t('agents.prefs.read'), t('agents.prefs.readTip'))}<span>${segHTML2(f.id, 'read', READ, f.prefs.read)}${f.prefs.read === 'masked' ? html` <small class="mut">${t('agents.prefs.readNote', { n: 20 })}</small>` : ''}</span>
    ${places.size ? html`${lb(t('agents.prefs.lead'), t('agents.prefs.leadTip'))}<span>${[...places].map(leadSwitch)}</span>` : ''}`;
}
const segHTML2 = (id, k, opts, cur) => html`<span class="seg" role="group" aria-label="${t(k === 'send' ? 'agents.prefs.send' : 'agents.prefs.read')}">${opts.map(([v, l]) => html`<button type="button" data-action="ag-pref" data-id="${id}" data-k="${k}" data-v="${v}" aria-pressed="${bool(cur === v)}">${l}</button>`)}</span>`;

/* ---------- Pigeon 改过的文件 ---------- */
const NOW = lazy({ same: [tk('changes.now.same'), ''], changed: [tk('changes.now.changed'), 'warn'], gone: [tk('changes.now.gone'), 'warn'], unknown: [tk('changes.now.legacy'), ''] });
function chgRow(e) {
  const C = ui.conn.chg || {}, open = C.open === e.id, ask = C.ask === e.id;
  const restored = !!e.restoredBy, legacy = e.op === 'legacy';
  const tag = restored ? html`<span class="chip2 ok">${t('changes.restored')}</span>` : NOW[e.now] ? html`<span class="chip2 ${NOW[e.now][1]}">${NOW[e.now][0]}</span>` : '';
  const d = open ? (C.detail && C.detail.id === e.id ? C.detail : null) : null;
  const cmp = C.cmp || 'after';
  let body = '';
  if (open) {
    if (!d) body = html`<p class="mut" role="status">${t('changes.loading')}</p>`;
    else if (legacy) body = diffHTML(d.beforeText, d.currentText, { title: t('changes.cmp.legacyNow') });
    else body = html`${e.now === 'changed' ? html`<span class="seg" role="group"><button type="button" data-action="chg-cmp" data-v="after" aria-pressed="${bool(cmp === 'after')}">${t('changes.cmp.after')}</button><button type="button" data-action="chg-cmp" data-v="now" aria-pressed="${bool(cmp === 'now')}">${t('changes.cmp.now')}</button></span>` : ''}
      ${cmp === 'now' && e.now === 'changed' ? diffHTML(d.beforeText, d.currentText, { title: t('changes.cmp.now') }) : diffHTML(d.beforeText, d.afterText, { title: t(e.op === 'remove' ? 'changes.cmp.removed' : e.op === 'restore' ? 'changes.cmp.restored' : e.op === 'migrate' ? 'changes.cmp.migrated' : 'changes.cmp.added') })}`;
  }
  const askText = t(legacy ? 'changes.ask.legacy' : e.now === 'same' ? 'changes.ask.same' : e.now === 'gone' ? 'changes.ask.gone' : 'changes.ask.changed');
  return html`<div class="chg ${restored ? 'done' : ''}">
    <div class="chg-row"><span class="chg-when mono">${whenZh(e.at)}</span>${e.agent ? html`<span class="g sm">${brand(fromWire(e.agent))}</span>` : ''}<span class="chg-main"><b class="mono">${e.file}</b><small class="mut">${e.why}</small></span>${tag}<span class="sp"></span>
      <button class="ghost sm" type="button" data-action="chg-open" data-id="${e.id}" aria-expanded="${bool(open)}">${open ? t('common.collapse') : t('changes.btn.diff')}</button>
      ${restored ? '' : html`<button class="ghost sm" type="button" data-action="chg-ask" data-id="${ask ? '' : e.id}">${t('changes.btn.restore')}</button>`}</div>
    ${ask ? html`<div class="rmask"><p>${askText}</p><span><button class="btn sm ${legacy || e.now === 'gone' ? 'danger' : ''}" type="button" data-action="chg-restore" data-id="${e.id}" data-force="${legacy || e.now === 'gone' ? '1' : ''}">${legacy ? t('changes.btn.whole') : t('changes.btn.restore')}</button><button class="ghost sm" type="button" data-action="chg-ask" data-id="">${t('common.cancel')}</button></span></div>` : ''}
    ${open ? html`<div class="chg-body">${body}</div>` : ''}</div>`;
}
export const changesHTML = () => html`<div data-part="chg">${changesInner()}</div>`;
function changesInner() {
  const C = st.CHG, filt = (ui.conn.chg || {}).ag || '';
  if (!C) { setTimeout(() => store.loadChanges?.()); return html`<p class="mut" role="status">${t('changes.loading')}</p>`; }
  if (C.err && !C.list) return html`<p class="bad">${C.err} <button class="linkbtn" type="button" data-action="chg-reload">${t('changes.retry')}</button></p>`;
  const list = (C.list || []).filter(e => !filt || e.agent === filt);
  const name = filt ? (famOf(fromWire(filt))?.name || filt) : '';
  return html`${filt ? html`<p class="chgfilt"><span class="chip2">${t('changes.filter', { name })}<button class="mx" type="button" data-action="chg-of" data-id="" aria-label="${t('changes.filterAll')}">${icon('x')}</button></span></p>` : ''}
    ${list.length ? html`<div class="panel chgs">${list.map(chgRow)}</div>` : html`<p class="note">${filt ? t('changes.emptyFor', { name }) : t('changes.empty')}</p>`}`;
}

/* ---------- 动作 ---------- */
async function replan() {
  const ad = ui.conn.add; if (!ad || ad.step !== 'confirm') return;
  // 空数组在后端代表默认位置，不能把“全不勾”变成默认写入 MCP。
  if (ad.saving) return;
  ad.busy = !!validPlaces(ad, famOf(fromWire(ad.agent))); ad.plan = null; ad.err = ''; store.emit('ui.conn.add');
  const my = (ad.seq = (ad.seq || 0) + 1);
  if (!ad.busy) return;
  try {
    const body = { agent: ad.agent, places: ad.places, ...(ad.agent === 'other' ? { name: ad.name.trim() } : {}) };
    const p = await Promise.resolve(store.planAgent(body));
    if (ui.conn.add !== ad || ad.seq !== my) return;
    ad.plan = p;
  } catch (e) {
    if (ui.conn.add !== ad || ad.seq !== my) return;
    ad.err = e.message || String(e);
  }
  ad.busy = false; store.emit('ui.conn.add');
}

let nameT;
// 收起添加面板（正在保存时不收）。接入页的“添加设备”、“移除设备”打开前也用它，三个浮层同时只开一个
export function closeAdd() {
  if (!ui?.conn.add || ui.conn.add.saving) return;
  clearTimeout(nameT);
  store.set('ui.conn.add', null);
}

export function initAgents(s) {
  store = s; st = s.state; ui = st.ui;
  ui.conn.test ??= {};
  const set = patch => { Object.assign(ui.conn.add, patch); store.emit('ui.conn.add'); };
  const close = closeAdd;
  const choose = (id, place, setup = '', query = '') => {
    const f = famOf(fromWire(id));
    if (ui.conn.add?.saving || (id !== 'other' && !f) || (place && !f?.places.some(p => p.id === place))) return;
    // 和添加设备、移除确认互斥：从卡片、快捷接入进来时也先收起它们
    if (ui.conn.sheet) store.closeSheet();
    if (ui.conn.rm) store.cancelRemove();
    clearTimeout(nameT);
    const previous = f?.added && (hasPrefs(f) || f.claudeCode) ? f.prefs : null;
    ui.conn.add = { step: 'confirm', setup, query, agent: id, places: place ? [place] : defaultPlaces(f, setup),
      previous, send: previous?.send || 'ask', read: previous?.read || 'off', name: '' };
    replan();
  };
  const scrollTo = (id, selector) => {
    store.flush();
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    (selector ? el?.querySelector(selector) : el)?.focus({ preventScroll: true });
  };
  registerAll({
    // 已经开着就留在原来那一步（不回到第一步），只把焦点放回面板里
    'ag-open': ({ d } = {}) => {
      if (ui.conn.add) {
        if (ui.view !== 'conn') store.setView('conn');
        else if (!document.querySelector?.('.access-sheet')?.contains(document.activeElement)) document.querySelector?.('#access-title')?.focus({ preventScroll: true });
        return;
      }
      if (ui.conn.sheet) store.closeSheet();
      if (ui.conn.rm) store.cancelRemove();
      store.set('ui.conn.add', { step: 'pick', setup: d?.setup || '', query: d?.query || '' });
      if (ui.view !== 'conn') store.setView('conn');
      if (!st.AGS) store.reloadAgents?.();
    },
    'ag-close': close,
    'ag-back': () => {
      const ad = ui.conn.add;
      if (!ad || ad.saving) return;
      clearTimeout(nameT);
      store.set('ui.conn.add', { step: 'pick', setup: ad.setup, query: ad.query });
    },
    'ag-search': [({ value }) => set({ query: value }), 'input'],
    // 首单的快捷按钮只传传统的 config，按检测结果选择具体的 Copilot MCP 入口。
    'ag-setup': ({ d }) => choose(d.id, d.id === 'copilot' && d.place === 'config' ? '' : d.place,
      isAcpPlace(d.place) || d.place === 'cli' ? 'receiver' : 'lead'),
    'ag-pick': ({ d }) => choose(d.id, '', ui.conn.add?.setup, ui.conn.add?.query),
    'ag-place': [({ d, el }) => {
      const ad = ui.conn.add;
      if (!ad || ad.saving) return;
      const rest = ad.places.filter(x => x !== d.id && (!el.checked || x !== GROK_ACP_PLACE));
      ad.places = !el.checked ? rest : d.id === GROK_ACP_PLACE ? [d.id] : [...rest, d.id];
      replan();
    }, 'change'],
    'ag-name': [({ value }) => {
      const ad = ui.conn.add;
      if (!ad || ad.saving) return;
      // 按键当下让旧预览失效，包括还没返回的请求。
      set({ name: value, seq: ad.seq + 1, busy: !!value.trim(), plan: null, err: '' });
      clearTimeout(nameT);
      if (value.trim()) nameT = setTimeout(() => { if (ui.conn.add === ad) replan(); }, 250);
    }, 'input'],
    'ag-retry': () => replan(),
    'ag-go': async () => {
      const ad = ui.conn.add;
      if (!ad || !ready(ad)) return;
      set({ saving: true, err: '' });
      const failed = (error, code) => set({ saving: false, err: error,
        ...(['preview_conflict', 'invalid_preview'].includes(code) ? { plan: null } : {}) });
      try {
        // 补接时省略没改的偏好，以免把别处刚收回的权限重新写回去。
        const prefs = {};
        if (withPrefs(ad)) for (const k of ['send', 'read']) {
          if (ad[k] !== ad.previous?.[k]) prefs[k] = ad[k];
        }
        const r = await store.addAgent({ agent: ad.agent, places: ad.places, ...prefs,
          ...(typeof ad.plan.preview === 'string' ? { preview: ad.plan.preview } : {}),
          ...(ad.agent === 'other' ? { name: ad.name.trim() } : {}) });
        if (ad !== ui.conn.add) return;
        if (!r?.ok) { failed(r?.error || t('agents.add.failed'), r?.code); return; }
        delete ui.conn.test[r.agent];
        for (const fp of ad.plan.files) delete ui.conn.test[`${r.agent}:${fp.place}`];
        delete ui.conn.test[`${r.agent}:acp`];
        delete ui.conn.test[`${r.agent}:${GROK_ACP_PLACE}`];
        set({ step: 'done', result: r, saving: false });
      } catch (e) {
        if (ad === ui.conn.add) failed(e.message || String(e), e.body?.code);
      }
    },
    'ag-simulate': ({ d }) => { if (!live()) store.simulateHandshake?.(d.id); },
    'ag-manage': ({ d }) => {
      const a = fromWire(d.id);
      close();
      store.set('ui.conn.search', '');
      store.toggleConnAg(a, true);
      scrollTo(`ag-${a}`, '.acard-main');
    },
    'ag-next': () => {
      const ad = ui.conn.add, a = fromWire(ad.result.agent);
      close();
      // 仅预选验证接收方。指挥始终由用户显式设置。
      if (ad.setup !== 'lead' && st.CONN[st.home]?.some(c => c.a === a && c.on && c.inn !== 'nope')) store.set('ui.conn.checkAgent', a);
      store.toggleConnSetup(true);
      scrollTo('setup-h');
    },
    'ag-readd': ({ d }) => choose(d.id, d.place),
    // 下面几个写操作：结果回来前再点不算
    'ag-opencode-resume': guard(({ d }) => {
      if (!live() || !acpEnabled(famOf('opencode')) || d.on !== String(resumeOn())) return;
      if (!resumeOn() && !canEnableResume()) return;
      return after(store.setServer(['agents', 'opencode', 'resume'], !resumeOn()));
    }),
    'ag-claude-login': loginClaude,
    'ag-claude-off': guard(() => {
      if (!claudeEnabled(famOf('claude'))) return;
      return after(store.removeAgent({ agent: 'claude', places: ['cli'] }), r =>
        toast(r?.ok ? t('agents.claude.disabled') : t('agents.remove.failed', { error: r?.error })));
    }),
    'ag-acp-off': guard(({ d }) => after(store.removeAgent({ agent: d.id, places: [d.place === GROK_ACP_PLACE ? d.place : 'acp'] }), r => {
      if (r?.ok === false) return toast(t('agents.remove.failed', { error: r.error }));
      delete ui.conn.test[`${d.id}:acp`];
      delete ui.conn.test[`${d.id}:${GROK_ACP_PLACE}`];
      toast(t('agents.acp.disabled'));
    })),
    'ag-rm': ({ d }) => store.set('ui.conn.rmag', removalKey(d)),
    'ag-rm-ok': ({ d }) => {
      if (ui.conn.rmag !== removalKey(d)) return;
      const f = famOf(fromWire(d.id));
      if (!f) return;
      const single = d.place && filePlaces(f).find(p => p.id === d.place);
      if (d.place && !single) return;
      store.set('ui.conn.rmag', '');
      after(store.removeAgent({ agent: d.id, ...(single ? { places: [single.id] } : {}) }), r => {
        if (r?.ok === false) return toast(t('agents.remove.failed', { error: r.error }));
        for (const p of single ? [single] : filePlaces(f)) delete ui.conn.test[`${d.id}:${p.id}`];
        if (single && famOf(f.a)?.added) return toast(t(live() ? 'agents.remove.done' : 'agents.remove.doneDemo',
          { name: placeText(f.id, single.id, '', single.label) }));
        delete ui.conn.test[d.id]; delete ui.conn.test[`${d.id}:acp`];
        delete ui.conn.test[`${d.id}:${GROK_ACP_PLACE}`];
        const a = fromWire(d.id);
        store.toggleConnAg(a, false);
        if (ui.conn.ap === a) store.toggleAgentPanel(a);
        toast(t(live() ? 'agents.remove.done' : 'agents.remove.doneDemo', { name: famOf(fromWire(d.id))?.name || d.id }));
      });
    },
    'ag-test': async ({ d }) => {
      const grok = famOf(fromWire(d.id))?.grokAcp;
      if (d.place === GROK_ACP_PLACE && !(grok?.setupSupported && grok.enabled && grok.available)) return;
      const key = d.place ? `${d.id}:${d.place}` : d.id;
      if (ui.conn.test[key]?.busy) return;
      const pending = ui.conn.test[key] = { busy: true }; store.emit('ui.conn.mp');
      let result;
      try { result = await store.testAgent(d.id, d.place ? [d.place] : undefined); }
      catch (e) { result = { ok: false, error: e.message || String(e),
        ...(e.body?.login === 'loggedOut' ? { login: 'loggedOut' } : {}) }; }
      if (ui.conn.test[key] !== pending) return;
      ui.conn.test[key] = result || { ok: false, error: t('agents.test.noReply') };
      store.emit('ui.conn.mp');
    },
    'ag-pref': ({ d }) => after(store.setAgentPref(d.id, d.k, d.v), () => toast(t(d.k === 'send' ? 'agents.prefs.sendToast' : 'agents.prefs.readToast', { name: famOf(fromWire(d.id))?.name, v: (d.k === 'send' ? SEND : READ).find(x => x[0] === d.v)[1] }))),
    'chg-reload': () => { st.CHG = null; store.loadChanges(); },
    'chg-of': ({ d }) => {
      ui.conn.chg = { ...(ui.conn.chg || {}), ag: d.id ? toWire(d.id) : '' }; store.emit('ui.conn.chg');
      if (d.id) { store.toggleConnChg?.(true); store.flush?.(); setTimeout(() => document.getElementById('sec-chg')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }), 30); }
    },
    'chg-open': ({ d }) => {
      const C = (ui.conn.chg = { ...(ui.conn.chg || {}) });
      if (C.open === d.id) { C.open = ''; store.emit('ui.conn.chg'); return; }
      C.open = d.id; C.detail = null; C.cmp = 'after'; store.emit('ui.conn.chg');
      Promise.resolve(store.showChange(d.id)).then(x => { if (ui.conn.chg.open === d.id) { ui.conn.chg.detail = x ? { ...x, id: d.id } : { id: d.id, beforeText: '', afterText: '' }; store.emit('ui.conn.chg'); } },
        e => toast(t('changes.readFailed', { error: e.message })));
    },
    'chg-cmp': ({ d }) => { ui.conn.chg.cmp = d.v; store.emit('ui.conn.chg'); },
    'chg-ask': ({ d }) => { ui.conn.chg = { ...(ui.conn.chg || {}), ask: d.id }; store.emit('ui.conn.chg'); },
    'chg-restore': ({ d }) => {
      ui.conn.chg.ask = ''; store.emit('ui.conn.chg');
      after(store.restoreChange(d.id, d.force === '1'), r => toast(r?.ok === false ? t('changes.restoreFailed', { error: r.error }) : r?.note || t('changes.restoredToast')));
    },
    'goto-changes': () => { store.setView('conn'); store.toggleConnChg?.(true); store.flush?.(); setTimeout(() => document.getElementById('sec-chg')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }), 80); },
  });
}
