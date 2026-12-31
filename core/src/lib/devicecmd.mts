import { fileURLToPath } from 'node:url';
import { isBand, loadSettings, patchSettings, settingsFiles, withLock } from './common.mjs';
import { getNote } from './journal.mjs';
import { relayIds } from './relays.mjs';
import { matchDevice, readLofts, saveLofts } from './lofts.mjs';
import { t } from './i18n.mjs';
import { ACCEPT, Link, RemoteError, handshake, newPeerId, remoteCfg, localDevice, peerDevices, safeLabel, validHost, validPort } from './remote.mjs';
import { entryFile, writeEntry } from './remote-serve.mjs';

import type { ParsedArgs, PostSettings, RawSettings } from './common.mjs';
import type { Endpoint, Handshake, Peer, RemoteConfig, RemotePolicy } from './remote.mjs';

export type DeviceRequest = {
  action?: string; target?: string; host?: string; accept?: string; name?: unknown; port?: unknown; os?: unknown;
  band?: string; text?: string; to?: { loft?: string; agent?: string; session?: string };
  [key: string]: unknown;
};

const script = fileURLToPath(new URL('../pigeon.mjs', import.meta.url));
const bad: (error: string) => { ok: false; error: string } = error => ({ ok: false, error: t(error) });

function save(update: (current: RemoteConfig) => RemoteConfig) {
  return withLock(settingsFiles()[0] + '.remote', () => patchSettings(raw => {
    const current = remoteCfg(raw);
    raw.remote = update({ ...current, id: current.id || newPeerId() });
  }));
}

async function checkPeer(device: Endpoint, raw: RawSettings): Promise<Handshake> {
  const link = new Link(device);
  try { return await handshake(link, localDevice(raw), { expect: device.id }); }
  catch (e) { return { error: e instanceof RemoteError ? e.message : t('cli.remote.err.protocol', { name: device.name }) }; }
  finally { link.close(); }
}

function cachePeer(post: PostSettings, d: Peer, result: Handshake) {
  const { hello, error } = result;
  const peer = { id: d.id, name: d.name, via: 'ssh' as const, online: !error, os: hello?.os || (d.os === 'win' ? 'win' : 'mac'),
    agents: hello?.agents || [], projects: hello?.projects || [], sessions: [], checked: Date.now() };
  saveLofts({ relays: relayIds(post), peers: old => [...old.filter(p => p.id !== d.id), peer] });
}

