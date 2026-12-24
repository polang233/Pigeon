// 宣传片：整支片子是时间 t（秒）的纯函数，seek(t) 画出那一帧。浏览器里打开就能播，render.mjs 逐帧存图。
// ?lang=zh|en 选语言，?t=12.3 停在某一帧。
import { STOPS, toFilm } from './beat.js';
const Q = new URLSearchParams(location.search), L = Q.get('lang') === 'en' ? 'en' : 'zh', zh = L === 'zh';
export const DUR = 57;
const T = {
  zh: { p1: '每个 AI，各有所长。', p2: '切换、粘贴、再发送，全靠你。', count: '复制粘贴', turn: '说一声，交给最擅长的。',
    tags: { claude: '规划', codex: '画图', agy: '创意', dsh: '写页面' }, plan: ['拆成三件', '定好标准', '最后验收'], lines: ['早安，岛民', '一杯海风', '把清晨，泡成一座岛。'],
    say: '在原来的对话里，说一句。',
    ask: [['给「晨屿咖啡」做个新品页。\n主图让 '], ['Codex', 'codex'], [' 画，文案找 '], ['Antigravity', 'agy'], ['，\n页面交给 '], ['DeepSeek', 'dsh'], ['。']],
    map1: '各做各最擅长的。', map2: '做好了，飞回原来的对话。', map3: 'Claude 验收，小问题顺手修。', map4: '改好，交到你手上。', rev: '验收', chk: ['主图：留白够放标题', '文案：和主图对得上', '按钮：压住了副标题'], fixd: '按钮：已下移，对齐', fixing: '正在改 hero.css', deliver: '新品页好了，三份成果都验过。<br>顺手修了一处按钮错位。', steps: ['主图', '文案', '页面'], planT: '拆好了，分头做',
    shop: '晨屿咖啡', nav: ['豆子', '门店', '订阅'], h1: '把清晨，\n泡成一座岛。', sub: '新品「潮汐」中烘拼配，今日上线。', buy: '尝一杯',
    glance: '不用切窗口，看一眼刘海。', askcap: '发到别的电脑？先问你。', chan: '每一次交接，都看得见。',
    r1: '哪类活给谁，你来定。', r2: '额度低了，换备选接着做。', rules: ['规划、拆解任务', '生图、改图', '创意、文案', '大批量的活'], left: '额度', meter: '按量', fb: '备选',
    end: '一个 agent 开口，\n一群 agent 开工。', brand: 'Pigeon 信鸽　帮你把任务发给合适的 agent', plat: ['macOS 14+', 'Windows 预览', 'MIT 开源'] },
  en: { p1: 'Every agent has a strength.', p2: 'But you do the copy-paste.', count: 'Copy, paste', turn: 'Just ask. The right one gets it.',
    tags: { claude: 'Planning', codex: 'Images', agy: 'Ideas', dsh: 'Page code' }, plan: ['Split into three', 'Set the bar', 'Review the result'], lines: ['Good morning, islander', 'A cup of sea breeze', 'Morning, brewed into an island.'],
    say: 'Ask once, right where you work.',
    ask: [['Make a launch page for Isle & Dawn Coffee.\nHave '], ['Codex', 'codex'], [' draw the hero, '], ['Antigravity', 'agy'], [' write\nthe copy, and '], ['DeepSeek', 'dsh'], [' build the page.']],
    map1: 'Each does what it does best.', map2: 'Results fly back to your chat.', map3: 'Claude reviews, and fixes the small stuff.', map4: 'Fixed, checked, and yours.', rev: 'Review', chk: ['Hero: room for the headline', 'Copy: matches the image', 'Button: covers the tagline'], fixd: 'Button: moved and aligned', fixing: 'Editing hero.css', deliver: 'The launch page is ready. I checked all three parts<br>and fixed a misplaced button.', steps: ['Hero', 'Copy', 'Page'], planT: 'Split and sent',
    shop: 'Isle & Dawn', nav: ['Beans', 'Stores', 'Subscribe'], h1: 'Morning, brewed\ninto an island.', sub: 'Meet Tide, our new medium roast.', buy: 'Try a cup',
    glance: 'No switching. Just glance up.', askcap: 'Another computer? It asks first.', chan: 'Every handoff, on one timeline.',
    r1: 'You decide who does what.', r2: 'Low on quota? A backup steps in.', rules: ['Plan and split work', 'Make or edit images', 'Ideas and copy', 'Bulk work'], left: 'Quota', meter: 'Metered', fb: 'Backup',
    end: 'Ask one agent.\nGet a whole team.', brand: 'Pigeon sends each task to the right agent', plat: ['macOS 14+', 'Windows preview', 'Open source (MIT)'] },
}[L];

// —— 工具 ——
const film = document.getElementById('film'); film.classList.add(L);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a, b, k) => a + (b - a) * k;
const io = x => x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2, out = x => 1 - (1 - x) ** 4, inn = x => x ** 3;
const seg = (t, a, b, e = io) => e(clamp((t - a) / (b - a)));
const el = (cls, parent, css = {}, html = '') => { const e = document.createElement('div'); e.className = cls; Object.assign(e.style, css); e.innerHTML = html; parent.append(e); return e; };
const px = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && k !== 'fontWeight' ? v + 'px' : v]));
const at = (e, x, y, s = 1, r = 0, o = 1) => { e.style.transform = `translate(${x}px,${y}px) rotate(${r}deg) scale(${s})`; e.style.opacity = o; };
const show = (e, v) => { e.style.visibility = v ? 'inherit' : 'hidden'; };
const roots = [];
const inline = (host, svg) => { const r = host.attachShadow({ mode: 'open' }); r.innerHTML = `<style>svg{width:100%;height:100%;display:block;overflow:visible}</style>` + svg; roots.push(r); return r; };
const file = p => fetch('assets/' + p).then(r => r.text());
const art = Object.fromEntries(await Promise.all(['clawd-working-conducting', 'clawd-happy', 'dsh-working-building', 'dsh-happy', 'pigeon-logo'].map(async n => [n, await file(n + '.svg')])));
const LOGO = Object.fromEntries(await Promise.all(['github', 'apple', 'windows'].map(async n => [n, await file(`logos/${n}.svg`)])));
// 像素小人的画布四周留了很大空，裁到人物本身
const icon = (host, a, anim) => {
  if (anim) return inline(host, art[anim].replace(/viewBox="[^"]*"/, 'viewBox="-5 -4 25 22"').replace(/ width="\d+" height="\d+"/, ''));
  host.innerHTML = SPR.icons[a];
};
const bird = (parent, c, kind = 'fly') => {
  const b = el('bird', parent), i = el('', b, px({ left: 0, top: 0, width: 138, height: kind === 'rest' ? 90 : 132 }));
  inline(i, decodeURIComponent(SPR.birds[c + '_' + kind].url.split(',').slice(1).join(',')));
  b.cap = kind === 'fly' ? el('capsule', b, px({ left: 78, top: 122, transform: 'scale(.62)' })) : null; return b;
};
// 字幕：逐字（英文逐词）升起
const cap = (parent, text, y, size, color = '') => {
  const c = el('cap', parent, px({ top: y, fontSize: size, lineHeight: size * 1.25, color }));
  c.parts = (zh ? [...text] : text.split(/(?<= )/)).map(w => { const s = document.createElement('span'); s.textContent = w; c.append(s); return s; });
  c.play = (t, a, b) => { c.parts.forEach((s, i) => { const d = i * (zh ? .035 : .07), k = seg(t, a + d, a + d + .5, out), x = seg(t, b, b + .3, inn);
    s.style.transform = `translateY(${(1 - k) * .5 - x * .3}em)`; s.style.opacity = k * (1 - x); }); };
  return c;
};
const scene = () => el('sc', film);
const hero = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'assets/hero.jpg'; });
// 最上面一层画布：鸽子拖尾、转场时飞散的像素
const fx = (() => { const c = document.createElement('canvas'); c.width = 1920; c.height = 1080; c.style.cssText = 'left:0;top:0;z-index:50;pointer-events:none'; film.append(c); return c.getContext('2d'); })();
const over = el('', film, { left: 0, top: 0, zIndex: 51 });
const COL = { claude: '#e08a66', codex: '#3fc7a4', agy: '#8ab4f8', dsh: '#6f8dff' };
const quad = (p, c, q, k) => [0, 1].map(i => (1 - k) ** 2 * p[i] + 2 * (1 - k) * k * c[i] + k * k * q[i]);

