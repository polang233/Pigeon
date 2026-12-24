// 拟音层（点击、翅膀、风声、落定），并和配乐混音。node promo/audio.mjs <out.wav> [配乐.wav]。
// 下面写的都是分镜时刻，和 film.js 一致；toOut 换成落在拍子上的成片时刻，卡点表在 beat.js。INTRO=click 时开头只有点击，不切音乐片段。
import fs from 'node:fs'; import { toOut as O, STOPS_OUT, IN, B } from './beat.js';
const R = 48000, D = 57, N = R * D, l = new Float32Array(N), r = new Float32Array(N), TAU = Math.PI * 2;
let seed = 11; const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647 * 2 - 1;
const add = (t, d, f, pan = 0) => { const s = Math.round(t * R), n = Math.round(d * R), a = Math.cos((pan + 1) * Math.PI / 4), b = Math.sin((pan + 1) * Math.PI / 4); for (let i = 0; i < n && s + i < N; i++) if (s + i >= 0) { const v = f(i / R); l[s + i] += v * a; r[s + i] += v * b; } };
const noise = (t, d, g, env, cut = .3, p = 0) => { let y = 0, z = 0, q = 0; add(t, d, x => { const c = typeof cut === 'function' ? cut(x / d) : cut; y += c * (rand() - y); q += c * (y - q); z += .02 * (q - z); return g * (q - z) * env(x / d, x); }, p); };
const click = (t, g = .3, p = 0) => { t = O(t); noise(t, .02, g * 2, (_, x) => Math.exp(-x * 420), .9, p); noise(t + .055, .02, g * 1.1, (_, x) => Math.exp(-x * 480), .8, p); };
const keyp = (t, g, p) => { t = O(t); noise(t, .05, g * 2.4, (_, x) => Math.exp(-x * 150), .35 + .2 * Math.abs(rand()), p); };
const thud = (t, g = .5) => { t = O(t); add(t, .22, x => g * Math.exp(-x * 24) * Math.sin(TAU * (64 * x + 2.2 * (1 - Math.exp(-x * 50))))); noise(t, .05, g * .8, (_, x) => Math.exp(-x * 90), .25); };
const whoosh = (t, d, g = .3, p = 0) => noise(O(t + d / 2) - d / 2, d, g, k => Math.sin(Math.PI * k) ** 2, k => .05 + .16 * Math.sin(Math.PI * k), p);
const flaps = (t, d, p = 0, g = 1) => { for (let x = 0; x < d; x += .3) { noise(O(t + x), .13, .4 * g, k => Math.sin(Math.PI * k) ** 1.5, .12, p); noise(O(t + x) + .15, .09, .22 * g, k => Math.sin(Math.PI * k), .16, p); } };
thud(7.6, .5); whoosh(7.5, .45, .35); whoosh(9.65, .75, .35); thud(10.38, .4); flaps(10.42, .6, 0, .7);
for (let t = 12.5, i = 0; t < 15.35; t += .07 + (i++ % 5) * .014) keyp(t, .15, .1); thud(15.72, .22); click(15.72, .3); whoosh(15.95, .4, .25);
flaps(16.3, 1.3, -.4, .6); [18.35].forEach(t => click(t, .2, -.4));
[[19, 1.4, .1], [19.22, 1.2, .2], [19.44, 1.4, .3]].forEach(([t, d, p]) => flaps(t, d, p, .4)); [20.4, 20.5, 20.9].forEach((t, i) => thud(t, .16));
for (let t = 21.25; t < 24; t += .11) keyp(t, .05, .5);
[[24.1, 1.3], [24.7, 1.4], [25.5, 1.4]].forEach(([t, d]) => flaps(t, d, 0, .4)); [25.4, 26.1, 26.9].forEach(t => click(t, .26, -.4)); whoosh(27.2, .8, .3); thud(28, .22);
whoosh(28.15, .6, .2); whoosh(28.7, 1, .12); [28.95, 29.3].forEach(t => click(t, .16, .4)); thud(29.78, .26); for (let t = 30.15; t < 30.7; t += .085) keyp(t, .13, .3); thud(31, .4); click(31, .34, .2); whoosh(31.95, .6, .22); thud(32.6, .16);
whoosh(33.75, 1.05, .75); flaps(33.9, .85, 0, 1.3);
[[34.75, -.3], [35.1, -.2], [35.45, 0], [36.15, .1]].forEach(([t, p]) => { flaps(t, 1.1, p, .4); click(t + 1.15, .16, p + .3); }); whoosh(37.15, .4, .25); [37.95, 38.45].forEach(t => click(t, .16, .2));
whoosh(39.05, 1.35, .75); flaps(39.1, 1.25, 0, 1.2); [0, 1, 2, 3, 4, 5].forEach(i => click(40.8 + i / 3, .1, -.3)); whoosh(43.95, .7, .35);
[0, 1, 2, 3].forEach(i => click(46.6 + i * .14, .14, .4)); thud(47.95, .28); whoosh(48.15, .5, .22); [49.5, 50.3].forEach(t => click(t, .2, .4)); whoosh(50.45, .7, .35); thud(51, .5); click(51, .3); flaps(51.1, .8, -.3, .8);
for (const c of [l, r]) for (const [d, g] of [[.031, .16], [.047, .12]]) { const k = Math.round(d * R); for (let i = N - 1; i >= k; i--) c[i] += c[i - k] * g; }
// —— 配乐：16/24/32 位 PCM 或 32 位浮点的 48k 立体声 wav ——
const sl = new Float32Array(N), sr = new Float32Array(N);
if (process.argv[3]) {
  const b = fs.readFileSync(process.argv[3]); let o = 12, fmt, dat; while (o < b.length - 8) { const id = b.toString('latin1', o, o + 4), n = b.readUInt32LE(o + 4); if (id === 'fmt ') fmt = o + 8; if (id === 'data') { dat = [o + 8, Math.min(n, b.length - o - 8)]; break; } o += 8 + n + (n & 1); }
  const ch = b.readUInt16LE(fmt + 2), hz = b.readUInt32LE(fmt + 4), bits = b.readUInt16LE(fmt + 14), fl = b.readUInt16LE(fmt) === 3 || (b.readUInt16LE(fmt) === 65534 && b.readUInt16LE(fmt + 24) === 3), by = bits / 8;
  if (hz !== R || ch !== 2) throw Error(`配乐要 48k 立体声，现在是 ${hz} Hz ${ch} 声道`);
  const at = p => fl ? b.readFloatLE(p) : bits === 16 ? b.readInt16LE(p) / 32768 : bits === 24 ? b.readIntLE(p, 3) / 8388608 : b.readInt32LE(p) / 2147483648, len = Math.min(N, Math.floor(dat[1] / by / 2));
  for (let i = 0; i < len; i++) { sl[i] = at(dat[0] + i * by * 2); sr[i] = at(dat[0] + i * by * 2 + by); }
}
// —— 开头：复制粘贴敲出节奏。⌘C 是闷的桌面一敲，⌘V 是脆的一拍；每敲一下还会“粘贴”出一小截配乐，先像从电话里传来，越贴越清楚 ——
const L0 = new Float32Array(N), R0 = new Float32Array(N), put = (t, d, f, p = 0) => { const s = Math.round(t * R), n = Math.round(d * R), a = Math.cos((p + 1) * Math.PI / 4) * 1.414, b = Math.sin((p + 1) * Math.PI / 4) * 1.414; for (let i = 0; i < n && s + i < N; i++) { const v = f(i / R); if (s + i >= 0) { L0[s + i] += v * a; R0[s + i] += v * b; } } };
const modes = (t, g, list, p) => put(t, .25, x => { let v = 0; for (const [f, a, k] of list) v += a * Math.exp(-x * k) * Math.sin(TAU * f * x); return g * v * Math.min(1, x * 3000); }, p);
const burst = (t, g, k, lo, hi, p) => { let a = 0, b = 0; put(t, .12, x => { const n = rand(); a += hi * (n - a); b += lo * (a - b); return g * (a - b) * Math.exp(-x * k); }, p); };
const nS = STOPS_OUT.length, CHOP = process.argv[3] && process.env.INTRO !== 'click';
STOPS_OUT.forEach((t, i) => {
  const k = i / (nS - 1), gap = (STOPS_OUT[i + 1] ?? t + .09) - t, p = (i % 4 < 2 ? -1 : 1) * .35, up = 1 + .25 * k, soft = 1 - .45 * Math.max(0, (k - .45) / .55), g = .85 * Math.min(1, .72 + gap * .6);
  if (i % 2 === 0) { modes(t, g * .55, [[92 * up, 1, 26], [190 * up, .5, 42], [640 * up, .22, 90]], p * .4); burst(t, g * .75 * soft, 190, .1, .8 * soft, p); burst(t + .012, g * .35 * soft, 420, .3, .95, p); }
  else { modes(t, g * .4, [[210 * up, .8, 48], [930 * up, .4, 95], [2300 * up, .22, 160]], p); burst(t, g * 1.05 * soft, 70, .16, .75 * soft, p); burst(t + .016, g * .5 * soft, 330, .4, .95, -p); }
  if (gap > .15) for (let j = 1; j < (gap > .5 ? 4 : 2); j++) burst(t + gap * j / (gap > .5 ? 4 : 2), (j === 2 || gap < .5 ? .2 : .12) * (.8 + k * .5), 480, .45, .95, -p); // 中间的滚轮声
  if (!CHOP) return;
  const src = Math.round((IN + (i >= 18 ? 6 : i % 2 ? [6, 14][(i >> 1) % 2] : [0, 8][(i >> 1) % 2]) * B / 4 - .004) * R), n = Math.round(Math.min(gap * .94, .3) * R), s0 = Math.round((t - .004) * R), c1 = 1 - Math.exp(-TAU * (1700 * 4 ** k) / R), c0 = 1 - Math.exp(-TAU * (260 * .25 ** k) / R);
  for (const [X, Y] of [[sl, L0], [sr, R0]]) { let a = 0, b = 0, c = 0; for (let q = 0; q < n; q++) { a += c1 * (X[src + q] - a); b += c1 * (a - b); c += c0 * (b - c); if (s0 + q >= 0) Y[s0 + q] += (b - c) * (1.5 - .6 * k) * Math.min(1, q / 150, (n - q) / 700); } }
});
// 急停后安静四分之一秒，再把第一个和弦倒着吸进来，正好接上进歌
{ const s0 = Math.round(6.87 * R), n = Math.round((IN - .005) * R) - s0, src = Math.round(IN * R); let y = 0, z = 0; for (let q = 0; q < n; q++) { const u = q / n, e = u ** 3.4 * Math.min(1, (n - q) / 160); y += (.04 + .4 * u * u) * (rand() - y); z += .03 * (y - z); const h = (y - z) * .5 * e; L0[s0 + q] += h + (CHOP ? sl[src + n - q] * e * .9 : 0); R0[s0 + q] += h + (CHOP ? sr[src + n - q] * e * .9 : 0); } }
// —— 混音：定到目标响度，再用带前瞻的限幅器收住峰值 ——
const G = process.argv[3] ? +(process.env.SFX_GAIN || .55) : 1, ml = new Float32Array(N), mr = new Float32Array(N); for (let i = 0; i < N; i++) { ml[i] = l[i] * G + sl[i] + L0[i]; mr[i] = r[i] * G + sr[i] + R0[i]; }
const lufs = (from = 0, to = D) => { const bq = (x, [b0, b1, b2, a1, a2]) => { const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; } return y; };
  const K = [ml, mr].map(c => bq(bq(c.subarray(from * R, to * R), [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, .73248077421585]), [1, -2, 1, -1.99004745483398, .99007225036621])), P = []; for (let s = 0; s + 19200 <= K[0].length; s += 4800) { let e = 0; for (const c of K) for (let i = s; i < s + 19200; i++) e += c[i] * c[i]; P.push(e / 19200); }
  const db = x => -.691 + 10 * Math.log10(x), avg = a => a.reduce((x, y) => x + y, 0) / a.length, A = P.filter(x => db(x) > -70), th = db(avg(A)) - 10; return db(avg(A.filter(x => db(x) > th))); };
