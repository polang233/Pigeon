// 处理手动检查和启动后的一次自动检查。不开下载、不跟随重定向，不把客户端版本或用户信息发给 GitHub。
import https from 'node:https';
import { readJson } from '../plugin/scripts/lib/common.mjs';
import { fileURLToPath } from 'node:url';

const plugin = readJson(fileURLToPath(new URL('../plugin/.claude-plugin/plugin.json', import.meta.url)), {})?.version || '';
export const version = { app: plugin, build: 'Windows x64', plugin, claudePlugin: '' };
const numeric = s => typeof s === 'string' && /^(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/.test(s)
  && s.split('.').every(n => BigInt(n) <= 18446744073709551615n);
const invalid = { ok: false, code: 'invalid' };
export function releaseInfo(raw, current) {
  if (raw?.draft !== false || raw?.prerelease !== false || typeof raw.tag_name !== 'string') return invalid;
  const latest = raw.tag_name.slice(1);
  const page = 'https://github.com/polang233/Pigeon/releases/tag/v' + latest;
  if (!numeric(latest) || raw.tag_name !== 'v' + latest ||
      ![page, page.replace('/Pigeon/', '/pigeon/')].includes(raw.html_url)) return invalid;
  const compare = numeric(current) && latest.split('.').map((n, i) => BigInt(n) - BigInt(current.split('.')[i])).find(Boolean);
  const status = compare === false ? 'unknown' : !compare ? 'current' : compare > 0n ? 'available' : 'ahead';
  const result = { ok: true, status, latestVersion: latest, releaseURL: page };
  if (typeof raw.body === 'string') {
    let bytes = 0, end = 0;
    for (const { segment } of new Intl.Segmenter().segment(raw.body)) {
      bytes += Buffer.byteLength(segment);
      if (bytes > 16 * 1024) break;
      end += segment.length;
    }
    result.notes = raw.body.slice(0, end);
  }
  return result;
}

function fetchRelease() {
  return new Promise(resolve => {
    const req = https.get('https://api.github.com/repos/polang233/Pigeon/releases/latest', {
      agent: false, signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Pigeon' },
    }, res => {
      const finish = result => { resolve(result); res.destroy(); };
      res.on('error', () => finish(invalid));
      res.on('aborted', () => resolve(invalid));
      if (res.statusCode === 429 || res.statusCode === 403) {
        const wait = Number(res.headers['retry-after']);
        return finish({ ok: false, code: 'rate_limited', retryAfter: Number.isSafeInteger(wait) && wait > 0 ? Math.min(wait, 86400) : 60 });
      }
      if (res.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')) return finish(invalid);
      let length = 0;
      const parts = [];
      res.on('data', chunk => {
        if ((length += chunk.length) > 262144) return finish(invalid);
        parts.push(chunk);
      });
      res.on('end', () => {
        try { resolve(releaseInfo(JSON.parse(Buffer.concat(parts)), version.app)); }
        catch { resolve(invalid); }
      });
    });
    req.on('error', () => resolve({ ok: false, code: 'unavailable' }));
  });
}
export function checker(fetch = fetchRelease, clock = () => performance.now()) {
  let busy = false, next = 0;
  return async () => {
    if (busy) return { ok: false, code: 'busy' };
    const left = next - clock();
    if (left > 0) return { ok: false, code: 'rate_limited', retryAfter: Math.ceil(left / 1000) };
    busy = true;
    next = clock() + 60000;
    try {
      const result = await fetch();
      if (result.code === 'rate_limited') next = clock() + 1000 * result.retryAfter;
      return result;
    } finally { busy = false; }
  };
}