// —— 1 痛点 ——
const S1 = scene(), C = [960, 540];
const wins = [['claude', 'Claude Code', 110, 60, 'claude'], ['codex', 'Codex', 1190, 60, 'codex'], ['dsh', 'DeepSeek', 110, 690, 'dsh'], ['antigravity', 'Antigravity', 1190, 690, 'agy']].map(([a, n, x, y, c], wi) => {
  const w = el('win', S1, px({ left: x, top: y, width: 620, height: 330, transformOrigin: '310px 165px' })); const h = el('hd', w); icon(el('ic', h), a); el('nm', h, {}, n);
  el('tag', h, { background: `color-mix(in srgb, var(--${c}) 14%, #fff)`, color: `var(--${c})` }, T.tags[c]);
  const bd = el('t', w, px({ position: 'absolute', left: 28, top: 82, fontSize: 25, lineHeight: 46, whiteSpace: 'nowrap' }));
  if (c === 'claude') bd.innerHTML = T.plan.map((x, i) => `<div style="color:${i ? '' : 'var(--claude)'}">${i + 1}. ${x}</div>`).join('') + '<div class="bar" style="width:330px;margin-top:16px"></div>';
  if (c === 'agy') bd.innerHTML = T.lines.map((x, i) => `<div style="${i < 2 ? 'color:#a9aab0;text-decoration:line-through' : 'color:var(--agy);font-weight:600'}">${x}</div>`).join('') + '<div class="bar" style="width:270px;margin-top:16px"></div>';
  if (c === 'dsh') { bd.classList.add('mono'); bd.style.fontSize = '22px'; bd.style.lineHeight = '38px'; bd.innerHTML = '&lt;section <span style="color:var(--dsh)">class="hero"</span>&gt;<br>&nbsp;&nbsp;&lt;h1&gt;…&lt;/h1&gt;<br>&nbsp;&nbsp;&lt;img src="?" /&gt;<br>&nbsp;&nbsp;&lt;a <span style="color:var(--dsh)">class="buy"</span>&gt;…&lt;/a&gt;<br>&lt;/section&gt;'; }
  if (c === 'codex') el('', w, px({ left: 24, top: 80, width: 572, height: 226, borderRadius: 10, background: 'url(assets/hero.jpg) 50% 62%/cover' }));
  w.c = [x + 310, y + 185]; return w;
});
const trail = (() => { const s = el('', S1, px({ left: 0, top: 0, width: 1920, height: 1080 })); s.innerHTML = '<svg width="1920" height="1080"><path fill="none" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>'; return s.querySelector('path'); })();
const p1 = cap(S1, T.p1, 465, 116), p2 = cap(S1, T.p2, 465, 116);
const slip = el('win', S1, px({ width: 200, height: 74, borderRadius: 12, borderLeft: '8px solid var(--red)' }), '<div class="bar" style="left:18px;top:18px;width:140px"></div><div class="bar" style="left:18px;top:42px;width:96px"></div>');
const cursorSVG = '<svg width="54" height="62" viewBox="0 0 27 31"><path d="M3 2v22l6-5 4 9 4-2-4-8.500h8z" fill="#111" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
const cur1 = el('', S1, {}, cursorSVG), key = el('key', S1, {});
const count = el('key', S1, px({ left: 960, top: 915 }));
const ORDER = [0, 1, 3, 0, 2, 1, 3, 2, 0, 3, 1, 2, 0, 1, 2, 3, 0, 2, 1, 3, 0, 1, 3, 2];
const rnd = i => { const v = Math.sin(i * 91.7) * 43758.5; return v - Math.floor(v); };
const spot = i => { const c = wins[ORDER[i]].c; return [c[0] + (rnd(i) - .5) * 300, c[1] + (rnd(i + 50) - .5) * 150]; };
const path1 = t => { let i = STOPS.findIndex(s => s > t); if (i < 0) return spot(STOPS.length - 1); if (i === 0) return spot(0);
  const a = spot(i - 1), b = spot(i), d = STOPS[i] - STOPS[i - 1], k = io(clamp((t - STOPS[i - 1] - d * .22) / (d * .78)));
  return quad(a, [(a[0] + b[0]) / 2 + (rnd(i + 9) - .5) * 700, (a[1] + b[1]) / 2 + (rnd(i + 7) - .5) * 460], b, k); };
