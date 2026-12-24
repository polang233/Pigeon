// 「小邮局」：低音拨弦、尼龙弦吉他、马林巴、玩具钢琴，加上打字机、邮戳和换行铃。node score.mjs [out.wav]
// 全部由物理建模（拨弦）和模态合成（木、金属）现算，没有采样，没有循环素材。D 小调摇摆，约 107–114 拍。
import fs from 'node:fs';
const dir = new URL('.', import.meta.url).pathname, SR = 48000, D = 57, N = SR * D, TAU = Math.PI * 2;
let seed = 90210; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647, bi = () => rnd() * 2 - 1, hz = m => 440 * 2 ** ((m - 69) / 12);
const dry = [new Float32Array(N), new Float32Array(N)], wet = new Float32Array(N);
function put(o, t, g, pan, send) { const s = Math.round(t * SR), a = Math.cos((pan + 1) * Math.PI / 4) * g, b = Math.sin((pan + 1) * Math.PI / 4) * g, dl = Math.round(Math.abs(pan) * 18); for (let i = 0; i < o.length; i++) { const k = s + i; if (k < 0 || k >= N - 20) continue; dry[0][k + (pan > 0 ? dl : 0)] += o[i] * a; dry[1][k + (pan < 0 ? dl : 0)] += o[i] * b; wet[k] += o[i] * g * send; } }
// 琴身：几个共振峰，让弦有木头味
const body = (o, peaks) => { const y = new Float32Array(o.length); for (const [f, q, g] of peaks) { const r = Math.exp(-Math.PI * f / q / SR), c = 2 * r * Math.cos(TAU * f / SR), k = (1 - r * r) * g; let a = 0, b = 0, x1 = 0, x2 = 0; for (let i = 0; i < o.length; i++) { const v = k * (o[i] - x2) + c * a - r * r * b; x2 = x1; x1 = o[i]; b = a; a = v; y[i] += v; } } for (let i = 0; i < o.length; i++) o[i] += y[i]; return o; };
function string(f, d, { bright, pick, decay, S, soft = 0 }) {
  // 延迟线长 = 整数 + 插值小数 + 低通自身的延迟，三者相加正好一个周期，音才准
  const n = Math.round(d * SR), o = new Float32Array(n), P = SR / f - S, L = Math.floor(P), fr = P - L, M = L + 1, ln = new Float32Array(M); let y = 0, y2 = 0;
  for (let i = 0; i < M; i++) { y += bright * (bi() - y); y2 += (soft ? .5 : 1) * (y - y2); ln[i] = y2; } const src = ln.slice(), pk = Math.max(1, Math.round(M * pick)); let m = 0; for (let i = 0; i < M; i++) { ln[i] = src[i] - src[(i + M - pk) % M]; m += ln[i] / M; } let mx = 0; for (let i = 0; i < M; i++) { ln[i] -= m; mx = Math.max(mx, Math.abs(ln[i])); }
  const g = 10 ** (-3 / (f * decay)); let w = 0, pv = 0; for (let i = 0; i < n; i++) { const v = ln[w] * fr + ln[(w + 1) % M] * (1 - fr); ln[w] = g * ((1 - S) * v + S * pv); pv = v; w = (w + 1) % M; o[i] = v / mx * Math.min(1, i / 30); } return o;
}
const cut = (o, d, q) => { const k = d * SR; for (let i = Math.floor(k); i < o.length; i++) o[i] *= Math.exp(-(i - k) / SR * q); return o; };
const bass = (t, m, d, v = 1) => { const o = cut(string(hz(m) * (1 + bi() * .0012), d + .15, { bright: .16 + .08 * v, pick: .27, decay: 2.4, S: .42 }), d, 32); let q = 0; for (let i = 0; i < SR * .05 && i < o.length; i++) { q += .1 * (bi() - q); o[i] += q * .5 * Math.exp(-i / SR * 90); } body(o, [[98, 5, .5], [196, 6, .35], [410, 7, .25]]); put(o, t + bi() * .005, .4 * v, -.06, .12); };
const nylon = (t, m, d, v = 1, pan = .38) => { const o = cut(string(hz(m) * (1 + bi() * .001), d + .2, { bright: .34 + .2 * v, pick: .2, decay: 1.9, S: .3 }), d, 26); body(o, [[112, 9, .4], [225, 11, .5], [410, 10, .45], [620, 12, .25]]); put(o, t + .006 + bi() * .008, .27 * v, pan, .3); };
const chop = (t, ch, v = 1, d = .1) => ch.forEach((m, i) => { const o = cut(string(hz(m) * (1 + bi() * .0014), d + .14, { bright: .4, pick: .24, decay: .9, S: .38 }), d, 45); body(o, [[112, 9, .4], [225, 10, .7], [410, 9, .6]]); put(o, t + i * (.006 + .003 * rnd()) + bi() * .004, .15 * v * (1 - i * .06), .5, .28); });
const modal = (ps, d) => { const n = Math.round(d * SR), o = new Float32Array(n); for (const [f, a, q] of ps) { if (f > 16000) continue; const p = rnd() * .3, w = TAU * f / SR; for (let i = 0; i < n; i++) o[i] += a * Math.sin(w * i + p) * Math.exp(-i / SR * q); } for (let i = 0; i < 30; i++) o[i] *= i / 30; return o; };
const mar = (t, m, v = 1, pan = -.3) => { const f = hz(m), o = modal([[f, .85, 3.2 + f / 160], [f * 3.98, .2 * v * v, 16 + f / 60], [f * 9.6, .05 * v * v, 60], [f * 1.0015, .18, 4 + f / 150]], 1.1); let y = 0; for (let i = 0; i < SR * .015; i++) { y += .16 * (bi() - y); o[i] += y * .5 * Math.exp(-i / SR * 260); } put(o, t + .008 + bi() * .008, .3 * v, pan + (m - 74) * .012, .34); };
const toy = (t, m, v = 1) => { const f = hz(m); put(modal([[f, .5, 4.5], [f * 2.76, .22 * v, 8], [f * 5.4, .1 * v, 17], [f * 8.9, .04, 34]], .9), t + bi() * .007, .1 * v, .15, .5); };
// 打字机：按键的塑料声、字锤打在纸和滚筒上的闷响，每一下都不一样
const nz = (d, lo, hi, env) => { const n = Math.round(d * SR), o = new Float32Array(n); let a = 0, a2 = 0, b = 0; for (let i = 0; i < n; i++) { a += hi * (bi() - a); a2 += hi * (a - a2); b += lo * (a2 - b); o[i] = (a2 - b) * env(i / SR); } return o; };
const mix = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) a[i] += b[i]; return a; };
const key = (t, v = 1, pan = -.45) => { const j = 1 + bi() * .07, o = mix(nz(.075, .12, .5, x => Math.exp(-x * 190) + .6 * Math.exp(-(((x - .013) * 900) ** 2))), modal([[430 * j, .1, 85], [1180 * j, .09, 120], [2350 * j, .05, 170]], .075)); put(o, t + bi() * .006, .62 * v, pan + bi() * .08, .22); };
const stamp = (t, v = 1, pan = 0) => { const n = Math.round(.28 * SR), o = new Float32Array(n); let y = 0; for (let i = 0; i < n; i++) { const x = i / SR; y += .09 * (bi() - y); o[i] = Math.sin(TAU * (58 * x + .9 * (1 - Math.exp(-x * 55)))) * Math.exp(-x * 20) * .75 + y * 1.4 * Math.exp(-x * 65); } mix(o, modal([[172, .22, 38], [318, .12, 55]], .28)); put(o, t, .55 * v, pan, .14); };
const bell = (t, v = 1) => put(modal([[2093, .5, 3.4], [2099, .3, 3.8], [5640, .2, 9], [10100, .06, 22]], 1.5), t, .085 * v, .3, .6);
const snap = (t, v = 1) => put(mix(nz(.09, .14, .4, x => Math.exp(-x * 80) + .4 * Math.exp(-(((x - .01) * 700) ** 2))), modal([[1650, .12, 95], [2480, .06, 120]], .09)), t + bi() * .005, .5 * v, .12, .45);
const sweep = (t, d, v = 1) => { const f = .22 + bi() * .03; put(nz(d, .12, f, x => Math.sin(Math.PI * Math.min(1, x / d)) ** 1.4 * (.8 + .2 * Math.sin(x * 300 + bi()))), t, .13 * v, -.15, .2); };
// —— 谱。每段从画面重音起，速度略有出入；后半拍带摇摆 ——
const sec = (t0, t1, bars) => (bar, beat) => { const w = Math.floor(beat), f = beat - w; return t0 + (bar * 4 + w + (f === .5 ? .63 : f)) * (t1 - t0) / bars / 4; };
const line = (T, bar, ns, play, v = 1) => ns.forEach(([b, d, m, a = 1]) => { const t = T(bar, b); play(t, m, (T(bar, b + d) - t) * .95, v * a * (.94 + rnd() * .12)); });
const M = (t, m, d, v) => mar(t, m, v), G = (t, m, d, v) => nylon(t, m, d, v), MG = (t, m, d, v) => { mar(t, m, v); nylon(t, m - 12, d, v * .72); };
const walk = (T, bar, ms, v = 1) => ms.forEach((m, i) => m != null && bass(T(bar, i), m, T(bar, i + .85) - T(bar, i), v * (i % 2 ? .86 : 1)));
const two = (T, bar, a, b, v = 1) => { bass(T(bar, 0), a, T(bar, 1.2) - T(bar, 0), v); bass(T(bar, 2), b, T(bar, 3.1) - T(bar, 2), v * .9); };
const Dm = [57, 62, 65], A7 = [55, 61, 64], Gm = [58, 62, 67], Bb = [58, 62, 65], C = [55, 60, 64], F = [57, 60, 65];
// 钩子：两小节，鸽子叫的长短（咕 咕— 咕，咕咕），停在五音上等人接话
const H1 = [[0, .5, 74, .85], [.5, 1, 81, 1.1], [1.5, .5, 81, .8], [2.5, .5, 79, .85], [3, 1, 77, 1]], H2 = [[0, .5, 76, .9], [.5, 1, 79, 1.05], [1.5, .5, 76, .8], [2.5, .5, 73, .85], [3, 1, 69, .95]], H2e = [[0, .5, 76, .9], [.5, 1, 79, 1.05], [1.5, .5, 76, .8], [2.5, .5, 73, .85], [3, 1, 74, 1]];
// 答句：吉他低八度，从空拍里钻出来
const R1 = [[1, .5, 62, .8], [1.5, .5, 65, .85], [2, 1, 67, 1], [3.5, .5, 65, .75]], R2 = [[0, 1, 62, .95], [1.5, .5, 58, .8], [2, .5, 62, .85], [2.5, 1.4, 65, 1]], R3 = [[.5, .5, 64, .8], [1, .5, 67, .85], [1.5, 1, 64, .95], [3, .5, 61, .85]];
const type = (T, bar, pat, v = 1) => pat.forEach(([b, a]) => key(T(bar, b), v * a, -.45 + .25 * (b % 1)));
const P1 = [[0, .7], [.5, .45], [1, 1], [2, .65], [2.5, .5], [3, 1], [3.5, .4]], P2 = [[0, .7], [1, 1], [1.5, .5], [2, .6], [3, 1]], P3 = [[0, .7], [.5, .5], [1, 1], [1.5, .4], [2, .7], [2.5, .5], [2.75, .5], [3, 1], [3.5, .6]];
const beat = (T, bar, v = 1) => { stamp(T(bar, 0), .7 * v); stamp(T(bar, 2.5), .42 * v); for (const b of [0, 2]) sweep(T(bar, b), T(bar, b + 1.7) - T(bar, b), v); };
const hit = (t, r, v = 1) => { stamp(t, 1.05 * v); bass(t, r, .42, 1.05 * v); mar(t, 74, .8 * v); mar(t + .012, 81, .6 * v); };
// 0–6.6 焦躁：只有打字机和往上爬的低音，每一次复制粘贴敲一下
const CUT = [.45, 1.4, 2.3, 3.05, 3.65, 4.15, 4.55, 4.88, 5.15, 5.38, 5.58, 5.75, 5.9, 6.04, 6.17, 6.29, 6.4, 6.5];
CUT.forEach((t, i) => { key(t, .8 + i * .015, i % 2 ? .4 : -.45); if (i < 7) { key(t + (CUT[i + 1] - t) * .5, .4, 0); key(t + (CUT[i + 1] - t) * .75, .3, 0); } bass(t, [38, 38, 41, 41, 43, 43, 44, 44, 45, 45, 46, 46, 47, 47, 48, 48, 49, 49][i], Math.min(.3, .1 + (6.6 - t) * .06), .62 + i * .02); });
// 7.5–18 亮相
{ const T = sec(7.5, 18, 5); hit(7.5, 38); bell(7.5, .8); walk(T, 0, [null, null, 45, 41]); [1, 3].forEach(b => snap(T(0, b), .7)); type(T, 0, [[1, .6], [2, .5], [2.5, .4], [3, .7]], .8);
  two(T, 1, 38, 45); two(T, 2, 45, 40); walk(T, 3, [43, 46, 43, 41]); walk(T, 4, [45, 43, 40, 37]);
  line(T, 1, H1, MG, .95); line(T, 2, H2, MG, .95); line(T, 3, R1, G); line(T, 4, R3, G);
  for (let b = 1; b < 5; b++) { type(T, b, b % 2 ? P1 : P2, .72); [1, 3].forEach(k => snap(T(b, k), .62)); if (b > 1) [1, 3].forEach(k => chop(T(b, k), [, , A7, Gm, A7][b], .85)); if (b > 2) beat(T, b, .8); } toy(T(3, 3), 86, .8); toy(T(4, 3), 85, .8); }
