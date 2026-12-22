// 几个页面都用的小块：agent 标记、状态、设备标签、订阅圆盘、模型和思考强度、接法标签、密钥标红。
// 都返回 html``，插进去的数据已经转义。
import { html, raw, bool } from '../html.js';
import { t, tk, lazy } from '../i18n.js';
import { svg, IC, icon, brand, agentColor } from '../icons.js';
import { ST, TH, TS, LIVE, REASON, ACCESS, ACCESS_TIP } from '../core/labels.js';
import { by, shortDev, secsLeft, isCut, cutNote } from '../core/names.js';
import { qc, qTip } from '../core/quota.js';
import { splitSecrets, secretsIn, secretKind } from '../core/secrets.js';

// 一行能复制的命令（复制的动作 copy-cmd 在 conn.js 注册，哪一页都能用）
export const cmdBox = cmd => html`<span class="cmdbox"><code>${cmd}</code><button class="ghost sm" type="button" data-action="copy-cmd" data-v="${cmd}">${icon('copy')}${t('common.copy')}</button></span>`;

// 怎么接的：插件、Hook、MCP、应用操作；远程的是应用内、经 Codex、SSH、经 magpie
export const HOW = lazy({
  plugin: { label: tk('parts.how.plugin'), ic: icon('puzzle'), tip: tk('parts.how.plugin.tip') },
  hook: { label: 'Hook', ic: icon('hook'), tip: tk('parts.how.hook.tip') },
  mcp: { label: 'MCP', ic: icon('plug'), tip: tk('parts.how.mcp.tip') },
  acp: { label: 'ACP', ic: icon('term'), tip: tk('agents.acp.scope') },
  ui: { label: tk('parts.how.ui'), ic: icon('pointer'), tip: tk('parts.how.ui.tip') },
  inapp: { label: tk('parts.how.inApp'), ic: () => brand('codex'), tip: tk('parts.how.inApp.tip') },
  viacodex: { label: tk('parts.how.viaCodex'), ic: icon('via'), tip: tk('parts.how.viaCodex.tip') },
  ssh: { label: 'SSH', ic: icon('term'), tip: tk('parts.how.ssh.tip') },
  codexapp: { label: tk('parts.how.codexApp'), ic: () => brand('codex'), tip: tk('parts.how.codexApp.tip') },
  cli: { label: tk('parts.how.cli'), ic: icon('term'), tip: tk('parts.how.cli.tip') },
  agentapi: { label: 'agentapi', ic: icon('term'), tip: tk('parts.how.agentApi.tip') },
  viamagpie: { label: tk('parts.how.viaMagpie'), ic: icon('bird'), tip: tk('parts.how.viaMagpie.tip') },
});
// 设备是怎么连上的
export const LINK = lazy({
  local: { label: tk('device.here'), ic: icon('mac'), tip: tk('parts.link.local.tip') },
  codex: { label: tk('parts.link.codex'), ic: () => brand('codex'), tip: tk('parts.link.codex.tip') },
  ssh: { label: 'SSH', ic: icon('term'), tip: tk('parts.link.ssh.tip') },
  magpie: { label: tk('parts.how.viaMagpie'), ic: icon('bird'), tip: tk('parts.link.magpie.tip') },
});
// 图标有的要等 art/brand.js 加载完才画得出来，所以可以是函数
export const icOf = x => (typeof x.ic === 'function' ? x.ic() : x.ic);

// agent 的标记：一个小方块里放标志或缩写，state 有值时外面套一圈状态框
export const g = (a, cls = '', state) => html`<span class="g ${cls} ${state ? 'ring ' + state : ''}" style="--c:${agentColor(a)}${state ? `;--s:${ST[state][1]}` : ''}">${brand(a)}</span>`;
// 任务的状态：没发出的写原因，暂停中的标出来
export const taskSt = task => {
  const [label, color] = TS[task.state] || TS.queued;
  const state = task.state === 'refused' && REASON[task.reason] ? REASON[task.reason] : label;
  return html`<span class="st"><i class="dot ${LIVE.includes(task.state) && !task.paused ? 'run' : ''}" style="--s:${color}"></i>${task.paused ? t('parts.taskPaused', { state }) : state}</span>`;
};
// 一个状态：小圆点加文字
export const stTag = state => html`<span class="st"><i class="dot ${state}" style="--s:${ST[state][1]}"></i>${ST[state][0]}</span>`;
// 设备的图标（按它的系统）
export const devIc = (st, d) => svg(IC[st.DEV[d] ? st.DEV[d].os : d]);
export const devBadge = (st, d, short) => html`<span class="badge" title="${st.DEV[d].name}">${devIc(st, d)}${shortDev(st, d, !short)}</span>`;

// 订阅剩余：一个小圆盘，悬停看细节
export const quotaDisc = (st, a, d) => {
  const q = st.SUB[`${a}@${d}`]; if (!q) return '';
  if (q.left == null) return html`<i class="quota none" data-tip="${qTip(q)}"></i>`;
  return html`<i class="quota" style="--q:${q.left}%;--qc:${qc(q.left)}" data-tip="${qTip(q)}"></i>`;
};

