// Pigeon 对话不属于项目，不加入收件列表。用户动作只来自本地固定清单，顾问文本不能直接执行。
import { isLead, canTake, canLead, leadsOf, acpSetupPlace, isAcpPlace } from './names.js';
import { verificationOf, setupStatus, checkRoute, nodeState, claudeState, codexState } from './setup.js';
import { mcpPresent } from '../backend/adapt.js';
import { secretsIn } from './secrets.js';
import { routeOf, kwList } from './route.js';

export const ASSISTANT = 'assistant:pigeon';
export const INTENTS = ['diagnose', 'image', 'connect', 'verify', 'grok', 'delegate', 'help'];
export const ADVISORS = ['claude', 'minimax'];
export const IMAGE_ID = 'pigeon-image';
export const IMAGE_WORDS = '生图 生圖 生成图片 生成圖片 生成一张图 生成一張圖 画一张 畫一張 配图 配圖 插画 插畫 illustration wallpaper "generate an image" "generate images" "create an image" "draw a picture" "make an image"';
export const DESTS = ['codex','antigravity','cursor','gemini','copilot','opencode','cline','qwen','kilo','kimi','qoder','codebuddy','goose','vibe','claude','minimax','dsh'];
export const family = (st, a) => st.AGS?.list?.find(f => f.a === a);
const conn = (st, a) => st.CONN?.[st.home]?.find(c => c.a === a);
export const isEnabled = st => st.SRV?.advisor?.enabled === true;

