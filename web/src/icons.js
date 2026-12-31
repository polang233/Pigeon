// 界面里的线条小图标和各家 agent 的标志。像素图由 art/brand.js 挂在 window.Pigeon 上。
// 返回的都是 raw()，可以直接插进 html``。
import { LOGOS } from './agent-logos.js';
import { raw, esc } from './html.js';
import { AG, LETTER } from './core/labels.js';

export const svg = d => raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`);

// 键是图标名。mac、win、linux 是操作系统的图标，跟设备 id 无关
export const IC = {
  mac: 'M5 6h14v9H5zM3 18h18',
  win: 'M4 5h16v10H4zM9 19h6M12 15v4',
  linux: 'M4 5h16v11H4zM8 20h8M12 16v4M8 9l2 2-2 2M12 13h3',
  stage: 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v3M12 19v3M2 12h3M19 12h3',
  tasks: 'M5 6h14M5 12h14M5 18h9',
  route: 'M4 12h5c3 0 3-6 6-6h5M9 12c3 0 3 6 6 6h5',
  conn: 'M9 7V3M15 7V3M7 7h10v5a5 5 0 01-10 0zM12 17v4',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  door: 'M6 21V4a1 1 0 011-1h10a1 1 0 011 1v17M3 21h18M14 12h.01',
  hook: 'M14 3v10a5 5 0 01-10 0v-2M4 11l3 3',
  plug: 'M9 7V3M15 7V3M7 7h10v5a5 5 0 01-10 0zM12 17v4',
  puzzle: 'M10 4a2 2 0 114 0v2h4v4h-2a2 2 0 100 4h2v4h-4v-2a2 2 0 10-4 0v2H6v-4h2a2 2 0 100-4H6V6h4z',
  pointer: 'M5 3l13 7-6 1.5L9.5 18zM14 14l5 5',
  term: 'M4 5h16v14H4zM8 10l2 2-2 2M12 14h4',
  bird: 'M3 15c4 0 6-2 8-6l3 2 4-3-1 4 4 2h-6c-2 3-5 4-9 4zM14 9h.01',
  via: 'M6 4v8a4 4 0 004 4h8M15 13l3 3-3 3',
  out: 'M7 17L17 7M9 7h8v8',
  in: 'M17 7L7 17M15 17H7V9',
  plus: 'M12 5v14M5 12h14',
  wand: 'M4 20L14 10M15 4v3M19 6l-2 2M20 10h-3M12 8l4 4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  send: 'M4 12l16-8-6 16-3-7z',
  check: 'M5 12l5 5L20 7',
  unfold: 'M4 10V4h6M20 14v6h-6M4 4l6 6M20 20l-6-6',
  fold: 'M14 4v6h6M10 20v-6H4M20 4l-6 6M4 20l6-6',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  pause: 'M9 5v14M15 5v14',
  play: 'M8 5l11 7-11 7z',
  jump: 'M14 4h6v6M20 4l-9 9M19 14v5H5V5h5',
  key: 'M14.5 4a5.5 5.5 0 00-5.2 7.3L3 17.6V21h3.4v-2h2v-2h2l1.3-1.3A5.5 5.5 0 1014.5 4zM16 8h.01',
  x: 'M6 6l12 12M18 6L6 18',
  gear: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  // 频道：聊天气泡、项目文件夹、@、成员
  chan: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
  folder: 'M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1z',
  at: 'M16 12a4 4 0 10-1.2 2.8M16 8v5a2.5 2.5 0 005 0v-1a9 9 0 10-3.6 7.2',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21a7 7 0 0114 0M17 3.5a4 4 0 010 7M22 21a7 7 0 00-4-6.3',
  note: 'M5 4h14v12l-4 4H5zM15 20v-4h4M8 9h8M8 13h5',
  // 刘海右边那个数前面的图标：等你（举手）、回信（信封）
  hand: 'M8 13V5.5a1.5 1.5 0 013 0V11M11 11V4.5a1.5 1.5 0 013 0V11M14 11V6a1.5 1.5 0 013 0v8a7 7 0 01-7 7h-.5a6 6 0 01-4.7-2.3L3 15.5a1.6 1.6 0 012.5-2L8 16',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  // 设置页的分类
  look: 'M12 3a9 9 0 100 18 2.5 2.5 0 002-4 2 2 0 011.6-3.2H18a3 3 0 003-3A8.6 8.6 0 0012 3zM7.5 11.5h.01M10 7.5h.01M14.5 7.5h.01',
  notch: 'M3 5h18v13H3zM8 5v2a2 2 0 002 2h4a2 2 0 002-2V5',
  bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  shield: 'M12 3l8 3v6c0 4.5-3.2 7.9-8 9-4.8-1.1-8-4.5-8-9V6zM9 12l2 2 4-4',
  info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5h.01',
  data: 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3',
  // 横条的排序、关于页的外链与产品化图标
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  ext: 'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',
  panelRight: 'M4 5h16a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zM15 5v14',
  copy: 'M9 9h10v11H9zM5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1',
  returnTo: 'M9 14l-5-5 5-5M4 9h10a6 6 0 010 12h-1',
  storage: 'M3 6h18v5H3zM3 13h18v5H3zM7 8.5h.01M7 15.5h.01',
  history: 'M3 12a9 9 0 103-6.7L3 8M3 3v5h5M12 7v5l3 2',
  help: 'M12 3a9 9 0 100 18 9 9 0 000-18zM9.2 9a2.8 2.8 0 015.4 1c0 1.8-2.6 2.3-2.6 3.8M12 17.5h.01',
  trash: 'M4 6h16M9 6V4h6v2M7 6v13a1 1 0 001 1h8a1 1 0 001-1V6M10 10v6M14 10v6',
};

export const icon = name => svg(IC[name]);

export const Brand = () => window.Pigeon.Brand;

// 各家实际的标志，由 tools/agent-logos.mjs 从 Lobe Icons 生成（MIT，许可在 agent-logos.js 里）。直接内联，不依赖外部文件。
// 带渐变或蒙版的要靠 id 引用，同一页画很多个会撞 id，所以包成独立的小图。
const frame = (box, paint, body) => `<svg class="px agent-logo" width="24" height="24" viewBox="${box}"${paint} aria-hidden="true">${body}</svg>`;
const logo = body => raw(frame('0 0 24 24', ' fill="currentColor" fill-rule="evenodd"', body));
const drawn = Object.fromEntries(Object.entries(LOGOS).map(([id, [box, paint, body]]) => [id, raw(!body.includes(' id="')
  ? frame(box, paint, body)
  : frame('0 0 24 24', '', `<image width="24" height="24" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"${paint}>${body}</svg>`).replace(/[()]/g, c => c === '(' ? '%28' : '%29')}"/>`))]));
const unknown = logo(`<path d="${IC.help}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`);