// 正在用的模型和思考强度：几格小竖条，正在思考时一起起伏。m 是 { m 模型, t 思考强度, run 在不在想 }
export const modelTag = (m, tip) => {
  if (!m || !m.m) return '';
  const th = TH[m.t];
  const label = tip || (th ? t(m.run ? 'parts.model.thinking' : 'parts.model.effort', { model: m.m, effort: th[0] }) : t('parts.model.noEffort', { model: m.m }));
  return html`<span class="mdl ${m.run ? 'on' : ''}" data-tip="${label}"><span>${m.m}</span>${th ? raw(`<i class="think l${th[1]}"><b></b><b></b><b></b><b></b></i>`) : ''}</span>`;
};
// Claude Code 接的项目活：只读还是可改
export const accessTag = task => task?.access
  ? html`<span class="acc ${task.access}" data-tip="${ACCESS_TIP[task.access]}">${ACCESS[task.access]}</span>` : '';
// 选思考强度：点第几格就是哪一档。lv 是这个模型分的几档，action 是点了以后的动作（参数 data-t）
export const thinkPick = (lv, cur, action) => lv.length
  ? html`<span class="tpick" role="group" aria-label="${t('parts.effort')}">${lv.map(l => html`<button type="button" data-action="${action}" data-t="${l}" aria-pressed="${bool(l === cur)}" class="${lv.indexOf(l) <= lv.indexOf(cur) ? 'f' : ''}" aria-label="${TH[l][0]}"><i style="height:${5 + TH[l][1] * 3}px"></i></button>`)}<em>${TH[cur] ? TH[cur][0] : ''}</em></span>`
  : html`<span class="none">${t('compose.noEffort')}</span>`;

// 接法标签
export const howChip = (k, tip = HOW[k].tip) => html`<span class="chip2" data-tip="${t('common.labelTip', { label: HOW[k].label, tip })}">${icOf(HOW[k])}<span>${HOW[k].label}</span></span>`;

// 要发的原文：按设置把像密钥的字符串标红或打码
export const secretBody = (st, v) => {
  const mode = st.settings.secrets;
  if (mode === 'off') return html`${v}`;
  return html`${splitSecrets(v).map(p => p.text != null ? p.text
    : mode === 'mask' ? html`<mark class="masked">${t('common.secretMasked', { kind: p.kind })}</mark>` : html`<mark class="secret">${p.secret.slice(0, 8)}…</mark>`)}`;
};
export function secretNote(st, v) {
  const secrets = secretsIn(v), mode = st.settings.secrets;
  if (!secrets.length || mode === 'off') return '';
  const kinds = [...new Set(secrets.map(secretKind))].join(t('common.listSeparator'));
  return mode === 'mask'
    ? html`<p class="snote ok">${icon('key')}<span>${t('secrets.note.mask', { n: secrets.length, names: kinds })}</span></p>`
    : html`<p class="snote">${icon('key')}<span>${t('secrets.note.warn', { n: secrets.length, names: kinds })}</span></p>`;
}

// 放行按钮：频道卡片和任务详情共用一份，和刘海（hud.js、原生刘海）同样的顺序：拦下在左，主按钮在最右。
// 查到疑似密钥（提醒模式）时“打码后放行”是主按钮，原样放行退到次要；正文看不全只给拦下；
// 暂停中已经放行过，只留拦下（撤回）；拆活叫“全部放行”
export function decideHTML(st, task, q, { pri = 'btn', sec = 'ghost' } = {}) {
  if (!q || (task.state !== 'asking' && !q.paused)) return '';
  // 纸条和审批经不同推送到达，不能拿旧纸条的正文或收件人确认新请求。
  if (st.mode === 'live') {
    const to = by(st, task.to);
    if (!to || to.dev !== q.to?.dev || to.agent !== q.to?.agent || (q.text || '') !== (task.body || '')) return '';
    if ((q.to.session || '') !== (to.noResume ? '' : to.wireSession || to.id)) return '';
    if ((q.from.session || 'you') !== task.from) return '';
  }
  // 频道的 morph 按元素 id 保留焦点。请求或放行方式变化时必须换按钮。
  const button = (cls, action, label, mode = '') => html`<button class="${cls}" type="button" id="decision-${q.id}-${action}-${mode}" data-action="${action}" data-id="${task.id}" data-qid="${q.id}"${mode === 'mask' ? html` data-mask="1"` : mode === 'raw' ? html` data-raw="1"` : ''}>${t(label)}</button>`;
  const no = button(sec, 'block', 'queue.btn.block');
  if (q.paused || isCut(q)) return no;
  const secret = q.secrets?.length || secretsIn(q.text || task.body || '').length;
  return st.settings.secrets === 'warn' && secret
    ? html`${no}${button(sec, 'release', 'queue.btn.releaseRaw', 'raw')}${button(pri, 'release', 'queue.btn.releaseMasked', 'mask')}`
    : html`${no}${button(pri, 'release', q.kind === 'split' ? 'queue.btn.releaseAll' : 'queue.btn.release', st.settings.secrets === 'mask' && secret ? 'mask' : '')}`;
}
// 正文被截过时写在正文下面的一句
export const cutHTML = q => isCut(q) ? html`<p class="snote">${icon('x')}<span>${cutNote(q)}</span></p>` : '';
// 等放行的倒计时（shared.js 每秒刷新 data-deadline）；暂停中写已放行；没有时限的（拆活）不写
export const leftHTML = (q, now, long) => !q ? '' : q.paused
  ? html`<span class="qleft held">${t(long ? 'parts.heldLong' : 'parts.held')}</span>`
  : !Number.isFinite(q.deadline) ? ''
  : html`<span class="qleft" data-deadline="${q.deadline}"${raw(long ? ' data-long="1"' : '')}>${t(long ? 'time.leftLong' : 'time.left', { n: secsLeft(q, now) })}</span>`;