const TARGET = +(process.env.LUFS || -16), CEIL = 10 ** (-1.5 / 20); let worst = 1;
for (let pass = 0; pass < 3; pass++) { const g = 10 ** ((TARGET - lufs()) / 20), LA = 240, need = new Float32Array(N); for (let i = 0; i < N; i++) { ml[i] *= g; mr[i] *= g; need[i] = Math.min(1, CEIL / Math.max(1e-9, Math.abs(ml[i]), Math.abs(mr[i]))); }
  let cur = 1; const env = new Float32Array(N); for (let i = N - 1; i >= 0; i--) { cur = Math.min(need[i], cur + (1 - cur) / LA + 1 / LA / 4); env[i] = Math.min(1, cur); } cur = 1; for (let i = 0; i < N; i++) { cur = Math.min(env[i], cur + (1 - cur) * .00025); ml[i] *= cur; mr[i] *= cur; worst = Math.min(worst, cur); } }
let pk = 0; for (let i = 0; i < N; i++) pk = Math.max(pk, Math.abs(ml[i]), Math.abs(mr[i])); const dbs = x => (20 * Math.log10(x)).toFixed(1);
const w = Buffer.alloc(44 + N * 4); w.write('RIFF', 0); w.writeUInt32LE(36 + N * 4, 4); w.write('WAVEfmt ', 8); w.writeUInt32LE(16, 16); w.writeUInt16LE(1, 20); w.writeUInt16LE(2, 22); w.writeUInt32LE(R, 24); w.writeUInt32LE(R * 4, 28); w.writeUInt16LE(4, 32); w.writeUInt16LE(16, 34); w.write('data', 36); w.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) { w.writeInt16LE(Math.round(ml[i] * 32767), 44 + i * 4); w.writeInt16LE(Math.round(mr[i] * 32767), 46 + i * 4); }
fs.writeFileSync(process.argv[2], w); console.log(`响度 ${lufs().toFixed(1)} LUFS，开头 ${lufs(0, 6.7).toFixed(1)}，进歌后 ${lufs(7.5, 20).toFixed(1)}，峰值 ${dbs(pk)} dBFS，限幅最多压 ${dbs(worst)} dB`);