const TR = []; for (let t = STOPS[0]; t < STOPS.at(-1) + .01; t += .008) TR.push([t, ...path1(t)]);
const cap1 = el('capsule', S1); trail.ownerSVGElement.parentNode.style.zIndex = 3; [p1, p2, count].forEach(e => e.style.zIndex = 4); [slip, cur1, key, cap1].forEach((e, i) => e.style.zIndex = 5 + i);
function s1(t) {
  const f = seg(t, 6.86, 7.42, inn);
  wins.forEach((w, i) => { const a = seg(t, -.3 + i * .08, .4 + i * .08, out), shake = t < STOPS.at(-1) + .05 ? clamp((t - 4.4) / 2) * 5 : 0;
    at(w, Math.sin(t * 60 + i) * shake + (C[0] - w.c[0]) * f * .7, Math.cos(t * 53 + i * 2) * shake + (C[1] - w.c[1]) * f * .7, mix(.94, 1, a) * (1 - f * .8), 0, a * (1 - f));
    const hits = STOPS.filter((s, k) => ORDER[k] === i && t >= s && t < s + .3).length; w.style.borderColor = hits && t < 6.6 ? '#242426' : ''; w.style.zIndex = hits ? 2 : 1; const last = STOPS.filter((q, k) => ORDER[k] === i && q <= t).pop() ?? -9; if (t < 6.6) w.style.transform += ` scale(${1 + .035 * Math.max(0, 1 - (t - last) / .45)})`; });
  p1.play(t, .1, 2.6); p2.play(t, 2.95, 6.86);
  const P = TR.filter(p => p[0] <= t).map(([, x, y], i) => { const a = f * 5 * (1 + .35 * Math.sin(i / 70)), dx = (x - C[0]) * (1 - f), dy = (y - C[1]) * (1 - f); return [C[0] + dx * Math.cos(a) - dy * Math.sin(a), C[1] + dx * Math.sin(a) + dy * Math.cos(a)]; });
  trail.setAttribute('d', P.length ? 'M' + P.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') : ''); trail.setAttribute('stroke', t > 6.86 ? '#e3262a' : '#242426'); trail.setAttribute('stroke-width', mix(3, 7, f)); trail.style.opacity = t > 6.86 ? 1 : .34;
  const [x, y] = path1(t), n = STOPS.filter(s => s <= t).length, vis = t < 6.86 ? 1 : 0, last = STOPS[n - 1];
  at(cur1, x, y, 1, 0, vis); at(slip, x + 34, y + 44, 1, 3, n ? vis : 0);
  key.textContent = n % 2 ? '⌘C' : '⌘V'; at(key, x + 60, y - 50, 1, 0, n && t < last + .32 && t < 5.6 ? 1 : 0);
  count.textContent = `${T.count} × ${n}`; const k = n ? 1 + .12 * (1 - seg(t, last, last + .2, out)) : 1; count.style.transform = `translateX(-50%) scale(${k})`; count.style.opacity = seg(t, .5, .8) * (1 - seg(t, 6.86, 7));
  at(cap1, ...C, seg(t, 7.2, 7.4, out) * 1.35, 0, t > 7.2 ? 1 : 0);
}

// —— 2 转折：信筒铺满画面，再收回到鸽子腿上 ——
const S2 = scene(), LG = { x: 330, y: 215, s: 650 / 1024 };
const mkLogo = p => { const h = el('', p, px({ width: 1024, height: 1024, transformOrigin: '0 0' })); const r = inline(h, art['pigeon-logo'].replace(/<rect id="bg"[^>]*>/, '')); return { h, wing: r.querySelector('#wing'), tail: r.querySelector('#tail'), gap: r.querySelector('#wing-gap'), tube: r.querySelector('#tube') }; };
const logo2 = mkLogo(S2); logo2.gap?.setAttribute('fill', '#f6f5f1');
const word = el('', S2, px({ left: 1010, top: 405, fontSize: 190, fontWeight: 700, lineHeight: 230, letterSpacing: '-.03em' }), 'Pigeon');
const redbox = el('', S2, px({ inset: 0, background: 'var(--red)' })), turn = cap(S2, T.turn, 455, zh ? 142 : 118, '#fff');
const flap = (l, t, amp) => { l.wing.style.transformOrigin = '341.3px 423.3px'; l.wing.style.transform = `rotate(${amp}deg)`; l.tail.style.transform = `skewY(${amp * .25}deg)`; };
function s2(T0) { const t = T0 - .72;
  const g = seg(t, 6.75, 7.2, io), b = seg(t, 8.95, 9.65, io), full = [0, 0, 1920, 1080, 0], c0 = [903, 513, 114, 54, 18], tb = [LG.x + 536 * LG.s, LG.y + 791 * LG.s, 113 * LG.s, 63 * LG.s, 8];
  const r = t < 8.5 ? c0.map((v, i) => mix(v, full[i], g)) : full.map((v, i) => mix(v, tb[i], b));
  Object.assign(redbox.style, px({ left: r[0], top: r[1], width: r[2], height: r[3], borderRadius: r[4] })); redbox.style.opacity = t > 9.7 ? 0 : 1;
  turn.play(t, 7.15, 8.75);
  const inL = seg(t, 9, 9.6, out), go = seg(t, 10.55, 11.15), s = LG.s;
  logo2.h.style.transform = `translate(${mix(LG.x, 560, go)}px,${mix(LG.y, 150, go)}px) scale(${mix(s, .12, go)})`; logo2.h.style.opacity = t > 8.9 ? 1 - seg(t, 10.95, 11.15) : 0;
  flap(logo2, t, t > 9.7 && t < 10.5 ? -16 * Math.abs(Math.sin((t - 9.7) * Math.PI / .4)) * (1 - (t - 9.7) / .8) : 0);
  at(word, (1 - inL) * 60, 0, 1, 0, seg(t, 9.3, 9.7) * (1 - seg(t, 10.45, 10.7)));
}

// —— 3 说一句 ——
const S3 = scene(), say = cap(S3, T.say, 92, 84);
const W3 = el('win', S3, px({ left: 340, top: 285, width: 1240, height: 560, borderRadius: 24, transformOrigin: '0 0' })), H3 = el('hd', W3, px({ height: 76 }));
icon(el('ic', H3, px({ left: 28, top: 17, width: 42, height: 42 })), 'claude'); el('nm', H3, px({ left: 90, top: 20, fontSize: 28, lineHeight: 36 }), 'Claude Code'); el('nm mono', H3, px({ left: 'auto', right: 30, top: 21, fontSize: 24, lineHeight: 34, color: 'var(--mut)', fontWeight: 400 }), '~/Code/isle-dawn');
const box = el('', W3, px({ left: 40, top: 130, width: 1160, height: 350, border: '2px solid rgba(0,0,0,.14)', borderRadius: 20 }));
const askT = el('t', box, { padding: '38px 40px', fontSize: zh ? '42px' : '40px', lineHeight: '78px', whiteSpace: 'pre-wrap', transformOrigin: '500px 110px', fontWeight: 500 });
const chars = T.ask.flatMap(([s, c]) => [...s].map(ch => ({ ch, c })));
const enter = el('key', W3, px({ right: 40, bottom: 26, fontSize: 28 }), '↩');
const rest3 = bird(S3, 'ink', 'rest'), fly3 = bird(S3, 'claude'), cap3 = el('capsule', S3);
const NODE = { claude: [330, 560], codex: [960, 320], agy: [960, 585], dsh: [960, 850] };
function s3(T0) { const t = T0 - .9;
  const a = seg(t, 10.7, 11.35, out), z = seg(t, 15.95, 16.75), s = mix(1, .153, z);
  say.play(t, 11, 15.8);
  W3.style.transform = `translate(${(NODE.claude[0] - 95 - 340) * z}px,${(1 - a) * 700 + (NODE.claude[1] - 45 - 285) * z}px) scale(${s})`; W3.style.opacity = 1 - seg(t, 16.45, 16.75);
  const n = Math.floor(clamp((t - 11.6) / 2.9) * chars.length); let h = '', i = 0;
  while (i < n) { const c = chars[i].c; let w = ''; while (i < n && chars[i].c === c) w += chars[i++].ch; h += c ? `<b style="color:var(--${c});font-weight:650">${w}</b>` : w; }
  askT.innerHTML = h + (t < 14.95 && (n < chars.length || t * 2 % 1 < .6) ? '<span style="display:inline-block;width:4px;height:46px;background:#242426;vertical-align:-9px;margin-left:4px"></span>' : '');
  const e = seg(t, 15, 15.4, inn); askT.style.transform = `scale(${1 - e * .92},${1 - e * .8})`; askT.style.opacity = 1 - seg(t, 15.25, 15.4);
  enter.style.transform = `scale(${1 - .14 * Math.sin(Math.PI * clamp((t - 14.8) / .25))})`; enter.style.background = t > 14.8 && t < 15.1 ? '#e3262a' : '';
  const cp = [920, 569], up = t > 15.75;
  at(cap3, ...cp, seg(t, 15.3, 15.55, out) * .9, 0, t > 15.3 && !up ? 1 : 0);
  at(rest3, 625, 263, 1, 0, seg(t, 11.05, 11.15) * (t < 15.35 ? 1 : 0)); rest3.style.zIndex = 2;
  const d = seg(t, 15.35, 15.75), u = seg(t, 15.75, 16.5), p = up ? quad(cp, [800, 160], NODE.claude, u) : quad([625, 245], [820, 200], [cp[0] - 9, cp[1] - 56], d);
  at(fly3, p[0], p[1], mix(1, 1.0, u), 0, t > 15.35 && t < 16.6 ? 1 : 0); fly3.firstChild.style.transform = up ? 'scaleX(-1)' : ''; fly3.cap.style.opacity = up ? 1 : 0;
}

// —— 4 分工：信筒一拆三，三家各做各的，再飞回来拼成一页 ——
const S4 = scene(), m1 = cap(S4, T.map1, 62, 84), m2 = cap(S4, T.map2, 62, 84), g4 = el('', S4, px({ left: 0, top: 0, width: 1920, height: 1080, transformOrigin: '330px 560px' }));
const wire = el('', g4, px({ left: 0, top: 0 })); wire.innerHTML = '<svg width="1920" height="1080" fill="none" stroke-linecap="round"></svg>'; const wsvg = wire.firstChild;
const svgPath = (svg, d, stroke, w, dash) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); p.setAttribute('stroke', stroke); p.setAttribute('stroke-width', w); if (dash) p.setAttribute('stroke-dasharray', dash); svg.append(p); return p; };
const mkWire = (svg, a, b, c) => { const mid = (a[0] + b[0]) / 2, d = `M${a[0]} ${a[1]}C${mid} ${a[1]} ${mid} ${b[1]} ${b[0]} ${b[1]}`, g = svgPath(svg, d, '#cfcec9', 4, '2 14'), l = svgPath(svg, d, c, 5); l.len = l.getTotalLength(); l.setAttribute('stroke-dasharray', l.len + ' ' + l.len); return { g, l, pos: k => { const p = l.getPointAtLength(l.len * clamp(k)); return [p.x, p.y]; } }; };
const nodes = {}; for (const [k, a, n, an] of [['claude', 'claude', 'Claude Code', 'clawd-working-conducting'], ['codex', 'codex', 'Codex'], ['agy', 'antigravity', 'Antigravity'], ['dsh', 'dsh', 'DeepSeek', 'dsh-working-building']]) {
  const [x, y] = NODE[k], sm = k === 'claude' ? 1 : .82, g = el('', g4, px({ left: x, top: y })), nd = el('node', g, { transform: `scale(${sm})` }), I = el('ic', nd); icon(I, a); let work; if (an) { work = el('ic', nd, px({ left: 28, top: 30, width: 134, height: 118 })); icon(work, a, an); }
  const ring = el('', nd, { inset: '-7px', borderRadius: '50px', border: `6px solid var(--${k})` }); el('nlabel', g, px({ top: k === 'claude' ? 108 : 82, fontSize: k === 'claude' ? 32 : 27 }), n); nodes[k] = { g, nd, I, work, ring };
}
const plan4 = el('note', g4, px({ left: 130, top: 730, width: 400, height: 218, fontWeight: 500 })); el('', plan4, px({ left: 28, top: 20, fontSize: 25, color: 'var(--mut)', whiteSpace: 'nowrap' }), T.planT);
const ROWS = [['codex', 24.9], ['agy', 24.5], ['dsh', 26.6]].map(([k], i) => { const r = el('', plan4, px({ left: 28, top: 64 + i * 46, fontSize: 30, whiteSpace: 'nowrap' })); const box = el('', r, px({ left: 0, top: 8, width: 28, height: 28, borderRadius: 8, border: '3px solid #c9c8c3' })), tick = el('', r, px({ left: 0, top: 8, width: 28, height: 28, borderRadius: 8, background: 'var(--ok)', color: '#fff', fontSize: 21, lineHeight: 28, textAlign: 'center' }), '✓'); el('', r, px({ left: 46, top: 0 }), T.steps[i]); const w = el('ic', r, px({ left: 296, top: 4, width: 36, height: 36 })); icon(w, { agy: 'antigravity' }[k] || k); return { r, tick, box }; });
const card = y => el('win', g4, px({ left: 1120, top: y - 116, width: 680, height: 232 }));
// Codex：由粗到细显影的真图
const cA = card(NODE.codex[1]), cv = document.createElement('canvas'); cv.width = 1360; cv.height = 464; cv.style.cssText = 'left:0;top:0;width:680px;height:232px'; cA.append(cv); const cx = cv.getContext('2d'), tiny = document.createElement('canvas'), tx = tiny.getContext('2d');
const drawHero = k => { const n = [0, 10, 18, 34, 60, 110, 200, 0][Math.min(7, Math.floor(k * 8))], sh = hero.width * 464 / 1360, sy = hero.height * .36; cx.clearRect(0, 0, 1360, 464); if (k <= 0) return; if (k >= 7 / 8) { cx.imageSmoothingEnabled = true; cx.drawImage(hero, 0, sy, hero.width, sh, 0, 0, 1360, 464); return; }
  const w = Math.max(n, 4), h = Math.max(1, Math.round(w * 464 / 1360)); tiny.width = w; tiny.height = h; tx.drawImage(hero, 0, sy, hero.width, sh, 0, 0, w, h); cx.imageSmoothingEnabled = false; cx.drawImage(tiny, 0, 0, 1360, 464); };
