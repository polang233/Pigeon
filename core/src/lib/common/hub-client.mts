import http from 'node:http';

export const port = () => Number(process.env.PIGEON_PORT || 47321);

export type HubResponse<T = unknown> = { status: number | undefined; json: T | null };

/* ---------- 和应用通信 ---------- */
export function request<T = unknown>(method: string, p: string, body?: unknown, timeout = 600, extraHeaders: http.OutgoingHttpHeaders = {}): Promise<HubResponse<T> | null> {
  return new Promise(resolve => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const headers = { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...extraHeaders };
    const req = http.request({ host: '127.0.0.1', port: port(), path: p, method, timeout, headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('error', () => resolve(null));
      res.on('aborted', () => resolve(null));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode, json: JSON.parse(text) }); } catch { resolve({ status: res.statusCode, json: null }); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    if (data) req.write(data);
    req.end();
  });
}
export const emit = (name: string, ev: object) => request('POST', '/ev', { hook_event_name: name, ts: Date.now(), ...ev }, 500);