// 18–31 分工：全队，两小节主题、两小节回应、两小节往上推
{ const T = sec(18, 31, 6); hit(18, 38, 1); bell(18); const R = [[null, 45, 41, 38], [45, 40, 37, 40], [43, 46, 50, 46], [38, 41, 45, 48], [46, 50, 53, 50], [45, 49, 52, 49]], K = [Dm, A7, Gm, Dm, Bb, A7];
  for (let b = 0; b < 6; b++) { walk(T, b, R[b]); [1, 3].forEach(k => chop(T(b, k), K[b])); type(T, b, b === 5 ? P3 : b % 2 ? P2 : P1, .8); if (b) beat(T, b); else sweep(T(0, 1), .7); snap(T(b, 1), .4); snap(T(b, 3), .45); }
  line(T, 0, H1, MG, 1.05); line(T, 1, H2e, MG, 1.05); line(T, 2, R1, G, 1.05); line(T, 3, R2, G, 1.05); [[2, 3, 86], [2, 3.5, 82], [3, 3, 81], [3, 3.5, 77]].forEach(([a, b, m]) => toy(T(a, b), m));
  line(T, 4, [[0, .5, 77, .9], [.5, 1, 82, 1.1], [1.5, .5, 82, .8], [2.5, .5, 81, .85], [3, 1, 79, 1]], MG, 1.05); line(T, 5, [[0, .5, 76, .9], [.5, 1, 79, 1], [1.5, .5, 76, .8], [2, .5, 73, .85], [2.5, .5, 76, .9], [3, .5, 79, 1], [3.5, .5, 81, 1.05]], MG, 1.05); bell(T(5, 2), .6); }