// Antigravity：三个标题里挑一个
const cB = card(NODE.agy[1]), LN = T.lines.map((x, i) => { const r = el('', cB, px({ left: 36, top: 24 + i * 62, fontSize: i === 2 ? 36 : 32, lineHeight: 56, whiteSpace: 'nowrap', fontWeight: 500 }), x); r.st = el('', r, px({ left: -6, top: 28, height: 4, background: '#8c8d93', width: 0 })); return r; });
// DeepSeek：页面骨架一块块搭起来
const cD = card(NODE.dsh[1]), code = el('mono', cD, px({ left: 30, top: 24, fontSize: 21, lineHeight: 36, whiteSpace: 'pre', color: 'var(--mut)' })), CODE = '<nav />\n<section class="hero">\n  <h1 />\n  <a class="buy" />\n</section>'; el('', cD, px({ left: 370, top: 0, width: 310, height: 232, background: '#f3f2ee' }));
const BL = [[392, 20, 266, 20], [392, 54, 266, 156], [410, 78, 104, 18], [410, 106, 78, 18], [410, 148, 70, 26]].map(([x, y, w, h], i) => el('', cD, px({ left: x, top: y, width: w, height: h, borderRadius: 6, background: ['#dcdbd6', '#b9cbd0', '#fff', '#fff', 'var(--dsh)'][i] })));
const w4 = { codex: mkWire(wsvg, NODE.claude, NODE.codex, '#c96a42'), agy: mkWire(wsvg, NODE.claude, NODE.agy, '#c96a42'), dsh: mkWire(wsvg, NODE.claude, NODE.dsh, '#c96a42') };
const HEX = { codex: '#12916f', agy: '#1a73e8', dsh: '#3f5fe0' }, BC = { codex: 'codex', agy: 'antigravity', dsh: 'dsh' };
const GO = { codex: [19, 20.4], agy: [19.22, 20.5], dsh: [19.44, 20.9] }, BK = { agy: [24.1, 25.4], codex: [24.7, 26.1], dsh: [25.5, 26.9] };
const outB = {}, inB = {}; for (const k in GO) { outB[k] = bird(g4, 'claude'); inB[k] = bird(g4, BC[k]); }
const sp4 = [0, 1, 2].map(() => el('capsule', g4));
// 拼好的新品页
const page = el('win', S4, px({ left: 300, top: 208, width: 1320, height: 800, borderRadius: 22, transformOrigin: '30px 352px' })), pin = el('', page, px({ left: 0, top: 0, width: 1320, height: 800 }));
const pImg = el('', pin, px({ left: 0, top: 84, width: 1320, height: 716, background: 'url(assets/hero.jpg) 50% 60%/cover' })), pNav = el('', pin, px({ left: 0, top: 0, width: 1320, height: 84, background: '#fbf6ea' }));
el('', pNav, px({ left: 48, top: 22, fontSize: 30, fontWeight: 700, color: '#14403f', whiteSpace: 'nowrap' }), T.shop); el('t', pNav, px({ position: 'absolute', right: 48, top: 27, fontSize: 23, color: '#14403f', whiteSpace: 'nowrap', display: 'flex', gap: 56 }), T.nav.map(x => `<span>${x}</span>`).join(''));
const pH = el('', pin, px({ left: 64, top: 220, fontSize: zh ? 82 : 66, lineHeight: zh ? 108 : 84, fontWeight: 700, color: '#fdf3df', whiteSpace: 'pre' }), T.h1), pS = el('', pin, px({ left: 66, top: zh ? 462 : 410, fontSize: 28, color: '#f3e4c8', whiteSpace: 'nowrap' }), T.sub), pB = el('', pin, px({ left: 66, top: zh ? 540 : 490, padding: '16px 38px', borderRadius: 40, background: '#d9683a', color: '#fff8ea', fontSize: 28, fontWeight: 600, whiteSpace: 'nowrap' }), T.buy);
const m3 = cap(S4, T.map3, 62, 84), m4 = cap(S4, T.map4, 62, 84);
const rev = el('win', S4, px({ left: 1310, top: 290, width: 510, height: 470, borderRadius: 24 })), rIc = el('ic', rev, px({ left: 26, top: 20, width: 96, height: 84 })); icon(rIc, 'claude', 'clawd-working-conducting');
el('', rev, px({ left: 136, top: 28, fontSize: 32, fontWeight: 650, whiteSpace: 'nowrap' }), 'Claude Code'); const rSt = el('', rev, px({ left: 136, top: 70, fontSize: 24, color: 'var(--mut)', whiteSpace: 'nowrap' }), T.rev);
const RC = T.chk.map((x, i) => { const r = el('', rev, px({ left: 30, top: 140 + i * 76, width: 450, height: 62, borderRadius: 14, background: '#f6f5f1' })), k = el('', r, px({ left: 14, top: 15, width: 32, height: 32, borderRadius: 16, color: '#fff', fontSize: 22, lineHeight: 32, textAlign: 'center', fontWeight: 700 })), tx = el('', r, px({ left: 60, top: 12, fontSize: zh ? 28 : 26, lineHeight: 38, whiteSpace: 'nowrap', fontWeight: 500 }), x); return { r, k, tx }; });
const rFix = el('mono', rev, px({ left: 34, top: 388, fontSize: 23, color: 'var(--claude)', whiteSpace: 'nowrap' }));
const mark = el('', pin, px({ border: '5px solid var(--red)', borderRadius: 18 })), scan = el('', pin, px({ left: 0, top: 84, width: 1320, height: 5, background: 'var(--claude)', boxShadow: '0 -40px 60px 10px rgba(201,106,66,.28)' }));
const msg = el('note', S4, px({ left: 420, top: 850, width: 1080, height: 150, borderRadius: 26, fontSize: 33, lineHeight: 50, fontWeight: 500 })); icon(el('ic', msg, px({ left: 34, top: 43, width: 62, height: 62 })), 'claude'); el('t', msg, px({ position: 'absolute', left: 128, top: 24, whiteSpace: 'nowrap' }), T.deliver);
function s4(t) {
  m1.play(t, 17.9, 24.9); m2.play(t, 25.2, 27.75); m3.play(t, 28.2, 31.7); m4.play(t, 32, 99);
  const fade = 1 - seg(t, 27.3, 27.7); g4.style.opacity = fade;
  for (const k in nodes) { const n = nodes[k], a = k === 'claude' ? seg(t, 17.3, 17.6) : seg(t, GO[k][0] - .75, GO[k][0] - .3, out), hits = k === 'claude' ? Object.values(BK).map(x => x[1]) : [GO[k][1]], arr = hits.reduce((m, h) => Math.max(m, t > h ? 1 - seg(t, h, h + .4, out) : 0), 0);
    at(n.g, 0, 0, (k === 'claude' ? 1 : mix(.7, 1, a)) * (1 + arr * .07), 0, a);
    const run = k === 'claude' ? t < 26.9 : t > GO[k][1] && t < BK[k][0]; n.ring.style.opacity = run ? .35 + .35 * Math.sin(t * 6) ** 2 : 0; if (n.work) { n.work.style.opacity = run ? 1 : 0; n.I.style.opacity = run ? 0 : 1; } }
  const pa = seg(t, 17.8, 18.3, out); at(plan4, 0, (1 - pa) * 40, 1, 0, pa);
  ['codex', 'agy', 'dsh'].forEach((k, i) => { const R0 = ROWS[i], q = seg(t, 18 + i * .16, 18.4 + i * .16, out); R0.r.style.opacity = q; R0.r.style.marginLeft = (1 - q) * 24 + 'px'; const d = seg(t, BK[k][1], BK[k][1] + .25, out); R0.tick.style.opacity = d; R0.tick.style.transform = `scale(${mix(.4, 1, d)})`;
    const w = w4[k], [a, b] = GO[k], [c, e] = BK[k], back = t > c, k1 = seg(t, a, b), k2 = seg(t, c, e); w.l.setAttribute('stroke', back ? HEX[k] : '#c96a42'); w.l.setAttribute('stroke-dashoffset', back ? -w.l.len * (1 - k2) : w.l.len * (1 - k1)); w.l.style.opacity = t > a ? 1 : 0; w.g.style.opacity = seg(t, a - .5, a - .1);
    for (const [bd, s0, e0, bk] of [[outB[k], a, b, 0], [inB[k], c, e, 1]]) { const q = seg(t, s0, e0, x => x < .5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2), p = w.pos(bk ? 1 - q : q); at(bd, p[0], p[1] - 74 * Math.sin(Math.PI * q) ** .5, 1, 0, t > s0 && t < e0 ? 1 : 0); bd.firstChild.style.transform = bk ? 'scaleX(-1)' : ''; }
    // 一拆三
    const s1 = seg(t, 18.35, 18.6, out), s2 = seg(t, 18.6, 18.95, out); at(sp4[i], NODE.claude[0] + 136 * s1, NODE.claude[1] + (i - 1) * 58 * s2, .8 * s1, 0, t > 18.35 && t < a + .1 ? 1 : 0);
    const cc = [cA, cB, cD][i], ca = seg(t, b - .1, b + .4, out); at(cc, (1 - ca) * -40, 0, mix(.96, 1, ca), 0, ca); });
  drawHero(clamp((t - 20.7) / 2.9)); cv.style.opacity = t > 20.7 ? 1 : 0;
  LN.forEach((r, i) => { const q = seg(t, 20.9 + i * .55, 21.3 + i * .55, out); r.style.opacity = q * (i < 2 ? 1 - .6 * seg(t, 22.7, 23) : 1); r.st.style.width = i < 2 ? `calc(${seg(t, 22.6 + i * .18, 22.9 + i * .18) * 100}% + 12px)` : 0; r.st.style.opacity = t > 22.6 ? 1 : 0; if (i === 2) { const h = seg(t, 23.1, 23.4, out); r.style.color = h > .5 ? 'var(--agy)' : ''; r.style.fontWeight = h > .5 ? 650 : 500; } });
  code.textContent = CODE.slice(0, Math.floor(clamp((t - 21.2) / 2.8) * CODE.length)); BL.forEach((b, i) => { const q = seg(t, 21.8 + i * .5, 22.2 + i * .5, out); b.style.opacity = q; b.style.transform = `scale(${mix(.8, 1, q)})`; });
  const g = seg(t, 27.25, 27.95, out), rv = seg(t, 28.15, 28.75), dl = seg(t, 31.95, 32.55), side = rv * (1 - dl);
  // 验收时页面让到左边，交付时回到中间
  at(page, -232 * side, mix(0, 18, side) - 30 * dl, mix(.12, 1, g) * mix(mix(1, .82, side), .8, dl), 0, seg(t, 27.25, 27.45)); page.style.transformOrigin = t < 28.15 ? '30px 352px' : dl > 0 ? '660px 0px' : '660px 400px'; if (t >= 28.15 && dl > 0) page.style.transform = `translate(${mix(-232, 0, dl)}px,${mix(90, 0, dl)}px) scale(${mix(.82, .78, dl)})`;
  pImg.style.clipPath = `inset(${(1 - seg(t, 27.5, 28.05)) * 100}% 0 0 0)`; pImg.style.backgroundSize = 'auto ' + mix(104, 109, clamp((t - 27.5) / 6.5)) + '%';
  [[pH, 27.75], [pS, 27.9], [pB, 28]].forEach(([e, s0]) => { const q = seg(t, s0, s0 + .4, out); at(e, 0, (1 - q) * 30, 1, 0, q); });
  // 按钮一开始压着副标题，31 秒整落到对的位置
  const by = zh ? 540 : 490, fx0 = seg(t, 30.72, 31, out), off = -76 * (1 - fx0); pB.style.transform = `translate(${40 * (1 - fx0)}px,${off + parseFloat(pB.style.transform.split(',')[1] || 0)}px)`;
  at(mark, 0, 0, 1 + .3 * (1 - seg(t, 29.75, 30, out)), 0, seg(t, 29.75, 29.9) * (1 - seg(t, 31.35, 31.6))); mark.style.borderColor = t > 31 ? 'var(--ok)' : 'var(--red)'; Object.assign(mark.style, px({ left: 88 + (t > 30.72 ? -40 * fx0 : 0), top: by - 92 + 76 * fx0, width: zh ? 200 : 220, height: 98 }));
  at(scan, 0, 700 * seg(t, 28.7, 29.75, x => x), 1, 0, seg(t, 28.7, 28.85) * (1 - seg(t, 29.65, 29.8)));
  at(rev, 60 * (1 - rv) + 60 * dl, 0, 1, 0, rv * (1 - seg(t, 31.95, 32.2)));
  RC.forEach((c, i) => { const s0 = [28.95, 29.3, 29.75][i], q = seg(t, s0, s0 + .3, out), bad = i === 2 && t < 31; c.r.style.opacity = q; c.r.style.transform = `translateY(${(1 - q) * 16}px)`; c.k.textContent = bad ? '!' : '✓'; c.k.style.background = bad ? 'var(--red)' : 'var(--ok)'; if (i === 2) { c.tx.textContent = bad ? T.chk[2] : T.fixd; c.r.style.background = bad ? '#fdecea' : '#e9f6ef'; } });
  rFix.textContent = t > 30.15 && t < 31 ? T.fixing + '.'.repeat(1 + Math.floor(t * 6) % 3) : ''; rSt.textContent = T.rev;
  const ms = seg(t, 32.35, 32.85, out); at(msg, 0, (1 - ms) * 60, 1, 0, ms);
}