export function unsafeText(text) {
  return secretsIn(text).length > 0 || /\bBearer\s+\S{10,}|(?:api[ _-]?key|access[ _-]?token|password|client[ _-]?secret|密码|密钥|金鑰)\s*["']?\s*[:=：]\s*\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(text);
}

export function dispatchSender(text) {
  const s = String(text || '');
  // 只认明确的方向。提到两个名字不能据此修改任何权限。
  const names = /(?:反重力|antigravity|\bagy\b|gemini(?:\s*cli)?)/i;
  const hit = s.match(names);
  if (!hit || !/codex/i.test(s) || !/(?:交给|交給|派|转交|轉交|协作|協作|代码|程式碼|调用|呼叫|委托|delegate|send|handoff|→|->|forward)/i.test(s)) return '';
  if (hit.index > s.search(/codex/i)) return '';
  return /^gemini/i.test(hit[0]) ? 'gemini' : 'antigravity';
}

export function senderRoute(st, source) {
  if (!['gemini','antigravity'].includes(source)) return null;
  const f = family(st,source), c = connectionInfo(st,source), lead = isLead(st,source,st.home);
  const enabled = !!(c?.enabled && c.added && c.configured && conn(st,source)?.on);
  const mode = !enabled ? 'missing' : lead ? 'lead' : f.prefs?.send === 'no' ? 'blocked'
    : f.prefs?.send === 'yes' || st.RULES2?.find(x=>x.id==='relay')?.on===false ? 'direct' : 'ask';
  const codex = !!(st.SETUP?.codex?.found && codexState(st.SETUP) === 'ok' && canTake(conn(st,'codex')));
  const check = st.SETUP ? verificationOf(st,source,'codex','config','mcp',lead?'lead':'dispatch') : {state:'ready'};
  const ready = mode !== 'missing' && mode !== 'blocked' && codex && !st.paused?.all && !st.paused?.dev?.[st.home];
  return {source, mode, codex, check, ready, seen:!!c?.seen };
}

export function intentOf(text) {
  const q = String(text).trim();
  if (/生[图圖]|画一张|畫一張|配[图圖]|插[图圖画畫]|[图圖]片|改[图圖]|image|illustrat|draw a picture|wallpaper|绘画|繪畫/iu.test(q)) return 'image';
  if (dispatchSender(q)) return 'delegate';
  if (/grok|云端|雲端|cloud|云机|雲機/i.test(q)) return 'grok';
  if (/首单|首單|第一[单單]|[验驗][证證]|验证|自[测測]|握手|verify|test\b|handshake/i.test(q)) return 'verify';
  if (/接入|配置|設定|设[置定]|連接|连接|mcp|acp|connect|configure|setup|install/i.test(q)) return 'connect';
  if (/检查|檢查|[诊診][断斷]|[状狀][态態]|能用|可用|[异異]常|check|diagnos|status|health/i.test(q)) return 'diagnose';
  return 'help';
}

export function agentIn(text) {
  const source = dispatchSender(text);
  if (source) return source;
  const aliases = [['cursor',/grok|cursor/i],['antigravity',/反重力|agy\b|antigravity/i],
    ['codex',/codex/i],['claude',/claude/i],['opencode',/opencode/i],['gemini',/gemini/i],
    ['copilot',/copilot/i],['cline',/\bcline\b/i],['qwen',/\bqwen\b/i],['kilo',/\bkilo(?:code)?\b/i],
    ['kimi',/\bkimi\b/i],['qoder',/\bqoder(?:cli)?\b/i],['codebuddy',/\bcodebuddy\b/i],['goose',/\bgoose\b/i],['vibe',/\b(?:mistral|vibe)\b/i],
    ['minimax',/minimax/i],['dsh',/deepseek|dsh\b/i]];
  const found = aliases.filter(([,re]) => re.test(text));
  return found.length === 1 ? found[0][0] : '';
}

export function reviewers(st) {
  const available = ADVISORS.filter(a => {
    const f = family(st,a);
    if (!f?.added || !canTake(conn(st,a)) || st.paused?.all || st.paused?.dev?.[st.home]) return false;
    if (a === 'claude') return f.claudeCode?.enabled && f.claudeCode?.login === 'ok';
    return f.login === 'ok';
  });
  if (!st.paused?.all && !st.paused?.dev?.[st.home] && gatewayModels(st).length) available.push('magpie');
  return available;
}

// 仅检查 Claude 插件 → 本机 Codex，不能把桌面 MCP 或其他组合的验证借过来。
export function imageRoute(st) {
  if (!st.SETUP) return null;
  const ui = { ...st.ui, conn:{ ...st.ui?.conn, checkLead:'claude', checkAgent:'codex' } };
  const r = checkRoute({...st, ui});
  return r.key === 'claude' && r.via === 'cli' && r.agent === 'codex' ? r : null;
}
export function diagnosis(st) {
  const setup = st.SETUP, lead = (st.ALL_LEADS || leadsOf(st)).some(l => l.online !== false && l.agent === 'claude' && l.dev === st.home &&
    (!l.place || l.place === 'plugin')) && canLead(st,'claude',st.home) && conn(st,'claude')?.how?.includes('plugin');
  const node = setup ? nodeState(setup) === 'ok' : false;
  const cli = setup?.codex?.found && codexState(setup) === 'ok';
  const codex = !!cli && canTake(conn(st,'codex'));
  const plugin = !!setup?.claudePlugin?.installed;
  const r = imageRoute(st);
  const probe = text => routeOf(st, text, 'claude@'+st.home);
  const matches = kwList(IMAGE_WORDS).map(probe);
  const image = !!(lead && codex && matches.every(m => m.to === 'codex@'+st.home && m.r?.must && !m.fb));
  const checked = r?.check?.state === 'verified';
  const connected = mcpPresent(family(st,'codex'));
  return { node, claude: plugin, lead: !!lead, codex, image, verify: checked, route:r,
    hook: claudeState(setup) === 'ok', connected, cli: !!cli, paused: !!(st.paused?.all || st.paused?.dev?.[st.home]),
    managed: st.RULES.some(x=>x.id === IMAGE_ID),
    conflict: matches.some(m=>m.r && (m.to !== 'codex@'+st.home || !m.r.must || m.fb)),
    canLead: canLead(st,'claude',st.home) && !!conn(st,'claude')?.how?.includes('plugin') };
}
export function adviceFacts(st) {
  const d = diagnosis(st);
  return ['node-ready','claude-plugin','claude-lead','codex-connected','codex-login','image-routed','verified']
    .filter((_,i) => [d.node,d.claude,d.lead,d.connected,d.cli,d.image,d.verify][i]);
}

export function connectionInfo(st, id, slot = 'config') {
  const f = DESTS.includes(id) && family(st,id);
  if (!f) return null;
  if (slot !== 'config' && !(id === 'copilot' && slot === 'cli-mcp')) return null;
  const config = f.places.find(p => p.id === slot && p.kind !== 'manual');
  const acp = f.acp, online = conn(st,id), acpPlace = acpSetupPlace(f);
  const configured = !!config?.st?.configured;
  const seen = f.seen?.from === 'config' && !!f.seen?.at && f.seen.place === slot;
  const mayAdd = config && !configured && !config.st?.error && !config.st?.disabled &&
    (!config.st?.present || (config.st.ours && config.st.identity && config.st.old));
  const enabled = online?.on !== false;
  return { id:f.id, configured, seen: !!seen, added: !!f.added, enabled,
    canConnect: !!(enabled && (f.detected || f.added) && mayAdd),
    acpPlace, canAcp: !!(enabled && acpPlace && !acp?.enabled),
    canTest: !!(enabled && f.added && configured), testAcp: !!(enabled && acpPlace && acp?.enabled && acp.available),
    canReceive: canTake(online), hasMcp: !!config, detected: f.detected };
}

// 只授权本次预览中的一个位置。手动入口、同名服务、禁用状态都留给完整接入页。
export function connectRequest(st,id,place) {
  const mcp = place === 'config' || place === 'cli-mcp';
  const f = connectionInfo(st,id,mcp ? place : 'config');
  if (!f || !(mcp ? f.canConnect : isAcpPlace(place) && f.acpPlace === place && f.canAcp)) return null;
  return {agent:f.id, places:[place]};
}
export function validPreview(preview, body, live) {
  if (!body || !preview?.ok || preview.agent !== body.agent || (live && !preview.preview)) return false;
  const [place] = body.places;
  if (isAcpPlace(place)) return !preview.files?.length && preview.manual?.length === 1 && preview.manual[0]?.id === place;
  const rows = preview.files;
  return (place === 'config' || (place === 'cli-mcp' && body.agent === 'copilot')) && rows?.length === 1 && rows[0].place === place && !!rows[0].file && !rows[0].error && !preview.manual?.length;
}

export const verification = st => st.SETUP ? setupStatus(st) : null;
export function safeHistory(records) {
  if (!Array.isArray(records)) return [];
  return records.filter(r => r && INTENTS.includes(r.intent) && DESTS.concat('').includes(r.target) &&
    ['local','claude','minimax','magpie'].includes(r.source)).slice(-12)
    .map(({intent,target,source}) => ({intent,target,source}));
}

// 本机 CLI 单独使用的静态模板。禁止把上游的任意文本、密钥、协议或地址插到配置里。
export function grokModels(st) {
  const src=st.MP_GATEWAY;
  if (st.magpieReady === false || st.SRV?.integrations?.magpie?.enabled === false ||
      !Number.isInteger(src?.port) || src.port < 1 || src.port > 65535 || !Array.isArray(src.ids)) return [];
  return [...new Set(src.ids.filter(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,159}$/.test(id) &&
    !id.startsWith('group/') && !id.includes('..') && !id.includes('//') && !unsafeText(id)))];
}

// 限单个明确模型。分组可能替换提供方，不能沿用某一个模型的预览。
export function gatewayModels(st) {
  return grokModels(st).filter(id => /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:+-]*)+$/.test(id)
    && !id.split('/').some(part => /^(?:group|auto|default)(?:$|:)/i.test(part)));
}

export function grokTemplate(st, id) {
  if (!grokModels(st).includes(id)) return '';
  return ['[model.magpie_local]', 'name = "Magpie local"', `model = "${id}"`,
    `base_url = "http://127.0.0.1:${st.MP_GATEWAY.port}/v1"`, 'env_key = "MAGPIE_API_KEY"',
    'api_backend = "chat_completions"', 'max_retries = 0', 'supports_backend_search = false'].join('\n');
}