// 31–40 看一眼刘海：低音、响指、几颗马林巴，其余都闭嘴
{ const T = sec(31, 40, 4); stamp(31, .8); bass(31, 38, .9, 1); [[1, 43, 46], [2, 46, 41]].forEach(([b, x, y]) => two(T, b, x, y, .95)); bass(T(0, 2.5), 45, .3, .8); walk(T, 3, [45, 43, 40, 37]);
  line(T, 0, [[1, .5, 77, .7], [1.5, 1, 81, .9], [3, 1, 74, .7]], M); line(T, 1, [[1, .5, 77, .7], [1.5, 1, 82, .9], [3, 1, 74, .7]], M); line(T, 2, [[1, .5, 77, .75], [1.5, 1, 82, .9], [2.5, .5, 81, .75], [3, 1, 77, .75]], M); line(T, 3, [[.5, .5, 76, .75], [1, .5, 79, .85], [1.5, 1, 76, .85], [3, .5, 73, .8], [3.5, .5, 76, .9]], M);
  for (let b = 0; b < 4; b++) { snap(T(b, 1), .7); snap(T(b, 3), .75); if (b > 1) type(T, b, b === 3 ? P3 : P2, .5); } toy(T(0, 3.5), 89, .8); toy(T(1, 3.5), 86, .8); chop(T(2, 0), Bb, .6, .5); }
