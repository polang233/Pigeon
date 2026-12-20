// 派活产出（docs/CONTRACT.md「派活产出」）：纯逻辑，不碰 DOM（测试见 test/outputs.test.mjs）。
// 任务上的 out：{ files 给人用的那份, outputs 收件箱里的, copied 复制进项目的, raw 原图草稿, dir 收件箱目录 }

export const baseOf = p => String(p || '').split(/[\\/]/).pop() || '';
const IMG = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i;
export const isImage = p => IMG.test(String(p || ''));

// 卡片上给人看的：复制进项目了就是项目里的，没复制就是收件箱里的（旧记录只有 files）。只认绝对路径（应用也只给这些）
const ABS = /^(\/|[A-Za-z]:[\\/])/;
export function shownOf(out) {
  if (!out) return [];
  const list = out.files?.length ? out.files : out.copied?.length ? out.copied : out.outputs || [];
  return [...new Set(list)].filter(p => ABS.test(String(p)));
}
// 缩略图最多几张，多的写 +N；非图片的列文件名
export const THUMBS = 4;
export function outputsView(out) {
  const all = shownOf(out), imgs = all.filter(isImage), other = all.filter(p => !isImage(p));
  return { all, imgs, thumbs: imgs.slice(0, THUMBS), more: Math.max(0, imgs.length - THUMBS), other };
}
// 能不能“复制到项目”：还没复制、收件箱里有
export const canCopy = out => !!out?.outputs?.length && (!out.copied?.length || (!!out.incomplete && out.copied.length < out.outputs.length));

// 派活产出留几天（outputs.keepDays）：没写是 30；0 不留、-1 永久；没开“跑完复制到项目”（codex.imageCopy）时 0 当 30，不然图就没了
export const KEEP_CHOICES = [0, 7, 30, 90, -1];
export function outputsKeep(srv) {
  const o = srv?.outputs || {}, copy = srv?.codex?.imageCopy !== false;
  const raw = o.keepDays, n = Math.round(Number(raw));
  const v = raw === undefined || raw === null || raw === '' || !Number.isFinite(n) ? 30 : n < 0 ? -1 : n;
  return v === 0 && !copy ? 30 : v;
}

// 复制到项目后的一句话里那个目录：项目里的相对路径，不在项目里就用整条
export function copiedDir(copied, cwd = '') {
  const first = (copied || [])[0];
  if (!first) return '';
  const dir = String(first).replace(/[\\/][^\\/]*$/, '');
  const root = String(cwd || '').replace(/[\\/]+$/, '');
  return root && dir.startsWith(root + '/') ? dir.slice(root.length + 1) : dir;
}
