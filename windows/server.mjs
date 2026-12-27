// Windows WebView2 和本机插件共用的回环服务。HTTP 永远不接受程序路径或任意命令。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { isEntryScript, isPeer, settingsFiles, readJson, ensureDataDir, leadsFromSettings, writeJsonAtomic, withLock, pigeonDir, runsDir, codexBin, port } from '../plugin/scripts/lib/common.mjs';
import { leadKeysOf, matchingRules } from '../plugin/scripts/lib/hint.mjs';
import { advice } from './advice.mjs';
import { agyUsage } from './agy.mjs';
import { checker, version } from './release.mjs';
import { boundSession, resumeEnabled } from '../plugin/scripts/lib/acp-resume.mjs';
import { acpRoute, isAcp } from '../plugin/scripts/lib/acp-agents.mjs';
import { detect, list, plan, add, remove, probe, placeStatus } from '../plugin/scripts/lib/connect.mjs';
import { CATALOG } from '../plugin/scripts/lib/catalog.mjs';
import { loginFromHost } from '../plugin/scripts/lib/claude.mjs';
import { claudeBinding } from '../plugin/scripts/lib/claude-resume.mjs';
import { readRun } from '../plugin/scripts/lib/run-read.mjs';
import { maskSecrets } from '../plugin/scripts/lib/secrets.mjs';
import { pickLang } from '../plugin/scripts/lib/i18n.mjs';
import { cleanFailure } from '../plugin/scripts/lib/failure.mjs';
import { getNote, recent } from '../plugin/scripts/lib/journal.mjs';
import { channelOrigin } from '../plugin/scripts/lib/origin.mjs';
import { hasOrder, isBandId, isRunId, readRunMeta } from '../plugin/scripts/lib/proc.mjs';
import { readTaskReview, saveUserReview } from '../plugin/scripts/lib/task-review.mjs';
import { storageSnapshot } from '../plugin/scripts/lib/storage.mjs';
import { magpie, magpiePort } from './magpie.mjs';
import { t } from '../plugin/scripts/lib/i18n.mjs';
import { smartCache, smartDispatch } from '../plugin/scripts/lib/smart-dispatch.mjs';
import { PROTOCOL } from '../plugin/scripts/lib/remote.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
// 冷启动在读取设置之前就能跳过本机不支持的接口。
const capabilities = Object.freeze({
  projectChannels: true, versionCheck: true, opencodeResume: true,
  notch: false, codexHooks: false, remote: false, shortcuts: false, notifications: false, dataReset: false,
  storageMove: false, imageTrial: false, openGrok: false, agentWindow: false, agyQuota: true, outputActions: false,
  autostart: false, legacyMcp: false, usage: false, codexModels: false, agentModels: true, localPet: false,
});
const site = fs.realpathSync(path.join(root, 'web'));
const cli = path.join(root, 'plugin/scripts/pigeon.mjs');
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const settings = () => {
  const f = settingsFiles()[0];
  const raw = fs.existsSync(f) ? readJson(f, null) : {};
  if (!object(raw)) fail(409, '设置文件损坏，未写入');
  return raw;
};
function fail(status, message = '无效请求') { throw Object.assign(new Error(message), { status }); }
function merge(target, patch, depth = 0) {
  if (depth > 24) fail(400);
  for (const [k, v] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(k)) fail(400);
    if (v === null) delete target[k];
    else if (object(v)) target[k] = merge(object(target[k]) ? target[k] : {}, v, depth + 1);
    else target[k] = v;
  }
  return target;
}
async function save(patch) {
  const file = settingsFiles()[0];
  if (Object.hasOwn(patch, 'storage') && (!object(patch.storage) || Object.hasOwn(patch.storage, 'dataDir'))) fail(409, '请使用数据迁移命令');
  return withLock(file, async () => {
    const next = merge(settings(), patch);
    writeJsonAtomic(file, next);
    return next;
  });
}