// 40–51 全队回来，主题给马林巴，吉他只在空拍里插嘴
{ const T = sec(40, 51, 5); hit(40, 38); bell(40); const R = [[null, 45, 41, 38], [45, 40, 37, 40], [43, 46, 50, 46], [46, 45, 43, 41], [45, 49, 52, 49]], K = [Dm, A7, Gm, Bb, A7];
  for (let b = 0; b < 5; b++) { walk(T, b, R[b], 1.03); [1, 3].forEach(k => chop(T(b, k), K[b], 1.05)); type(T, b, b === 4 ? P3 : b % 2 ? P1 : P3, .82); if (b) beat(T, b, 1.05); snap(T(b, 1), .45); snap(T(b, 3), .5); }
  line(T, 0, H1, MG, 1.1); line(T, 1, H2, MG, 1.1); line(T, 2, [[0, .5, 74, .9], [.5, 1, 82, 1.1], [1.5, .5, 82, .85], [2.5, .5, 81, .9], [3, 1, 79, 1]], MG, 1.08); line(T, 3, [[0, 1, 77, 1], [1.5, .5, 74, .8]], MG, 1.05); line(T, 3, [[2, .5, 58, .85], [2.5, .5, 62, .9], [3, 1, 65, 1]], G, 1.1);
  line(T, 4, [[0, .5, 64, .9], [.5, .5, 67, .9], [1, 1, 69, 1]], G, 1.1); line(T, 4, [[2, .5, 73, .9], [2.5, .5, 76, .95], [3, .5, 79, 1], [3.5, .5, 81, 1.05]], M, 1.1); toy(T(1, 3), 81); toy(T(2, 3.5), 86); }