async function manage(req: DeviceRequest) {
  const { raw, post } = await loadSettings(), cfg = remoteCfg(raw);
  const devices = peerDevices(raw);
  const term = typeof req.target === 'string' ? req.target.trim() : '';
  const device = ['check', 'remove'].includes(req.action!) && matchDevice(devices, term);
  if ((device as { error?: string } | null)?.error) return { ok: false, error: (device as { error: string }).error };
  switch (req.action) {
    case 'list': {
      const cached = readLofts().lofts;
      return { ok: true, self: localDevice(raw), accept: cfg.accept, devices: devices.map(d => {
        const row = cached.find(p => p.id === d.id);
        return { ...d, ...(row ? { checked: row.checked, online: row.online, agents: row.agents } : {}) };
      }) };
    }
    case 'receive': {
      if (!ACCEPT.includes(req.accept as RemotePolicy)) return bad('cli.remote.device.usage');
      // 同时启用和禁用时，入口与设置依次写入。入口保留以查询此前派来的任务。
      return withLock(entryFile(), async () => {
        writeEntry(script);
        const result = await save(r => ({ ...r, accept: req.accept as RemotePolicy, ...(typeof req.name === 'string' && req.name.trim() ? { name: safeLabel(req.name) } : {}) }));
        return result.ok ? { ok: true, self: localDevice((await loadSettings()).raw), accept: req.accept } : result;
      });
    }
    case 'add': {
      const host = typeof req.host === 'string' ? req.host.trim() : '';
      if (!validHost(host) || !validPort(req.port) || !['unix', 'win'].includes(req.os as string || 'unix')) return bad('cli.remote.err.host');
      const endpoint = { host, name: safeLabel(req.name) || host, os: req.os as Peer['os'] || 'unix', ...(req.port ? { port: Number(req.port) } : {}) };
      const own = cfg.id ? { ok: true } : await save(r => r);
      if (!own.ok) return own;
      const result = await checkPeer(endpoint, (await loadSettings()).raw);
      if (!result.hello) return { ok: false, error: result.error };
      const added = { ...endpoint, id: result.hello.id, name: safeLabel(req.name) || result.hello.name || result.hello.id };
      const saved = await save(r => ({ ...r, devices: [...r.devices.filter(d => d.id !== added.id), added] }));
      if (!saved.ok) return saved;
      cachePeer(post, added, result);
      return { ok: true, device: added, connected: !result.error, hello: result.hello, ...(result.error ? { error: result.error } : {}) };
    }
    case 'check': {
      if (!device) return bad('cli.remote.device.missing');
      const result = await checkPeer(device as Peer, raw);
      cachePeer(post, device as Peer, result);
      return { ok: !result.error, device, connected: !result.error, ...result };
    }
    case 'remove': {
      if (!device) return bad('cli.remote.device.missing');
      const result = await save(r => ({ ...r, devices: r.devices.filter(d => d.id !== device.id) }));
      if (result.ok) saveLofts({ relays: relayIds(post), peers: old => old.filter(p => p.id !== device.id) });
      return result;
    }
    default:
      return bad('cli.remote.device.usage');
  }
}

export async function deviceCmd(args: ParsedArgs, req: DeviceRequest | null = null) {
  if (args.help || args.h) { console.log(t('cli.remote.device.usage')); return 0; }
  const [action = 'list', target] = args._;
  let result: { ok: boolean; error?: string };
  try {
    result = await manage(req || { action, target, host: target, accept: target, name: args.name, port: args.port, os: args.os });
  } catch { result = bad('cli.remote.device.failed'); }
  if (args.json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(JSON.stringify(result, null, 2));
  else console.error(result.error);
  return result.ok ? 0 : 1;
}

async function inputObject(): Promise<DeviceRequest> {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      if ((size += chunk.length) > (2 << 20)) return {};
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as DeviceRequest;
  } catch {}
  return {};
}

// 界面把任务和选项一起从标准输入送来，不用命令行参数传正文或标题。
export async function remoteSendCmd() {
  const req = await inputObject();
  const { newCmd } = await import('./post.mjs');
  const { raw } = await loadSettings();
  if (!peerDevices(raw).some(d => d.id === req.to?.loft) || typeof req.to!.agent !== 'string' || !req.to!.agent || req.to!.session) {
    console.log(JSON.stringify({ ...bad('cli.remote.device.missing'), band: '' }));
    return 1;
  }
  const keys = ['title', 'project', 'model', 'effort', 'reason', 'sandbox', 'reply-to', 'parent-id'];
  const options = Object.fromEntries(keys.filter(k => typeof req[k] === 'string').map(k => [k, req[k]]));
  return newCmd({ ...options, _: [typeof req.text === 'string' ? req.text : ''], json: true, agent: req.to!.agent, loft: req.to!.loft });
}

export async function deviceAPI() {
  const req = await inputObject();
  if (['status', 'fetch'].includes(req.action!)) {
    const { readCmd, fetchCmd } = await import('./post.mjs');
    if (!isBand(req.band) || getNote(req.band!)?.via !== 'ssh') {
      console.log(JSON.stringify(bad('cli.remote.device.band')));
      return 1;
    }
    return (req.action === 'fetch' ? fetchCmd : readCmd)({ _: [req.band!], json: true as const });
  }
  return deviceCmd({ _: [], json: true }, req);
}