// —— 鸽子转场：放大的像素鸽横穿画面，身后一格格换成下一场 ——
const big = bird(over, 'claude'), WR = 12;
const wipe = (S, t, a, b) => { const k = clamp((t - a) / (b - a)); if (k >= 1) { S.style.clipPath = ''; return; } const X = mix(-500, 2500, k), e = Array.from({ length: WR }, (_, r) => Math.floor((X - 120 - Math.abs(r - 5.5) * 46 - rnd(r + 3) * 220) / 60) * 60); let d = '0px 0px'; e.forEach((x, r) => { const v = clamp(x, 0, 1920); d += `,${v}px ${r * 90}px,${v}px ${(r + 1) * 90}px`; }); S.style.clipPath = `polygon(${d},0px 1080px)`; };
const WIPES = [[33.85, 34.7, 'claude'], [39.55, 40.4, 'claude']];
function s0(t) {
  fx.clearRect(0, 0, 1920, 1080); let on = 0;
  for (const [a, b] of WIPES) { const k = (t - a) / (b - a); if (k < -.05 || k > 1.25) continue; const X = mix(-500, 2500, clamp(k)), Y = 540 + Math.sin(k * 5) * 46; if (k > 0 && k < 1) { on = 1; at(big, X, Y, 5.4, -4 + Math.sin(k * 6) * 4); big.cap.style.opacity = 1; }
    for (let i = 0; i < 90; i++) { const kk = rnd(i + 400) * 1.02, age = (k - kk) * (b - a); if (age < 0 || age > .42) continue; const x0 = mix(-500, 2500, kk) - 260 - rnd(i + 90) * 200, y0 = 540 + (rnd(i + 210) - .5) * 940, z = [16, 24, 36][i % 3] * (1 - age / .42); fx.fillStyle = ['#c96a42', '#e08a66', '#e3262a', '#242426', '#3fc7a4', '#8ab4f8'][i % 6]; fx.fillRect(Math.round((x0 - age * 260) / 6) * 6, Math.round(y0 / 6) * 6, z, z); } }
  big.style.opacity = on;
}

