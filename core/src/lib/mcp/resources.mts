import fs from 'node:fs';
import path from 'node:path';
import { pigeonDir, codexHome, loadSettings, readJson, leadsFromSettings, isPeer } from '../common.mjs';
import { relayIds } from '../relays.mjs';
import { buildLofts } from '../lofts.mjs';
import { agySessionsAsync } from '../agents.mjs';
import { matchingRules, hitLine } from '../hint.mjs';
import { smartDispatch } from '../smart-dispatch.mjs';
import { peerDevices } from '../remote.mjs';
import { isLeadOf, permission } from './client.mjs';
import { cliJson } from './cli.mjs';
import type { LoftCache } from '../lofts.mjs';
import type { DispatchCache } from '../smart-dispatch.mjs';
import type { HandlerOptions } from './schema.mjs';
import type { ClientIdentity, McpConnection, Session } from './client.mjs';

type ModelCache = { models?: { slug?: unknown; display_name?: unknown; supported_reasoning_levels?: (string | { effort?: string })[] }[] };
type RulesCache = DispatchCache & { texts?: Record<string, string> };

const promptTextFor = (dfile: RulesCache, id: string) => {
  if (id && dfile?.texts && typeof dfile.texts[`${id}@local`] === 'string') return dfile.texts[`${id}@local`];
  return typeof dfile?.text === 'string' ? dfile.text : '';
};

function readDispatchFile(): RulesCache {
  const d = readJson(path.join(pigeonDir(), 'dispatch.json'), {});
  return d && typeof d === 'object' ? d as RulesCache : {};
}

export function codexModelsCached() {
  const raw = readJson(path.join(codexHome(), 'models_cache.json'), null) as ModelCache | null;
  const list = Array.isArray(raw?.models) ? raw.models : [];
  return list
    .filter(m => m && m.slug)
    .map(m => ({
      slug: String(m.slug),
      name: String(m.display_name || m.slug),
      efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [])
        .map(x => (typeof x === 'string' ? x : x?.effort))
        .filter(Boolean),
    }));
}

export function createResources(who: ClientIdentity, session: Session, cliRunner: NonNullable<HandlerOptions['cliRunner']>,
  notify: NonNullable<HandlerOptions['notify']>, watchIntervalMs: number) {
  const subs: McpConnection['subs'] = new Set();
  let watchTimer: McpConnection['watchTimer'] = null;
  let lastDispatchSig: McpConnection['lastDispatchSig'] = '';
  const dispatchSig = () => {
    const f = path.join(pigeonDir(), 'dispatch.json');
    try {
      const st = fs.statSync(f);
      return `${f}:${st.mtimeMs}:${st.size}`;
    } catch {
      return `${f}:missing`;
    }
  };
  const startDispatchWatch = () => {
    if (watchTimer) return;
    lastDispatchSig = dispatchSig();
    watchTimer = setInterval(() => {
      if (!subs.has('pigeon://rules')) return;
      const sig = dispatchSig();
      if (sig !== lastDispatchSig) {
        lastDispatchSig = sig;
        notify({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'pigeon://rules' } });
      }
    }, Math.max(50, Number(watchIntervalMs) || 2000));
    if (typeof watchTimer.unref === 'function') watchTimer.unref();
  };
  const stopDispatchWatch = () => {
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  };
  const settingsRaw = async () => (await loadSettings()).raw || {};

  async function rulesData(prompt = '', full = false) {
    const raw = await settingsRaw();
    const dfile = readDispatchFile();
    const self = isLeadOf(raw, who) ? `${who.agent}@local` : '';
    const blocked = permission(raw, who) === 'no';
    const hits = prompt ? matchingRules(raw, dfile, prompt, self).map(h => ({
      id: h.r.id, when: h.r.when, to: h.none ? '' : h.r.to, ...(h.rest && { snoozed: h.rest.key }), mode: h.r.mode || 'suggest',
      hint: blocked ? '当前接入禁止外派。' : hitLine(h, { raw, text: prompt, mcp: true }),
    })) : [];
    const found = prompt && !blocked && !hits.length ? smartDispatch(raw, dfile, prompt, who.agent ? who.agent + '@local' : '') : null;
    const smart = found && { choices: found.choices.map(({ agent, limited, reason }) => ({ agent, limited, reason })) };
    if (prompt && !full) return { hits, ...(smart && { smart }) };
    const leads = leadsFromSettings(raw);
    return {
      leads,
      lead: leads.length ? { kind: 'agent', agent: leads[0].agent, loft: leads[0].loft } : { kind: 'you' },
      alive: Array.isArray(dfile.alive) ? dfile.alive : [],
      promptText: promptTextFor(dfile, who.agent),
      rules: Array.isArray(raw.dispatch?.rules) ? raw.dispatch.rules : [],
      hits,
      ...(smart && { smart }),
    };
  }

  async function loftsData({ refresh = false, limit = 15, signal }: { refresh?: boolean; limit?: number; signal?: AbortSignal } = {}) {
    const cap = Math.max(1, Math.min(100, Number(limit) || 15));
    let data: Partial<LoftCache> | null = null;
    let error = '';
    if (refresh) {
      const r = await cliRunner(['lofts', '--refresh', '--json', `--n=${cap}`], { client: session.activeClient, place: who.place, source: who.from || 'unknown', timeoutMs: 320000, signal });
      const parsed = cliJson(r.stdout);
      if (r.code !== 0 || !parsed || !Array.isArray(parsed.lofts)) {
        return { ok: false, error: parsed?.error || r.stdout.trim() || r.stderr.trim() || '刷新远程设备失败' };
      }
      data = parsed;
    } else {
      const { post } = await loadSettings();
      const agy = await agySessionsAsync(signal).catch(() => []);
      signal?.throwIfAborted();
      const saved = buildLofts({ relays: relayIds(post), agy });
      data = saved.lofts;
      error = saved.error || '';
    }
    const { raw } = await loadSettings(), peers = peerDevices(raw);
    const cached = new Map((data.lofts || []).filter(l => isPeer(l.id)).map(l => [l.id, l]));
    const lofts = [...(data.lofts || []).filter(l => !isPeer(l.id)), ...peers.map(d => ({
      ...cached.get(d.id), id: d.id, name: d.name, via: 'ssh', online: cached.get(d.id)?.online === true,
    }))];
    return {
      ok: true,
      updated: data.updated || 0,
      remoteUpdated: data.remoteUpdated || 0,
      ...(error ? { error } : {}),
      lofts: lofts.map(l => ({
        id: l.id,
        name: l.name,
        online: l.online !== false,
        ...(l.via === 'ssh' ? { via: l.via, agents: l.agents || [], checked: l.checked || 0 } : {}),
        projects: l.projects || [],
        totalSessions: (l.sessions || []).length,
        sessions: (l.sessions || []).slice(0, cap),
      })),
    };
  }
  return { subs, startDispatchWatch, stopDispatchWatch, settingsRaw, rulesData, loftsData };
}
