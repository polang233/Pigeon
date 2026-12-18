// 界面里的线条小图标和各家 agent 的标志。像素图由 art/brand.js 挂在 window.Pigeon 上。
// 返回的都是 raw()，可以直接插进 html``。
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

// 路径取自 assets/agent-logos.svg。直接内联，避免 WKWebView 跨文件引用 symbol 和渐变。
// MiniMax 和 Gemini 用纯色，同一页多处显示也不需要共享或生成渐变 id。
/* @lobehub/icons-static-svg 1.107.0
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
const LOGOS = {
  minimax: '<path d="M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z" fill="#ec5265" fill-rule="nonzero"/>',
  gemini: '<path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z" fill="#3186ff"/>',
  copilot: '<path d="M19.245 5.364c1.322 1.36 1.877 3.216 2.11 5.817.622 0 1.2.135 1.592.654l.73.964c.21.278.323.61.323.955v2.62c0 .339-.173.669-.453.868C20.239 19.602 16.157 21.5 12 21.5c-4.6 0-9.205-2.583-11.547-4.258-.28-.2-.452-.53-.453-.868v-2.62c0-.345.113-.679.321-.956l.73-.963c.392-.517.974-.654 1.593-.654l.029-.297c.25-2.446.81-4.213 2.082-5.52 2.461-2.54 5.71-2.851 7.146-2.864h.198c1.436.013 4.685.323 7.146 2.864zm-7.244 4.328c-.284 0-.613.016-.962.05-.123.447-.305.85-.57 1.108-1.05 1.023-2.316 1.18-2.994 1.18-.638 0-1.306-.13-1.851-.464-.516.165-1.012.403-1.044.996a65.882 65.882 0 00-.063 2.884l-.002.48c-.002.563-.005 1.126-.013 1.69.002.326.204.63.51.765 2.482 1.102 4.83 1.657 6.99 1.657 2.156 0 4.504-.555 6.985-1.657a.854.854 0 00.51-.766c.03-1.682.006-3.372-.076-5.053-.031-.596-.528-.83-1.046-.996-.546.333-1.212.464-1.85.464-.677 0-1.942-.157-2.993-1.18-.266-.258-.447-.661-.57-1.108-.32-.032-.64-.049-.96-.05zm-2.525 4.013c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zm5 0c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zM7.635 5.087c-1.05.102-1.935.438-2.385.906-.975 1.037-.765 3.668-.21 4.224.405.394 1.17.657 1.995.657h.09c.649-.013 1.785-.176 2.73-1.11.435-.41.705-1.433.675-2.47-.03-.834-.27-1.52-.63-1.813-.39-.336-1.275-.482-2.265-.394zm6.465.394c-.36.292-.6.98-.63 1.813-.03 1.037.24 2.06.675 2.47.968.957 2.136 1.104 2.776 1.11h.044c.825 0 1.59-.263 1.995-.657.555-.556.765-3.187-.21-4.224-.45-.468-1.335-.804-2.385-.906-.99-.088-1.875.058-2.265.394zM12 7.615c-.24 0-.525.015-.84.044.03.16.045.336.06.526l-.001.159a2.94 2.94 0 01-.014.25c.225-.022.425-.027.612-.028h.366c.187 0 .387.006.612.028-.015-.146-.015-.277-.015-.409.015-.19.03-.365.06-.526a9.29 9.29 0 00-.84-.044z"/>',
  cline: '<path d="M17.035 3.991c2.75 0 4.98 2.24 4.98 5.003v1.667l1.45 2.896a1.01 1.01 0 01-.002.909l-1.448 2.864v1.668c0 2.762-2.23 5.002-4.98 5.002H7.074c-2.751 0-4.98-2.24-4.98-5.002V17.33l-1.48-2.855a1.01 1.01 0 01-.003-.927l1.482-2.887V8.994c0-2.763 2.23-5.003 4.98-5.003h9.962zM8.265 9.6a2.274 2.274 0 00-2.274 2.274v4.042a2.274 2.274 0 004.547 0v-4.042A2.274 2.274 0 008.265 9.6zm7.326 0a2.274 2.274 0 00-2.274 2.274v4.042a2.274 2.274 0 104.548 0v-4.042A2.274 2.274 0 0015.59 9.6z"/><path d="M12.054 5.558a2.779 2.779 0 100-5.558 2.779 2.779 0 000 5.558z"/>',
  opencode: '<path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"/>',
  windsurf: '<path d="M23.78 5.004h-.228a2.187 2.187 0 00-2.18 2.196v4.912c0 .98-.804 1.775-1.76 1.775a1.818 1.818 0 01-1.472-.773L13.168 5.95a2.197 2.197 0 00-1.81-.95c-1.134 0-2.154.972-2.154 2.173v4.94c0 .98-.797 1.775-1.76 1.775-.57 0-1.136-.289-1.472-.773L.408 5.098C.282 4.918 0 5.007 0 5.228v4.284c0 .216.066.426.188.604l5.475 7.889c.324.466.8.812 1.351.938 1.377.316 2.645-.754 2.645-2.117V11.89c0-.98.787-1.775 1.76-1.775h.002c.586 0 1.135.288 1.472.773l4.972 7.163a2.15 2.15 0 001.81.95c1.158 0 2.151-.973 2.151-2.173v-4.939c0-.98.787-1.775 1.76-1.775h.194c.122 0 .22-.1.22-.222V5.225a.221.221 0 00-.22-.222z"/>',
};

const logo = paths => raw(`<svg class="px agent-logo" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${paths}</svg>`);
const unknown = logo(`<path d="${IC.help}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`);

// 自定义客户端的颜色来自接入目录，只允许色值和内置主题变量进入 style。
export function agentColor(a) {
  const c = Object.hasOwn(AG, a) && AG[a].c;
  return typeof c === 'string' && /^(?:#[0-9a-f]{6}|var\(--[a-z-]+\))$/i.test(c) ? c : 'var(--mut)';
}

export function brand(a) {
  if (a === 'you') return raw('<i class="youmark" aria-hidden="true"></i>');
  if (!a || a === 'unknown' || a === 'other') return unknown;
  if (Object.hasOwn(LOGOS, a)) return logo(LOGOS[a]);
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