// —— 5 刘海：灯条、信鸽抛物线、展开的面板都照产品原样 ——
const S5 = scene(), wall = el('', S5, { inset: 0, background: 'linear-gradient(140deg,#c9d3ee 0%,#dccfe6 45%,#efd3cf 100%)' });
const mbar = el('', S5, px({ left: 0, top: 0, width: 1920, height: 100, background: 'rgba(255,255,255,.22)' })); el('', mbar, px({ left: 44, top: 30, fontSize: 32, fontWeight: 700, whiteSpace: 'nowrap' }), 'Claude Code'); el('', mbar, px({ right: 44, top: 30, fontSize: 32, fontWeight: 500, whiteSpace: 'nowrap' }), '10:42');
const NT = el('notch', S5), BARS = ['claude', 'codex', 'agy', 'dsh'].map(k => { const b = el('', S5, px({ height: 10, borderRadius: 6, transformOrigin: '50% 0' })); b.style.background = COL[k]; b.k = k; return b; });
const ears = el('', NT, px({ left: 0, top: 0, width: 912, height: 109 })), PIP = ['claude', 'codex', 'agy', 'dsh'].map((k, i) => el('', ears, px({ left: 34 + i * 41, top: 41, width: 27, height: 27, borderRadius: 14, background: COL[k] })));
const nOut = el('', ears, px({ right: 40, top: 32, fontSize: 38, lineHeight: 46, color: '#c9cbd2', whiteSpace: 'nowrap' }));
const PS = 2.35, shot = (n, h) => { const i = new Image(); i.src = `assets/ui/${n}-${L}.png`; Object.assign(i.style, px({ left: 0, top: 0, width: 440 * PS, height: h * PS })); return i; };
const pan = el('', NT, px({ left: 0, top: 0, width: 440 * PS, height: 760 })), SH = [shot('notch-0', 314.5), shot('notch-1', 314.5), shot('notch-2', 314.5)]; SH.forEach(i => pan.append(i));
const c5a = cap(S5, T.glance, 850, 88), cur5 = el('', S5, { zIndex: 3 }, cursorSVG);
const NF = [['claude', 'codex', 34.75], ['claude', 'agy', 35.1], ['claude', 'dsh', 35.45], ['agy', 'claude', 36.15]].map(([a, b, t]) => ({ a, b, t, d: 1.15, e: bird(S5, { agy: 'antigravity' }[a] || a) })), last5 = bird(S5, 'claude');
function s5(t) {
  wipe(S5, t, ...WIPES[0]);
  const k = seg(t, 37.2, 37.6, out) * (1 - seg(t, 39, 39.3)), w = mix(912, 440 * PS, k), h = mix(109, 314.5 * PS, k), X0 = 960 - w / 2;
  Object.assign(NT.style, px({ left: X0, top: 0, width: w, height: h, borderRadius: `0 0 ${mix(34, 62, k)}px ${mix(34, 62, k)}px` })); pan.style.left = (w - 440 * PS) / 2 + 'px'; pan.style.opacity = seg(k, .55, 1, x => x); ears.style.left = (w - 912) / 2 + 'px'; ears.style.opacity = 1 - seg(k, 0, .4, x => x);
  SH[0].style.opacity = 1; SH[1].style.opacity = seg(t, 37.95, 38.08); SH[2].style.opacity = seg(t, 38.45, 38.58);
  const out5 = [34.75, 35.1, 35.45].filter(x => t > x + .2).length - (t > 39 ? 3 : 0); nOut.textContent = out5 > 0 ? '➤ ' + out5 : ''; PIP.forEach((p, i) => { const s = [0, 35.9, 36.25, 36.6][i]; p.style.opacity = t > s ? .6 + .4 * Math.sin(t * 3.9 + i) : .22; });
  const bw = (w - 110) / 4, bx = i => X0 + 55 + i * bw + bw / 2; BARS.forEach((b, i) => { let f = 0; for (const x of NF) { if (x.a === b.k) f = Math.max(f, t > x.t ? 1 - clamp((t - x.t) / .3) : 0); if (x.b === b.k) f = Math.max(f, t > x.t + x.d ? 1.3 * (1 - clamp((t - x.t - x.d) / .5)) : 0); } Object.assign(b.style, px({ left: bx(i) - bw / 2 + 5, width: bw - 10, top: h + 4 })); b.style.transform = `scaleY(${1 + f * 1.8})`; b.style.filter = `brightness(${1 + f * .4})`; const s = [0, 35.9, 36.25, 36.6][i]; b.style.opacity = t > s ? .75 + .25 * Math.sin(t * 3.9 + i) : .35; });
  // 和 web/src/views/hud.js 的 flyNotch 同一条抛物线
  const ix = { claude: 0, codex: 1, agy: 2, dsh: 3 };
  for (const x of NF) { const xa = bx(ix[x.a]), dx = bx(ix[x.b]) - xa, dep = Math.max(250, Math.abs(dx) * .72), P = u => [xa + dx * u, h + 14 + dep * 4 * u * (1 - u)], u = (t - x.t) / x.d, tilt = Math.atan2(dep * 4 * (1 - 2 * u), Math.abs(dx)) * 180 / Math.PI * .6;
    at(x.e, ...P(clamp(u)), 1.15, 0, u > 0 && u < 1 && k < .1 ? 1 : 0); x.e.style.transform += ` scaleX(${dx < 0 ? -1 : 1}) rotate(${tilt}deg)`;
    if (k < .1) for (let j = 1; j < 24; j++) { const uj = j / 24, age = (u - uj) * x.d; if (age < 0 || age > .7) continue; const [tx0, ty0] = P(uj); fx.globalAlpha = 1 - age / .7; fx.fillStyle = COL[x.a]; fx.fillRect(tx0 - 5, ty0 - 5, 11, 11); } fx.globalAlpha = 1; }
  c5a.play(t, 34.65, 39.35);
  const m0 = seg(t, 36.6, 37.15), m1 = seg(t, 37.5, 38.1); at(cur5, mix(mix(1500, 1040, m0), 1560, m1), mix(mix(700, 80, m0), 620, m1), 1, 0, seg(t, 36.5, 36.7) * (1 - seg(t, 38.9, 39.1)));
  const f = seg(t, 39.05, 39.65, inn), p = quad([960, 70], [700, 620], [-420, 560], f); at(last5, p[0], p[1], mix(1.1, 5, f), 0, t > 39.05 && t < 39.68 ? 1 : 0); last5.firstChild.style.transform = 'scaleX(-1)';
}

