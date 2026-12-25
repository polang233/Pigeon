import path from 'node:path';
import os from 'node:os';
import { readJson } from '../plugin/scripts/lib/common.mjs';

const routes = { hello: '/api/hello', quotas: '/v1/magpie/quotas?kept=1', models: '/v1/models' };
const mask = '‹账号›';
const strings = s => /@|\b(?:bearer\s+|sk-[\w-]+|(?:api[_-]?key|token|password|authorization|cookie|secret)\s*[:=])/iu.test(s) ? mask : s;
function pick(item, keys) {
  const result = {};
  for (const k of keys.split(' ')) {
    const v = item?.[k];
    if (typeof v === 'string') result[k] = v && ({ error: 'unavailable', from: 'remote', text: '…' }[k] || strings(v));
    else if (v === null || typeof v === 'boolean' || typeof v === 'number') result[k] = v;
    else if (k === 'reasoning_levels' && Array.isArray(v) && v.every(s => typeof s === 'string')) result[k] = v.map(strings);
  }
  return result;
}
const rows = v => Array.isArray(v) ? v : [];
export function slim(route, raw) {
  if (route === 'hello') return pick(raw, 'name version');
  if (route === 'models') return { data: rows(raw?.data).map(v => pick(v, 'id context_window reasoning_levels')) };
  return { data: rows(raw?.data).map(v => ({
    ...pick(v, 'provider name kind plan balance error readAt asOf last lastServedAt from'),
    windows: rows(v?.windows).map(w => pick(w, 'name used remaining resetsAt display text lane unlimited pool')),
  })) };
}
export function magpiePort() {
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const valid = v => ['string', 'number'].includes(typeof v) && /^\d+$/.test(v) && +v > 0 && +v < 65536 && +v;
  return valid(process.env.MAGPIE_PORT) || valid(readJson(path.join(config, 'magpie/settings.json'), {})?.port) || 3425;
}
export async function magpie(route, endpoint = magpiePort()) {
  if (!Object.hasOwn(routes, route)) throw Error();
  const response = await fetch('http://127.0.0.1:' + endpoint + routes[route], {
    redirect: 'error', signal: AbortSignal.timeout(3000), credentials: 'omit',
  });
  if (response.status !== 200) throw Error();
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 2 ** 20) throw Error();
    parts.push(chunk);
  }
  return slim(route, JSON.parse(Buffer.concat(parts).toString()));
}