function run(args, input = '', sendId = '') {
  const env = { ...process.env, PIGEON_CHANGE_BY: 'app' };
  for (const k of Object.keys(env)) if (k.startsWith('PIGEON_FROM_')) delete env[k];
  delete env.PIGEON_SEND_ID;
  delete env.PIGEON_VIA_MCP;
  env.PIGEON_FROM_AGENT = 'you';
  if (sendId) env.PIGEON_SEND_ID = sendId;
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [cli, ...args, '--json'], {
      env, windowsHide: true, cwd: os.homedir(), timeout: args[0] === '_remote-run' ? 630000 : sendId ? 300000 : 60000, maxBuffer: 8 << 20,
    }, (err, out) => {
      try { resolve(JSON.parse(out.trim().split('\n').at(-1))); }
      catch { reject(Object.assign(Error(err?.killed ? '命令超时，结果未知' : '命令没有返回结果'), { status: 502 })); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.gif': 'image/gif' };
async function staticFile(url, res) {
  const file = url === '/' ? 'index.html' : url.slice(1);
  if (!/^[\w./-]+$/.test(file) || /(^|\/)\.|^(test|art\/local)(\/|$)/i.test(file)) fail(404);
  const mime = types[path.extname(file)];
  if (!mime) fail(404);
  const real = await fs.promises.realpath(path.join(site, file)).catch(() => fail(404));
  if (!real.startsWith(site + path.sep)) fail(403);
  const bytes = await fs.promises.readFile(real);
  res.writeHead(200, { 'content-type': mime });
  res.end(bytes);
}
async function body(req, raw = false) {
  if (!raw && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415);
  const chunks = [];
  let size = 0;
  for await (const part of req) {
    if ((size += part.length) > (raw ? 4096 : 2 << 20)) fail(413);
    chunks.push(part);
  }
  if (raw) return Buffer.concat(chunks);
  let data;
  try { data = JSON.parse(Buffer.concat(chunks)); } catch { fail(400); }
  if (!object(data)) fail(400);
  return data;
}
// 选择目录不会启动任务。发出前再检查一次，拒绝网络共享、设备路径、根目录和已消失的项目。
function projectDir(value) {
  const local = p => typeof p === 'string' && path.isAbsolute(p) && !/^[/\\]{2}/.test(p)
    && !/[\x00-\x1f]/.test(p) && !/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(p)
    && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(p)) && path.parse(p).root !== path.resolve(p);
  if (!local(value)) fail(400, '请选择本机的项目文件夹');
  try {
    const real = fs.realpathSync(value);
    if (local(real) && fs.statSync(real).isDirectory()) return real;
  } catch {}
  fail(400, '项目文件夹不存在或无法读取');
}

// 对话频道派的活带上频道所属的对话，只供归类。交给插件前先核对格式，见 plugin/scripts/lib/origin.mjs
function sendOrigin(value) {
  if (value == null) return null;
  const origin = object(value) && Object.keys(value).every(k => ['loft', 'agent', 'session', 'root'].includes(k)) && channelOrigin(value);
  if (!origin) fail(400, '频道的对话编号格式不对');
  return origin;
}
function sendArgs(data) {
  if (data.retry_of) {
    if (!isBandId(data.retry_of)) fail(400);
    return ['resend', data.retry_of];
  }
  const { to, text } = data;
  if (data.from !== undefined || data.project !== undefined) fail(400);
  if (!object(to) || typeof text !== 'string' || !text.trim() || to.loft !== 'local' ||
      !(isAcp(to.agent) || ['codex', 'deepseek', 'antigravity', 'minimax', 'claude'].includes(to.agent))) fail(501, '此版本只支持本机单轮收件');
  if (to.session != null && typeof to.session !== 'string') fail(400);
  if ((isAcp(to.agent) || to.agent === 'claude') && (data.model || data.effort)) fail(400);
  // Claude Code 的只读、可改两档，要带目录。可改由用户在收件人旁边选，默认只读
  const sandbox = data.sandbox == null ? [] : ['--sandbox=' + data.sandbox];
  if (sandbox.length && (to.agent !== 'claude' || !['read-only', 'workspace-write'].includes(data.sandbox) || (!to.session && data.cwd == null))) fail(400);
  if (to.session && to.agent === 'claude') {
    if (to.acpResume !== true || !isBandId(to.session) || data.cwd !== undefined || data.channel !== undefined) fail(400);
    if (!claudeBinding(to.session, { agent: 'you', loft: 'local' })) fail(409, '原任务不允许续聊，请检查接入和项目目录');
    return ['send', '--agent=claude', '--to=' + to.session, ...sandbox, '--stdin'];
  }
  if (to.session) {
    if (to.agent !== 'opencode' || to.acpResume !== true || !isBandId(to.session) || data.cwd !== undefined || data.channel !== undefined) fail(400);
    const raw = settings(), original = getNote(to.session);
    const from = { agent: 'you', loft: 'local' };
    if (!resumeEnabled(raw) || original?.from?.agent !== from.agent || original.from.loft !== from.loft ||
        !boundSession(raw, acpRoute(raw, 'opencode').profile, to.session, from, original.to?.cwd)) {
      fail(409, '原任务不允许续聊，请检查接入、项目和频道续聊开关');
    }
    return ['send', '--agent=opencode', '--to=' + to.session, '--stdin'];
  }
  if (to.acpResume != null) fail(400);
  const args = ['new', '--loft=local', '--stdin', '--agent=' + to.agent];
  if (data.cwd != null) args.push('--cwd=' + projectDir(data.cwd), ...sandbox);
  for (const key of ['title', 'channel', 'model', 'effort']) if (typeof data[key] === 'string' && data[key]) args.push('--' + key + '=' + data[key]);
  return args;
}
function lofts() {
  const value = readJson(path.join(pigeonDir(), 'lofts.json'), {});
  const saved = Array.isArray(value?.lofts) ? value.lofts : [];
  const here = saved.find(l => l?.id === 'local');
  const peers = saved.filter(l => isPeer(l?.id));
  return { version: 1, platform: 'windows', capabilities, updated: value?.updated || 0, lofts: [{ sessions: [], projects: [], ...here,
    id: 'local', name: os.hostname(), online: true, os: 'win' }, ...peers] };
}
const claudePlugin = (family => ({ family, place: family.places.find(p => p.id === 'plugin') }))(CATALOG.find(f => f.id === 'claude'));
// Claude Code 从这个目录加插件。用户名带空格时写成 ~/ 开头，免得命令被空格断开
export function marketplacePath(dir = path.resolve(root), home = os.homedir()) {
  if (!fs.existsSync(path.join(dir, '.claude-plugin/marketplace.json'))) return '';
  const rest = path.relative(home, dir);
  return /\s/.test(dir) && rest && !rest.startsWith('..') && !path.isAbsolute(rest) && !/\s/.test(rest)
    ? '~/' + rest.split(path.sep).join('/') : dir;
}
function detected() {
  return Object.fromEntries(CATALOG.map(f => {
    const { found, why } = detect(f);
    return [f.id, { installed: found, running: false, detail: why.join('、') }];
  }));
}
// 应用重启后只恢复回信摘要。原始任务正文、内部 ACP 绑定和端点身份凭据不进入列表。
function answerPreview(band) {
  if (!isBandId(band)) return '';
  const dir = path.join(pigeonDir(), 'answers'), file = path.join(dir, band + '.md');
  let fd;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return '';
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.nlink !== 1) return '';
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const current = fs.fstatSync(fd);
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino) return '';
    const buf = Buffer.alloc(2048);
    const data = buf.toString('utf8', 0, fs.readSync(fd, buf));
    return Array.from(maskSecrets(data).text.trim()).slice(0, 160).join('');
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function publicNote({ track, failure, review, ...note }) {
  if (note.state === 'failed') note.failure = cleanFailure(failure) || { code: 'unknown' };
  if (note.state === 'lost') delete note.retryable;
  if (note.to?.acpResume && (note.from?.agent !== 'you' || note.from.loft !== 'local'))
    note.to = { ...note.to, acpResume:false };
  return note;
}
function publicRun({ failure, review, ...run }) {
  return { ...run, ...(run.status === 'failed' && { failure: cleanFailure(failure) }) };
}
function runs() {
  let names = [];
  try { names = fs.readdirSync(runsDir()); } catch {}
  return names.filter(n => n.endsWith('.meta.json')).map(n => readRunMeta(n.slice(0, -10))).filter(Boolean)
    .map(r => ({ ...publicRun(r), retryable: hasOrder(r.id), review: readTaskReview(r.id, r.review) }))
    .sort((a, b) => b.updated - a.updated).slice(0, 100);
}

export async function start(number = port(), notify = () => {}) {
  const snoozeUIToken = randomUUID();
  let dispatch = {};
  const checkRelease = checker();
  let consulting = false, claudeHook = false;
  const streams = new Set(), queue = new Map(), pending = new Map(), grants = new Map();
  const items = () => Array.from(queue.values(), q => q.item);
  const event = data => 'data: ' + JSON.stringify({ ts: Date.now(), ...data }) + '\n\n';
  function broadcast(data) {
    const line = event(data);
    for (const r of streams) if (!r.write(line)) r.destroy();
    if (data.type === 'queue') notify('queue ' + data.items.length);
  }
  const changed = () => broadcast({ type: 'queue', items: items() });
  function ask(data, res) {
    const { send_id, ...request } = data;
    if (!['cross', 'split', 'relay', 'edit'].includes(data.kind) || typeof data.text !== 'string' ||
        !Number.isSafeInteger(data.chars) || data.chars < 0 || queue.size >= 64) return { action: 'block' };
    if (data.band && items().some(q => q.band === data.band)) return { action: 'block' };
    const created = Date.now(), id = 'q-' + randomUUID();
    const timeout = Math.min(600, Math.max(1, Number(data.timeoutSec) || 90)) * 1000;
    const item = { ...request, id, created, deadline: created + timeout };
    const length = Array.from(item.text).length;
    if (length > 100000) return { action: 'block' };
    item.chars = Math.max(length, item.chars);
    return new Promise(resolve => {
      const finish = action => {
        if (!queue.delete(id)) return;
        clearTimeout(timer);
        changed();
        resolve({ action });
      };
      const timer = setTimeout(() => finish('timeout'), timeout);
      queue.set(id, { item, finish, truncated: item.chars !== length });
      res.once('close', () => finish('block'));
      pending.get(send_id)?.({ ok: true, band: data.band, state: 'asking' });
      changed();
    });
  }
  async function route(method, url, data, res) {
    const key = method + ' ' + url;
    let match;
    switch (key) {
      case 'GET /events':
        res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
        streams.add(res);
        res.once('close', () => streams.delete(res));
        res.write(event({ type: 'detect', agents: detected() }));
        return;
      case 'GET /api/lofts': return lofts();
      case 'GET /api/lang': {
        const setting = settings().language || 'system';
        const languages = process.env.PIGEON_SYSTEM_LANGS?.split(',') || [Intl.DateTimeFormat().resolvedOptions().locale];
        return { setting, system: pickLang('system', languages), lang: pickLang(setting, languages) };
      }
      case 'GET /api/version': return version;
      case 'GET /api/remote/ready': return run(['_remote-ready']);
      case 'POST /api/remote/device': return run(['_device'], JSON.stringify(data));
      case 'POST /api/remote/run': {
        if (data.v !== PROTOCOL || !isBandId(data.band) || !isPeer(data.receiver)) fail(400);
        // 应用持有这个进程；SSH 会话结束时，已交给应用的任务照常运行。
        void run(['_remote-run'], JSON.stringify(data)).catch(() => {});
        res.statusCode = 202;
        return { ok: true };
      }
      case 'POST /api/version/check':
        if (Object.keys(data).length) fail(400);
        return checkRelease();
      case 'POST /api/projects/validate': return { path: projectDir(data.path) };
      case 'POST /api/lofts/local':
        broadcast({ type: 'lofts', lofts: lofts() });
        broadcast({ type: 'agents' });
        return { ok: true };
      case 'PUT /api/dispatch': {
        const { text, texts, alive, quota, low } = data;
        if (typeof text !== 'string' || !Array.isArray(alive) || !alive.every(s => typeof s === 'string')) fail(400);
        const raw = settings();
        const value = { text, texts, alive, quota, low, updated: Date.now(), leads: leadsFromSettings(raw), lead: raw.lead };
        const file = path.join(ensureDataDir(pigeonDir()), 'dispatch.json');
        await withLock(file, () => writeJsonAtomic(file, value));
        dispatch = value;
        return { ok: true };
      }
      case 'POST /api/dispatch/suggest': {
        const raw = settings();
        const leads = leadKeysOf(raw);
        const self = data.from ? (leads.includes(data.from) ? data.from : '') : leads.length === 1 ? leads[0] : '';
        const hit = matchingRules(raw, dispatch, data.text, self)[0];
        const suggested = hit?.none ? '' : hit?.r.to || '';
        const target = hit?.rest?.key;
        const kind = !hit ? 'lead' : hit.rest ? (data.to === target ? 'rule' : hit.none || data.to === suggested ? 'snooze' : 'override')
          : suggested !== data.to ? 'override' : hit.fallback ? 'quota' : 'rule';
        const cross = suggested && suggested !== self && !suggested.endsWith('@local') && raw.post?.confirmRemote !== false;
        const smart = !hit && !data.to && smartDispatch(raw, smartCache(), data.text, data.from || self);
        return { rule: hit?.r.id || '', suggested, fb: !!hit?.fallback, ask: !!suggested && suggested !== self && !!(hit.r.ask || cross), ...(target ? { snoozed: target } : {}), ...(data.to ? { kind: data.from === 'you' && kind === 'override' ? 'lead' : kind } : {}), ...(smart && { smart }) };
      }
      case 'POST /api/assistant/advice': {
        if (!data.length) fail(400);
        if (consulting) { res.statusCode = 409; return { ok:false, code:'busy' }; }
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        consulting = true;
        try {
          const reply = await advice(data, server.address().port, controller.signal);
          if (!reply.ok) {
            const status = { disabled:403, secret:400, invalid:400, unavailable:503, busy:409, failed:502, timeout:504 };
            const known = Object.hasOwn(status, reply.code);
            res.statusCode = known ? status[reply.code] : 502;
            return { ok:false, code:known ? reply.code : 'failed' };
          }
          return reply;
        } finally { consulting = false; }
      }
      case 'GET /api/detect': return detected();
      case 'POST /api/detect': {
        const agents = detected();
        broadcast({ type: 'detect', agents });
        return agents;
      }
      case 'GET /api/settings': return settings();
      case 'POST /api/pause':
      case 'PATCH /api/settings': {
        if (method === 'POST') {
          if (typeof data.on !== 'boolean' || (data.loft && data.loft !== 'local')) fail(400);
          data = { paused: data.loft ? { lofts: { local: data.on } } : { all: data.on } };
        }
        const next = await save(data);
        broadcast({ type: 'settings', settings: next });
        return next;
      }
      case 'POST /ev':
        // Claude Code 插件的 hook 只用来确认已经连上，不转发内容
        if (['SessionStart', 'UserPromptSubmit'].includes(data.hook_event_name) && data.source !== 'codex' && !claudeHook) {
          claudeHook = true;
          broadcast({ type: 'hook', payload: { hook_event_name: data.hook_event_name } });
        }
        if (['PigeonNote', 'PigeonRun'].includes(data.hook_event_name)) broadcast({ type: 'hook', payload: data.hook_event_name === 'PigeonNote' ? publicNote(data) : publicRun(data) });
        if (data.hook_event_name === 'PigeonReview') {
          const id = data.id;
          const row = isBandId(id) ? getNote(id) : isRunId(id) ? readRunMeta(id) : null;
          const review = readTaskReview(id, row?.review);
          if (review) broadcast({ type: 'taskReview', result: { ok: true, id, review } });
        }
        res.writeHead(204).end();
        return;
      case 'GET /api/queue': return { items: items() };
      case 'POST /api/ask': return ask(data, res);
      case 'GET /api/notes': return { notes: recent(100).filter(n => isBandId(n.band)).map(n => ({
        ...publicNote(n), ...(n.state !== 'lost' && hasOrder(n.band) && { retryable: true }),
        review: readTaskReview(n.band, n.review),
        ...(n.state === 'home' && !n.answer_preview ? { answer_preview:answerPreview(n.band) } : {}),
      })) };
      case 'GET /api/runs': return { runs: runs() };
      case 'GET /api/agents': return list({ doMigrate: false });
      case 'GET /api/agents/models': return run(['models', 'antigravity']);
      case 'POST /api/antigravity/usage':
        if (Object.keys(data).length) fail(400);
        return agyUsage();
      case 'GET /api/storage': return storageSnapshot(settings());
      case 'GET /api/setup': return { version, platform: 'windows',
        capabilities,
        node: { ok: true, version: process.version, path: process.execPath, zstd: true },
        claudePlugin: { installed: placeStatus(claudePlugin.family, claudePlugin.place).installed === true, hookReceived: claudeHook },
        marketplacePath: marketplacePath(), marketplaceTransient: false, pigeonScript: cli,
        codex: { found: !!codexBin() }, checked: Object.entries(settings().agents || {}).flatMap(([lead, a]) => a?.lastVerified ? [{ lead, ...a.lastVerified }] : []), magpiePort: magpiePort() };
      case 'GET /api/changes': return run(['changes', 'list']);
      case 'POST /api/send': {
        const peer = isPeer(data.to?.loft) && !data.retry_of;
        const args = peer ? ['_remote-send'] : sendArgs(data), id = randomUUID(), origin = data.retry_of ? null : sendOrigin(data.origin);
        // “这次照派”和频道所属的对话只授予这一次本机发送命令。
        const agent = data.snoozeOk === true && (data.retry_of ? getNote(data.retry_of)?.to?.agent : data.to?.agent);
        if (origin || agent) grants.set(id, { ...(origin ? { origin } : {}), ...(agent ? { snooze_agent: agent } : {}) });
        const waiting = new Promise(resolve => pending.set(id, resolve));
        try { return await Promise.race([waiting, run(args, peer ? JSON.stringify(data) : data.retry_of ? '' : data.text, id)]); }
        finally { pending.delete(id); grants.delete(id); }
      }
      // 发送命令凭一次性的发送号来取，取过就没有了
      case 'POST /api/send/origin': {
        const grant = grants.get(data.send_id);
        if (!grant) fail(404);
        grants.delete(data.send_id);
        return grant;
      }
    }
    if (method === 'POST' && (match = url.match(/^\/api\/queue\/(q-[a-f0-9-]+)$/))) {
      const q = queue.get(match[1]);
      if (!q) fail(404);
      if (!['release', 'release_masked', 'block'].includes(data.action)) fail(400);
      if (data.action !== 'block' && (q.truncated || Date.now() >= q.item.deadline)) fail(409, '正文不全或已超时，不能放行');
      q.finish(data.action);
      return { ok: true, action: data.action };
    }
    if (method === 'GET' && (match = url.match(/^\/api\/notes\/(b-[a-f0-9]{10})$/))) return run(['read', match[1], '--passive']);
    if (method === 'POST' && (match = url.match(/^\/api\/notes\/(b-[a-f0-9]{10})\/stop$/))) {
      const result = await run(['stop', match[1]]);
      for (const q of queue.values()) if (q.item.band === match[1]) q.finish('block');
      return result;
    }
    if (method === 'POST' && (match = url.match(/^\/api\/tasks\/([^/]+)\/review$/))) {
      const { status, result } = await saveUserReview(match[1], data.accepted);
      res.statusCode = status;
      if (result.ok) broadcast({ type: 'taskReview', result });
      return result;
    }
    if (method === 'GET' && (match = url.match(/^\/api\/magpie\/(hello|models|quotas)$/))) {
      const enabled = () => settings().integrations?.magpie?.enabled !== false;
      if (!enabled()) fail(403);
      const endpoint = magpiePort();
      if (endpoint === server.address().port) fail(502);
      const result = await magpie(match[1], endpoint).catch(() => fail(502, 'Magpie 暂时无法连接'));
      if (!enabled() || endpoint !== magpiePort()) fail(403);
      return match[1] === 'models' ? { ...result, localPort: endpoint } : result;
    }
    if (method === 'POST' && (match = url.match(/^\/api\/agents\/(plan|add|remove|test)$/))) {
      const { agent, places, name, send, read, preview } = data;
      if (typeof agent !== 'string' || (places != null && (!Array.isArray(places) || !places.every(p => typeof p === 'string')))) fail(400);
      const opts = { places, name, send, read, preview, by: 'app' };
      if (match[1] === 'plan') return plan(agent, opts);
      if (match[1] === 'test') {
        if (agent === 'copilot' && places?.length &&
            (places.length !== 1 || !['config', 'cli-mcp', 'acp'].includes(places[0]))) fail(400);
        const result = await probe(agent, places?.[0]);
        if (!result.ok && agent === 'copilot' && places?.[0] === 'cli-mcp') res.statusCode = 409;
        return result;
      }
      const result = await (match[1] === 'add' ? add : remove)(agent, opts);
      broadcast({ type: 'agents' });
      return result;
    }
    if (method === 'GET' && (match = url.match(/^\/api\/runs\/(pg-[a-z0-9]{6,24})\/full$/))) {
      const result = readRun(match[1]);
      if (!result) fail(404);
      return { ...result, brief: result.body, last: result.answer };
    }
    if (method === 'POST' && (match = url.match(/^\/api\/runs\/(pg-[a-z0-9]{6,24})\/(stop|resend)$/))) {
      if (match[2] === 'resend') {
        const id = data.snoozeOk === true ? randomUUID() : '';
        // 真正干活的是命令放到后台的那个进程，回来得比它晚，所以留一分钟等它来取
        if (id) { grants.set(id, { snooze_agent: 'codex' }); setTimeout(() => grants.delete(id), 60_000).unref(); }
        return run(['resend', match[1], '--background'], '', ...(id ? [id] : []));
      }
      for (const q of queue.values()) if (q.item.band === match[1]) q.finish('block');
      return run(['stop', match[1]]);
    }
    if (method === 'GET' && (match = url.match(/^\/api\/trail\/(b-[a-f0-9]{10}|pg-[a-z0-9]{6,24})$/)))
      return run(['trail', match[1]]);
    if (method === 'GET' && (match = url.match(/^\/api\/changes\/(\d{8}-\d{6}-[a-f0-9]{6})$/)))
      return run(['changes', 'show', match[1]]);
    if (method === 'POST' && (match = url.match(/^\/api\/changes\/(\d{8}-\d{6}-[a-f0-9]{6})\/restore$/))) {
      const restored = await run(['changes', 'restore', match[1], ...(data.force === true ? ['--force'] : [])]);
      broadcast({ type: 'agents' });
      return restored;
    }
    if (method === 'GET' && !url.startsWith('/api/')) return staticFile(url, res);
    fail(501, 'Windows 版尚不支持此操作');
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const host = '127.0.0.1:' + server.address().port;
      const { origin, 'sec-fetch-site': site } = req.headers;
      if (req.headers.host !== host || (origin !== undefined && origin !== 'http://' + host) ||
          (site && !['none', 'same-origin'].includes(site))) fail(403);
      if (!['GET', 'POST', 'PATCH', 'PUT'].includes(req.method) || !req.url.startsWith('/')) fail(405);
      const url = req.url.split('?')[0];
      if (['/api/version/check', '/api/antigravity/usage'].includes(url) && req.method === 'POST' && origin !== 'http://' + host) fail(403);
      if (req.method === 'POST' && /^\/api\/tasks\/[^/]+\/review$/.test(url) && origin !== 'http://' + host) fail(403);
      // 顾问可能会把正文发送给模型。只接受本机页面发起的单次原始 JSON 请求。
      const consult = url === '/api/assistant/advice';
      if (consult) {
        if (origin !== 'http://' + host) fail(403);
        if (req.method !== 'POST') fail(405);
        if (req.url !== url || req.headers['content-encoding'] !== undefined ||
            !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) fail(400);
      }
      const data = req.method === 'GET' ? null : await body(req, consult);
      const snoozeEdit = req.method === 'PATCH' && url === '/api/settings' && Object.hasOwn(data, 'snooze');
      const snoozeSend = req.method === 'POST' && (url === '/api/send' || /^\/api\/runs\/[^/]+\/resend$/.test(url)) && data.snoozeOk === true;
      if ((snoozeEdit || snoozeSend) && (origin !== 'http://' + host || req.headers['x-pigeon-snooze'] !== snoozeUIToken))
        fail(403, t('cli.snooze.localOnly'));
      const result = await route(req.method, url, data, res);
      if (result !== undefined) {
        const json = JSON.stringify(result);
        res.writeHead(res.statusCode, { 'content-type': 'application/json' }).end(json);
      }
    } catch (e) {
      if (res.headersSent) return res.destroy();
      res.writeHead(e.status || 500, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: e.status ? e.message : '本机服务处理失败' }));
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(number, '127.0.0.1', resolve));
  process.env.PIGEON_PORT = String(server.address().port);
  const beat = setInterval(() => { for (const s of streams) if (!s.write(': ping\n\n')) s.destroy(); }, 15000);
  function close() {
    clearInterval(beat);
    for (const q of queue.values()) q.finish('block');
    for (const s of streams) s.end();
    server.close();
    server.closeAllConnections();
  }
  return { server, close, snoozeUIToken };
}

if (isEntryScript(import.meta.url)) {
  const host = await start(port(), line => console.log(line));
  if (process.argv.includes('--host')) console.log('snooze-ui ' + host.snoozeUIToken);
  console.log('ready ' + host.server.address().port);
  if (process.argv.includes('--host')) {
    const control = createInterface({ input: process.stdin });
    let login;
    control.on('line', async line => {
      if (line === 'cancel') login?.abort();
      if (line !== 'login' || login) return;
      login = new AbortController();
      const code = await loginFromHost(login.signal).catch(() => 24);
      console.log('login ' + (code === 20 ? 'ok' : code === 23 ? 'timeout' : 'failed'));
      login = null;
    });
    control.on('close', () => {
      login?.abort();
      host.close();
      if (!login) process.exit(0);
    });
    run(['_reap']).catch(() => {});
  }
}