// 51–57 收尾：落章，主题慢下来说半句，换行铃，最后一下拨弦
hit(51, 38, 1.05); [[52, 74, .75], [52.4, 81, .95], [53.05, 81, .6], [53.65, 79, .65], [54.05, 77, .7]].forEach(([t, m, v]) => { mar(t, m, v); nylon(t, m - 12, .5, v * .6); }); bass(52.4, 45, .5, .7); snap(53.05, .5);
bass(54.8, 38, 1.7, .95); [50, 57, 62, 65, 69].forEach((m, i) => nylon(54.8 + i * .022, m, 1.7, .85)); mar(54.92, 74, .7); bell(55.3, .7);
// —— 混响：左右各一组随机稀疏反射，高频越往后越暗；总线轻压 ——
const out = [0, 1].map(c => { const o = new Float32Array(N); let a = 0; const sm = new Float32Array(N), dk = new Float32Array(N); let b = 0; for (let i = 0; i < N; i++) { a += .34 * (wet[i] - a); sm[i] = a; b += .16 * (a - b); dk[i] = b; } for (let j = 0; j < 520; j++) { const x = .006 + .5 * (j + rnd()) / 520, k = Math.round(x * SR), g = (rnd() < .5 ? -1 : 1) * Math.exp(-x * 8.5) * .11, q = x < .09 ? sm : dk; for (let i = k; i < N; i++) o[i] += q[i - k] * g; } let h = 0; for (let i = 0; i < N; i++) { h += .02 * (o[i] - h); o[i] = dry[c][i] + (o[i] - h) * 1.15; } return o; });
let env = 0; const hl = [0, 0]; for (let i = 0; i < N; i++) { const p = Math.max(Math.abs(out[0][i]), Math.abs(out[1][i])); env = p > env ? env + .008 * (p - env) : env * .99991; const g = env > .3 ? (.3 / env) ** .3 : 1; for (const c of [0, 1]) { hl[c] += .0035 * (out[c][i] - hl[c]); const v = (out[c][i] - hl[c]) * g; out[c][i] = Math.tanh(v * 1.05) * Math.min(1, (N - i) / (SR * .5)); } }
let pk = 0; for (const c of out) for (const v of c) pk = Math.max(pk, Math.abs(v)); const LV = .84 / pk;
const w = Buffer.alloc(44 + N * 4); w.write('RIFF', 0); w.writeUInt32LE(36 + N * 4, 4); w.write('WAVEfmt ', 8); w.writeUInt32LE(16, 16); w.writeUInt16LE(1, 20); w.writeUInt16LE(2, 22); w.writeUInt32LE(SR, 24); w.writeUInt32LE(SR * 4, 28); w.writeUInt16LE(4, 32); w.writeUInt16LE(16, 34); w.write('data', 36); w.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) { w.writeInt16LE(Math.round(out[0][i] * LV * 32767), 44 + i * 4); w.writeInt16LE(Math.round(out[1][i] * LV * 32767), 46 + i * 4); }
fs.writeFileSync(process.argv[2] || dir + 'score.wav', w); console.log('混前峰值', pk.toFixed(2));