// —— 6 真实界面：频道时间线 ——
const S6 = scene(), pic = (n, h) => { const w = el('', S6, px({ left: 0, top: 0, width: 1320, height: h, transformOrigin: '0 0' })); const i = new Image(); i.src = `assets/ui/${n}-${L}.png`; Object.assign(i.style, px({ left: 0, top: 0, width: 1320, height: h })); w.append(i); return w; };
const A6 = pic('channel', 850), cov = el('', A6, px({ left: 206, width: 845, background: '#fcfcfa' })), bar6 = el('', S6, px({ left: 0, top: 820, width: 1920, height: 260, background: 'var(--paper)', borderTop: '1px solid var(--line)' })), u1 = cap(S6, T.chan, 890, 88);
function s6(t) {
  wipe(S6, t, ...WIPES[1]); const z = seg(t, 40.3, 41.5, out), s = mix(1.45, 2.05, z) + (t - 40) * .012, cxx = mix(660, 640, z), cy = mix(300, 238, z), sl = seg(t, 44, 44.6);
  A6.style.transform = `translate(${960 - cxx * s}px,${410 - cy * s}px) scale(${s})`; const r = clamp((t - 40.7) / 2) * 6, row = Math.floor(r), y = 138 + (row + seg(r - row, 0, .55)) * 40; Object.assign(cov.style, px({ top: y, height: Math.max(0, 640 - y) })); cov.style.opacity = 1 - seg(t, 42.7, 42.95);
  u1.play(t, 40.55, 43.9); S6.style.transform = `translateX(${-1920 * sl}px)`;
}

// —— 7 分派规则和额度备选 ——
const S6b = scene(), r1 = cap(S6b, T.r1, 70, 92), r2 = cap(S6b, T.r2, 70, 92), rsv = el('', S6b, px({ left: 0, top: 0 })); rsv.innerHTML = '<svg width="1920" height="1080" fill="none" stroke-linecap="round"></svg>';
const RY = [325, 515, 705, 895], RA = ['claude', 'codex', 'agy', 'dsh'], RN = ['Claude Code', 'Codex', 'Antigravity', 'DeepSeek'], QV = [62, 34, 78, null];
const rw = RY.map((y, i) => mkWire(rsv.firstChild, [640, y], [1240, y], `var(--${RA[i]})`)), rfb = mkWire(rsv.firstChild, [640, RY[1]], [1240, RY[2]], 'var(--red)');
const pill = RY.map((y, i) => { const e = el('note', S6b, px({ left: 180, top: y - 56, width: 460, height: 112, borderRadius: 24, fontSize: zh ? 38 : 35, lineHeight: 72, fontWeight: 600, whiteSpace: 'nowrap', paddingLeft: 36 }), T.rules[i]); return e; });
const ag = RY.map((y, i) => { const e = el('note', S6b, px({ left: 1240, top: y - 66, width: 500, height: 132, borderRadius: 26 })); icon(el('ic', e, px({ left: 28, top: 34, width: 62, height: 62 })), { agy: 'antigravity' }[RA[i]] || RA[i]); el('', e, px({ left: 114, top: 20, fontSize: 32, fontWeight: 600, whiteSpace: 'nowrap' }), RN[i]); if (QV[i] == null) { el('', e, px({ left: 114, top: 70, fontSize: 26, color: 'var(--mut)', whiteSpace: 'nowrap' }), T.meter); return e; }
  const tr = el('', e, px({ left: 114, top: 86, width: 250, height: 14, borderRadius: 7, background: '#e9e8e4' })); e.f = el('', tr, px({ left: 0, top: 0, height: 14, borderRadius: 7 })); e.v = el('', e, px({ left: 384, top: 72, fontSize: 28, fontWeight: 600, whiteSpace: 'nowrap' })); return e; });
