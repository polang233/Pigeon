#!/usr/bin/env node
// 从 @lobehub/icons-static-svg 生成各家标志。网页用 web/src/agent-logos.js，原生刘海读 web/assets/agent-logos.svg。
// 用法：npm pack @lobehub/icons-static-svg 解开后，node tools/agent-logos.mjs <package 目录> <factory-droid.svg>
// Lobe Icons 没有 Factory Droid，用它在 ACP 登记处的图：cdn.agentclientprotocol.com/registry/v1/latest/factory-droid.svg
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Pigeon 里的编号 → [Lobe Icons 的文件名, 画布范围]
const PICK = {
  claude: ['claudecode-color'], codex: ['codex-color'], cursor: ['cursor'], dsh: ['deepseek-color'],
  antigravity: ['antigravity-color'], gemini: ['gemini-color'], windsurf: ['windsurf'], copilot: ['githubcopilot'],
  opencode: ['opencode'], cline: ['cline'], qwen: ['qwen-color'], kilo: ['kilocode'], minimax: ['minimax-color'],
  kimi: ['kimi-color'], qoder: ['qoder-color'], codebuddy: ['codebuddy-color'], goose: ['goose'], vibe: ['mistral-color'],
  kiro: ['kiro-color'], droid: ['droid', '0 0 900 900'], magpie: ['magpie'],
};

// 圆弧的两个标志位常和后面的数字连写（如 0 01-4.45、000 .975）。系统自带的 CoreSVG 有的读错，拆开写
const num = '[-+]?(?:\\d*\\.\\d+|\\d+\\.?)(?:e[-+]?\\d+)?', arc = new RegExp(`\\s*,?\\s*(${num})\\s*,?\\s*(${num})\\s*,?\\s*(${num})\\s*,?\\s*([01])\\s*,?\\s*([01])\\s*,?\\s*(${num})\\s*,?\\s*(${num})`, 'gi');
const spread = d => d.replace(/([aA])([^a-zA-Z]+)/g, (_, c, args) => c + [...args.matchAll(arc)].map(m => m.slice(1).join(' ')).join(' '));
// Codex 的原图是白底方块，花形里的 >_ 是镂空。去掉方块，只在镂空后面垫白，再放大到和别家一样大
const codex = body => '<g transform="translate(-3 -3) scale(1.25)">' + body.replace(/<path [^>]*fill="#fff"\/>/, '<path d="M7 8h10v8H7z" fill="#fff"/>').replace('<defs>', '</g><defs>');

const root = fileURLToPath(new URL('..', import.meta.url));
const [, , dir, droid] = process.argv;
if (!dir || !droid) { console.error('用法：node tools/agent-logos.mjs <@lobehub/icons-static-svg 的目录> <factory-droid.svg>'); process.exit(64); }
const version = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
// 包里不带许可文件，沿用现有图里的那份 MIT 全文，只换版本号
const svgFile = path.join(root, 'web/assets/agent-logos.svg');
const license = readFileSync(svgFile, 'utf8').match(/<!-- @lobehub\/icons-static-svg \S+\n([\s\S]*?SOFTWARE\.)\n/)[1].trim();
const notice = `@lobehub/icons-static-svg ${version}\n${license}\n\ndroid：Factory 的标志，取自 ACP 登记处`;

const symbols = [], entries = [];
for (const [id, [file, box = '0 0 24 24']] of Object.entries(PICK)) {
  const [, attrs, inner] = readFileSync(id === 'droid' ? droid : path.join(dir, 'icons', file + '.svg'), 'utf8').match(/^<svg([^>]*)>([\s\S]*)<\/svg>\s*$/);
  const plain = inner.replace(/<title>.*?<\/title>/, '').replaceAll('></path>', '/>').replaceAll('></stop>', '/>')
    .replace(/ d="([^"]+)"/g, (_, d) => ` d="${spread(d)}"`);
  const body = id === 'codex' ? codex(plain) : plain;
  const paint = ['fill', 'fill-rule'].map(k => attrs.match(new RegExp(`(?:^| )${k}="([^"]*)"`))).filter(Boolean).map(m => m[0]).join('');
  if (/<script|<style|\bon\w+=|https?:|'/.test(body)) throw new Error('不收带脚本、样式或外链的图：' + file);
  symbols.push(`<symbol id="${id}" viewBox="${box}"${paint}>${body}</symbol>`);
  entries.push(`  ${id}: ['${box}', '${paint}', '${body}'],`);
}
writeFileSync(svgFile, `<svg xmlns="http://www.w3.org/2000/svg">\n<!-- ${notice}\n-->\n${symbols.join('\n')}\n</svg>\n`);
writeFileSync(path.join(root, 'web/src/agent-logos.js'), `// 由 tools/agent-logos.mjs 生成，不要手改。每家：[viewBox, 填充属性, 图形]。\n/* ${notice}\n*/\nexport const LOGOS = {\n${entries.join('\n')}\n};\n`);
console.log(`已生成 ${entries.length} 个标志（${version}）`);
