// 把装在本机的 BackdropKit 主题导成“扩展”页的预览素材：node tools/theme-previews.mjs [主题目录]
// 每个时段一张会动的 SVG，每个主题一张缩略图，并更新目录 web/ext/catalog.json 里的主题。只在 Mac 上跑（缩略图用 sips）。
// 新主题先用英文名字，要自己在目录里补上三种语言的名字，再放进想放的那一栏。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { check, load, stamp } from './ext-catalog.mjs';

const from = path.resolve(process.argv[2] || path.join(os.homedir(), '.claude/backdropkit'));
const web = path.resolve(import.meta.dirname, '../web'), out = path.join(web, 'art/themes');
const read = file => import(pathToFileURL(file));

// Sunfield 的画面按当天日出日落连续变化，别的主题分好了时段。这里给它取四个时刻
async function sunfield(hooks) {
  const { SCENE } = await read(path.join(hooks, 'scene.js')), day = await read(path.join(hooks, 'day.js'));
  return [['sunrise', 6], ['day', 9], ['sunset', 17], ['night', 20]].map(([id, start]) => {
    const at = new Date(2026, 8, 22, { sunrise: 6, day: 12, sunset: 18, night: 23 }[id]).getTime();
    return { id, start, ...day.paneAt(at), svg: day.sceneAt(SCENE, at) };
  });
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const cat = load(), before = JSON.stringify(cat);
for (const id of fs.readdirSync(from).filter(x => fs.existsSync(path.join(from, x, 'preview.png'))).sort()) {
  const hooks = path.join(from, id, 'mod/hooks'), file = path.join(hooks, 'theme.js'), old = cat.items[id];
  const moments = fs.existsSync(file) ? (await read(file)).THEME.moments : await sunfield(hooks);
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-z', '300', '480', path.join(from, id, 'preview.png'), '--out', path.join(out, `${id}.jpg`)], { stdio: 'ignore' });
  const keep = f => f?.sha256 || '';
  cat.items[id] = { type: 'scene', name: old?.name || id, acts: ['claude-theme'], url: 'https://github.com/winchxyz/backdropkit', by: 'BackdropKit',
    thumb: { file: `art/themes/${id}.jpg`, sha256: keep(old?.thumb) },
    moments: moments.map(m => {
      const key = m.id || 'all', was = old?.moments.find(y => y.id === key), name = `art/themes/${id}-${key}.svg`;
      fs.writeFileSync(path.join(web, name), m.svg);
      return { id: key, name: was?.name || key, start: m.start || 0, dark: !!m.dark, tint: m.tint, opacity: m.opacity, file: name, sha256: keep(was) };
    }) };
}
fs.writeFileSync(path.join(out, 'README.md'), `# 主题预览

画面来自 BackdropKit 社区项目（https://github.com/winchxyz/backdropkit），各主题包声明的许可是 MIT。不是 Anthropic 出品。

用 \`node tools/theme-previews.mjs\` 从本机装好的主题重新生成。
`);
stamp(cat, JSON.stringify(cat) !== before);
console.log(check().join('\n') || `第 ${load().rev} 版`);