const fbTag = el('key', S6b, px({ left: 880, top: 588, background: 'var(--red)' }), T.fb), rc = [0, 1, 2, 3, 4, 5].map(() => el('capsule', S6b));
function s6b(t) {
  S6b.style.transform = `translateX(${1920 * (1 - seg(t, 44, 44.6))}px) translateY(${-1080 * seg(t, 50.52, 51.12)}px)`; r1.play(t, 44.4, 47.1); r2.play(t, 47.35, 60);
  RY.forEach((y, i) => { const a = seg(t, 44.35 + i * .09, 44.85 + i * .09, out); at(pill[i], (1 - a) * 80, 0, 1, 0, a); at(ag[i], (1 - a) * 160, 0, 1, 0, a); const k = seg(t, 45 + i * .12, 45.6 + i * .12); rw[i].l.setAttribute('stroke-dashoffset', rw[i].l.len * (1 - k)); rw[i].g.style.opacity = 0; if (i === 1) rw[i].l.style.opacity = 1 - .82 * seg(t, 48, 48.3); });
  const q = Math.round(mix(34, 8, seg(t, 46.9, 48, x => x))); QV.forEach((v, i) => { if (v == null) return; const n = i === 1 ? q : v, c = n < 20 ? 'var(--red)' : i === 1 ? '#b9820f' : 'var(--ok)'; ag[i].f.style.width = n * 2.5 + 'px'; ag[i].f.style.background = c; ag[i].v.textContent = n + '%'; ag[i].v.style.color = c; });
  ag[1].style.borderColor = t > 47.8 ? 'var(--red)' : ''; const f = seg(t, 48.15, 48.7); rfb.g.style.opacity = 0; rfb.l.setAttribute('stroke-dashoffset', rfb.l.len * (1 - f)); rfb.l.style.opacity = t > 48.15 ? 1 : 0; at(fbTag, 0, (1 - seg(t, 48.4, 48.8, out)) * 16, 1, 0, seg(t, 48.4, 48.7));
  const run = (c, w, a, d) => { const k = seg(t, a, a + d); const p = w.pos(k); at(c, p[0], p[1], .72, 0, t > a && t < a + d ? 1 : 0); }; [0, 1, 2, 3].forEach(i => run(rc[i], rw[i], 45.7 + i * .14, .95)); run(rc[4], rfb, 48.75, .8); run(rc[5], rfb, 49.55, .8);
  const h = Math.max(...[49.55, 50.35].map(x => t > x ? 1 - seg(t, x, x + .4, out) : 0)); ag[2].style.transform += ` scale(${1 + h * .05})`; ag[2].style.borderColor = t > 49.5 ? 'var(--agy)' : '';
}

// —— 7 收尾 ——
const S7 = scene(), bg7 = el('', S7, { inset: 0, background: 'var(--paper)' }), logo7 = mkLogo(S7); logo7.gap?.setAttribute('fill', '#f6f5f1');
const end = T.end.split('\n').map((s, i) => { const c = cap(S7, s, 290 + i * (zh ? 128 : 132), zh ? 100 : 108); Object.assign(c.style, px({ left: 930, width: 960, textAlign: 'left' })); return c; });
const brand = el('', S7, px({ left: 934, top: 610, fontSize: 38, fontWeight: 600, whiteSpace: 'nowrap' }), T.brand), url = el('', S7, px({ left: 934, top: 688, display: 'flex', alignItems: 'center', gap: 18 })), plat = el('', S7, px({ left: 934, top: 788, display: 'flex', alignItems: 'center', gap: 52, fontSize: 30, fontWeight: 500, color: '#4b4c52', whiteSpace: 'nowrap' }));
const mk = (n, z) => `<span style="position:static;display:block;flex:none;width:${z}px;height:${z}px">${LOGO[n].replace('<svg', '<svg fill="currentColor" style="position:static;display:block;width:100%;height:100%"').replace(/<title>.*?<\/title>/, '')}</span>`;
url.innerHTML = mk('github', 50) + '<span style="position:static;font-size:40px;line-height:50px;white-space:nowrap;border-bottom:5px solid var(--red);padding-bottom:4px">github.com/polang233/pigeon</span>';
plat.innerHTML = T.plat.map((x, i) => `<span style="position:static;display:flex;align-items:center;gap:13px">${i < 2 ? mk(['apple', 'windows'][i], [34, 28][i]) : ''}${x}</span>`).join('');
const drop = el('capsule', S7);
function s7(T0) { const t = T0 - 10;
  S7.style.transform = `translateY(${1080 * (1 - seg(t, 40.52, 41.12))}px)`;
  const s = .68, X = 130, Y = 190; logo7.h.style.transform = `translate(${X}px,${Y}px) scale(${s})`; logo7.h.style.clipPath = `circle(${seg(t, 40.98, 41.5) * 1000}px at 592px 823px)`;
  const k = clamp((t - 40.55) / .45), land = t > 41; at(drop, X + 592 * s, mix(-60, Y + 823 * s, inn(k)), .92, 0, t > 40.5 && t < 41.12 ? 1 : 0);
  flap(logo7, t, land && t < 41.9 ? -18 * Math.abs(Math.sin((t - 41) * Math.PI / .45)) * (1 - (t - 41) / .9) : 0);
  end.forEach((c, i) => c.play(t, 41.05 + i * .35, 99)); [brand, url, plat].forEach((e, i) => { const q = seg(t, 42 + i * .18, 42.5 + i * .18, out); at(e, 0, (1 - q) * 24, 1, 0, q); });
}

const TL = [[S1, s1, 0, 7.47], [S2, s2, 7.47, 11.87], [S3, s3, 11.55, 17.65], [S4, s4, 17.3, 34.7], [S5, s5, 33.85, 40.4], [S6, s6, 39.55, 44.6], [S6b, s6b, 44, 51.12], [S7, s7, 50.5, 99]];
export function seek(at) { const t = toFilm(at); // at 是成片时间，t 是分镜时间
  s0(t);
  for (const [s, f, a, b] of TL) { const v = t >= a && t < b; s.style.visibility = v ? 'visible' : 'hidden'; if (v) f(t); }
  for (const r of roots) for (const a of r.getAnimations()) { a.pause(); a.currentTime = t * 1000; }
}
await Promise.all([...document.images].map(i => i.decode())); await document.fonts.ready;
window.seek = seek; window.DUR = DUR;
if (Q.has('t')) seek(+Q.get('t')); else if (!Q.has('render')) {
  const fit = () => { film.style.transform = `scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`; }; fit(); addEventListener('resize', fit);
  const t0 = performance.now(); const loop = n => { seek(((n - t0) / 1000) % DUR); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
} else seek(0);
window.ready = true;