// 自定义客户端的颜色来自接入目录，只允许色值和内置主题变量进入 style。
export function agentColor(a) {
  const c = Object.hasOwn(AG, a) && AG[a].c;
  return typeof c === 'string' && /^(?:#[0-9a-f]{6}|var\(--[a-z-]+\))$/i.test(c) ? c : 'var(--mut)';
}

export function brand(a) {
  if (a === 'you') return raw('<i class="youmark" aria-hidden="true"></i>');
  if (!a || a === 'unknown' || a === 'other') return unknown;
  if (Object.hasOwn(drawn, a)) return drawn[a];
  const art = globalThis.window?.Pigeon?.Brand;
  const pixel = Object.hasOwn(art?.ART || {}, a) && art.svg?.(a);
  if (pixel) return raw(pixel);

  const letter = Object.hasOwn(LETTER, a) && LETTER[a];
  const name = Object.hasOwn(AG, a) && AG[a].name;
  const label = String(letter || name || String(a).replace(/^x-/, '')).replace(/[\s\p{Cf}]/gu, '');
  const letters = Array.from(label).slice(0, 2).join('');
  if (!letters) return unknown;
  return raw(`<i class="agmono" style="--c:${agentColor(a)}" aria-hidden="true">${esc(letters)}</i>`);
}
