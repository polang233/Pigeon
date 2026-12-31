// 安装器从临时副本执行。检查只读，安装目录切换与开始菜单变更共用一份中断恢复记录。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dataDirState, isEntryScript, readMovingMarker, settingsFiles } from '../plugin/scripts/lib/common.mjs';
import { CATALOG, claudeDir, expand, serverName } from '../plugin/scripts/lib/catalog.mjs';
import { jsonFind, tomlFind } from '../plugin/scripts/lib/cfgedit.mjs';
import { replaceFile } from '../plugin/scripts/lib/windows.mjs';

// 安装器只传入系统语言，不依赖可能正在恢复的应用设置或词表。
const message = (hans, hant, en) => process.env.PIGEON_INSTALL_LANG === 'en' ? en
  : process.env.PIGEON_INSTALL_LANG === 'zh-Hant' ? hant : hans;
const marker = '.pigeon-install';
// 第一份本地预览安装器只有文件名清单。只接受经核对的完整包内容，node.path 是安装时生成的。
const legacy = 'd0ae340397950ab35443adb5749c3074c732cb61555c1a0b24a7924223377b5a';
const sha = data => createHash('sha256').update(data).digest('hex');
const sum = file => sha(fs.readFileSync(file));
const stop = (code, message) => { throw Object.assign(new Error(message), { exit: code }); };
const changed = () => stop(11, message('安装目录含新增或修改的文件，或缺少可信清单。请先备份并移出个人文件，手动安装请保留在单独目录。', '安裝目錄有變更或缺少可信清單。請備份並移出個人檔案，手動安裝請使用其他目錄。', 'The install folder changed or its manifest is missing. Back up and move personal files out. Keep manual installs separate.'));
const uncertain = () => stop(14, message('检测到上次中断后文件有变化。已保留现场，请先备份安装目录、.pending 和对应的 .work 目录。', '上次中斷後檔案有變更。請先備份安裝目錄、.pending 和對應的 .work 目錄。', 'Files changed after the interruption. Back up the install folder, .pending and the matching .work folder first.'));
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const exists = file => !!stat(file);
const getJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const same = (a, b) => typeof a === 'string' && path.isAbsolute(a)
  && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const entries = dir => exists(dir) ? fs.readdirSync(dir) : [];

// empty：空目录也列出来（名字以 / 结尾），由调用方判断。不给就当作不认识的内容
function files(root, empty = false) {
  if (!stat(root)?.isDirectory()) changed();
  const items = [];
  function walk(dir) {
    const names = fs.readdirSync(dir);
    if (!names.length) {
      if (!empty || dir === root) changed();
      items.push([path.relative(root, dir).split(path.sep).join('/') + '/', '']);
    }
    for (const name of names) {
      const file = path.join(dir, name), st = stat(file);
      if (st?.isDirectory()) walk(file);
      else if (st?.isFile() && st.nlink === 1) items.push([path.relative(root, file).split(path.sep).join('/'), sum(file)]);
      else changed(); // 不跟随目录联接、符号链接或共享的硬链接。
    }
  }
  walk(root);
  return items.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}
const fingerprint = items => sha(JSON.stringify(items));
export const tree = dir => fingerprint(files(dir, true));
const validHash = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);
const readText = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

function installed(root) {
  const all = files(root, true), actual = all.filter(([name]) => name !== marker);
  const inventory = path.join(root, marker);
  if (!stat(inventory)?.isFile()) changed();
  const raw = readText(inventory).trim();
  let shortcut = null;
  if (!raw.startsWith('{')) {
    const names = raw.split(/\r?\n/).map(n => n.replaceAll('\\', '/')).sort();
    if (JSON.stringify(names) !== JSON.stringify(actual.map(([n]) => n)) ||
        fingerprint(actual.filter(([n]) => n !== 'node.path')) !== legacy ||
        !same(readText(path.join(root, 'node.path')), process.execPath)) changed();
  } else {
    let meta;
    try { meta = JSON.parse(raw); } catch { changed(); }
    if (meta?.format !== 2 || !Array.isArray(meta.files) || (meta.shortcut !== null && !validHash(meta.shortcut))) changed();
    const known = new Map(meta.files);
    if (known.size !== meta.files.length || !['Pigeon.exe', 'Pigeon.Job.exe', 'node.path', 'plugin/scripts/mcp.mjs',
      'windows/server.mjs', 'windows/maintenance.mjs'].every(name => validHash(known.get(name)))) changed();
    // 允许修复缺失文件。已存在的每个文件必须与上次写入时相同。
    // 文件被误删或被杀毒软件隔离后会留下空目录，只认清单里有的目录。
    for (const [name, hash] of actual) {
      if (name.endsWith('/') ? !meta.files.some(([f]) => f.startsWith(name)) : known.get(name) !== hash) changed();
    }
    shortcut = meta.shortcut;
  }
  return { hash: fingerprint(all), shortcut };
}

function data() {
  const file = settingsFiles()[0];
  const settings = exists(file) ? getJson(file) : {};
  if (!settings || Array.isArray(settings) || typeof settings !== 'object') stop(13, message('无法读取本机设置，请先修复。', '無法讀取本機設定，請先修復。', 'Cannot read local settings. Repair them first.'));
  const state = dataDirState(settings);
  if (state.unmounted || (state.configured && !exists(state.dir)) || readMovingMarker()) {
    stop(13, message('数据目录不可用或正在迁移，请先在应用中检查存储状态。', '資料目錄無法使用或正在搬移，請先在信鴿檢查儲存狀態。', 'The data folder is unavailable or moving. Check storage in Pigeon.'));
  }
  return state.dir;
}
function idle() {
  const dir = data(), journal = path.join(dir, 'journal.json'), runs = path.join(dir, 'runs');
  const notes = exists(journal) ? getJson(journal).notes : [];
  if (!Array.isArray(notes)) stop(13, message('任务记录无法读取。', '無法讀取任務記錄。', 'Cannot read task history.'));
  const busy = notes.some(n => !['home', 'refused', 'lost', 'stopped', 'failed'].includes(n.state))
    || entries(path.join(dir, 'running')).some(n => /^\d+\./.test(n))
    || entries(runs).some(n => n.endsWith('.meta.json') && ['running', 'queued', 'waiting'].includes(getJson(path.join(runs, n)).status));
  if (busy) stop(10, message('有未结束的派单或等待中的任务，请先在应用中处理，退出后再试。', '仍有任務執行中或等待中。請先處理任務，退出信鴿後再試。', 'Finish running or pending tasks, quit Pigeon and retry.'));
}

function checkClients(target) {
  const script = path.join(target, 'plugin/scripts/mcp.mjs');
  const references = new Set();
  for (const family of CATALOG) for (const place of family.places) {
    if (!place.file) continue;
    const file = expand(place.file);
    if (!exists(file)) continue;
    const source = readText(file);
    if (!source.trim()) continue;
    // 同名的其他应用入口不能被接管。已有配置即便更换过 node.exe，仍要检查脚本路径。
    const config = place.kind === 'toml' ? tomlFind(source, place.table).values :
      jsonFind(source, place.container, serverName).value;
    const usesScript = Array.isArray(config?.args) && config.args.some(arg => same(arg, script));
    const normalized = source.replaceAll('\\\\', '/').replaceAll('\\', '/').toLowerCase();
    if (usesScript || normalized.includes(script.replaceAll('\\', '/').toLowerCase()))
      references.add(family.name + ' · ' + place.id);
  }
  // Claude Code 的插件直接从安装目录读取，删掉目录前要先在那边移除
  const markets = path.join(claudeDir(), 'plugins/known_marketplaces.json');
  if (exists(markets) && readText(markets).replaceAll('\\\\', '/').replaceAll('\\', '/').toLowerCase()
    .includes(target.replaceAll('\\', '/').toLowerCase() + '"'))
    references.add(message('Claude Code · 插件（在 Claude Code 里运行 /plugin uninstall pigeon@pigeon 和 /plugin marketplace remove pigeon）', 'Claude Code · 外掛（在 Claude Code 執行 /plugin uninstall pigeon@pigeon 和 /plugin marketplace remove pigeon）', 'Claude Code plugin: run /plugin uninstall pigeon@pigeon and /plugin marketplace remove pigeon in Claude Code'));
  if (references.size) stop(12, message('以下客户端还引用当前安装目录，请先在接入页移除或手动改用其他入口，再重试。', '以下用戶端仍在使用安裝目錄，請先移除連線或改用其他入口。', 'Disconnect these clients or change their launch paths before retrying:') + '\n' + [...references].join('\n'));
}

function regularHash(file) {
  const s = stat(file);
  if (!s) return null;
  if (!s.isFile() || s.nlink !== 1) changed();
  return sum(file);
}
function writeNew(file, value) {
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function move(from, to) {
  if (exists(to)) uncertain();
  // 刚退出信鸽时，它的子进程和杀毒扫描可能还占着目录。最多等 10 秒，仍不行就照原样回滚。
  replaceFile(from, to, { limit: 10000 });
}
// 开始菜单可能在另一个盘（用户目录被重定向）。跨盘不能改名，先抄到同一目录的临时文件再换上，最后删原件。
function moveLink(from, to) {
  try { return move(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; }
  const tmp = `${to}.${process.pid}.tmp`;
  try { fs.copyFileSync(from, tmp); move(tmp, to); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  fs.unlinkSync(from);
}
function paths(target, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) uncertain();
  const work = target + '.work-' + id;
  if (!stat(work)?.isDirectory()) uncertain();
  return { work, old: path.join(work, 'old'), next: path.join(work, 'new'), link: path.join(work, 'Pigeon.lnk') };
}

// 只清理本次核对过的那一组文件，不递归删除其他文件。清理被锁时保留副本。
function discard(dir, expected) {
  if (!expected || !exists(dir)) return;
  const list = files(dir);
  if (fingerprint(list) !== expected) uncertain();
  const folders = new Set();
  for (const [name, hash] of list) {
    const file = path.join(dir, name);
    if (regularHash(file) !== hash) uncertain();
    fs.unlinkSync(file);
    for (let parent = path.dirname(file); parent !== dir; parent = path.dirname(parent)) folders.add(parent);
  }
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) fs.rmdirSync(folder);
  fs.rmdirSync(dir);
}
function tidy(tx, record) {
  try {
    discard(tx.old, record.before);
    discard(tx.next, record.after);
    if (record.link && regularHash(tx.link) === record.link) fs.unlinkSync(tx.link);
    fs.rmdirSync(tx.work);
  } catch { /* 不能删除的备份留在原处。安装目录和数据目录都不受影响。 */ }
}

export function recover(target, shortcut) {
  const pending = target + '.pending';
  if (!stat(pending)?.isFile()) uncertain();
  const r = getJson(pending);
  if (r?.format !== 1 || ![r.before, r.after, r.link].every(v => v === null || validHash(v)) ||
      !(r.before || r.after)) uncertain();
  const tx = paths(target, r.id);
  const current = exists(target) ? tree(target) : null;
  const backed = exists(tx.old);
  if (backed && (!r.before || tree(tx.old) !== r.before)) uncertain();
  if (!backed && r.before && current !== r.before) uncertain();
  if (r.link) {
    const liveLink = regularHash(shortcut), savedLink = regularHash(tx.link);
    // 跨盘时两边都在：抄完还没删原件就断了，删掉多出来的那份
    if (r.after && liveLink === r.link && savedLink === r.link) fs.unlinkSync(shortcut);
    else if (r.after && liveLink === r.link && !savedLink) moveLink(shortcut, tx.link);
    else if (!r.after && !liveLink && savedLink === r.link) moveLink(tx.link, shortcut);
    else if (r.after ? savedLink !== r.link : liveLink !== r.link) uncertain();
  }
  if (current && (backed || !r.before)) {
    if (current !== r.after) uncertain();
    move(target, tx.next);
  }
  if (backed) move(tx.old, target);
  if (r.before && tree(target) !== r.before) uncertain();
  fs.unlinkSync(pending);
  tidy(tx, r);
}

// 提交点为删除 .pending。此前断电时只恢复旧版本，下次运行才重新升级。
export function replace(target, shortcut, tx, record, checkpoint = () => {}) {
  const pending = target + '.pending';
  const tmp = path.join(tx.work, 'record');
  writeNew(tmp, record);
  move(tmp, pending);
  try {
    if (record.before) {
      move(target, tx.old);
      checkpoint('backup');
      if (tree(tx.old) !== record.before) uncertain();
    }
    if (record.after) {
      move(tx.next, target);
      checkpoint('activate');
      if (tree(target) !== record.after) uncertain();
    }
    if (record.link) {
      if (record.after) {
        fs.mkdirSync(path.dirname(shortcut), { recursive: true });
        moveLink(tx.link, shortcut);
      } else moveLink(shortcut, tx.link);
      checkpoint('shortcut');
    }
    fs.unlinkSync(pending);
  } catch (error) {
    recover(target, shortcut);
    throw error;
  }
  tidy(tx, record);
}

export function maintain(target, shortcut, id, action) {
  const tx = paths(target, id), pending = target + '.pending';
  let fresh = tree(tx.next), newLink = regularHash(tx.link);
  try {
    if (exists(pending)) {
      idle();
      recover(target, shortcut);
      if (action !== 'recover') stop(15, message('已恢复上次操作前的状态。本次未升级或卸载，请再次运行安装包。', '已復原上次操作，未升級或移除。請重新執行安裝程式。', 'Previous state restored. Run the installer again to update or uninstall.'));
      return;
    }
    if (action === 'recover') stop(16, message('没有未完成的维护记录，安装目录未变更。', '沒有待復原的記錄，安裝目錄未變更。', 'Nothing to recover. The install folder is unchanged.'));
    const remove = action === 'remove';
    if (!remove && action !== 'install') stop(2, message('无效操作。', '無效的操作。', 'Invalid action.'));
    const before = exists(target) ? installed(target) : null;
    if (!before && remove) return;
    const current = regularHash(shortcut);
    const owned = before?.shortcut && current === before.shortcut ? current : null;
    const oldNode = path.join(target, 'node.path');
    if (remove || (before && (!exists(oldNode) || !same(readText(oldNode), process.execPath)))) checkClients(target);
    // 升级时保留原快捷方式。用户改过的快捷方式和之前手动创建的同名文件均不接管。
    if (!remove) {
      writeNew(path.join(tx.next, marker), { format: 2, files: files(tx.next), shortcut: owned || newLink });
      fresh = tree(tx.next);
    }
    idle();
    replace(target, shortcut, tx, { format: 1, id, before: before?.hash || null,
      after: remove ? null : fresh, link: remove ? owned : newLink });
  } finally {
    if (!exists(pending) && exists(tx.work)) tidy(tx, { before: null, after: fresh, link: newLink });
  }
}

if (isEntryScript(import.meta.url)) {
  try {
    if (process.argv[3] !== '--managed') stop(2, message('请通过安装器运行。', '請透過安裝程式執行。', 'Run this through the installer.'));
    let gate = '';
    for await (const chunk of process.stdin) {
      gate += chunk;
      if (gate.length > 16) stop(13, message('未获得维护许可。', '未取得維護許可。', 'Maintenance was not authorized.'));
    }
    if (gate.trim() !== 'start') stop(13, message('安装器已退出，未开始维护。', '安裝程式已結束，未開始維護。', 'The installer exited before maintenance started.'));
    const target = path.join(process.env.LOCALAPPDATA, 'Programs', 'Pigeon');
    const shortcut = path.join(process.env.APPDATA, 'Microsoft/Windows/Start Menu/Programs/Pigeon.lnk');
    const work = fileURLToPath(new URL('../../', import.meta.url));
    const id = path.basename(work).slice('Pigeon.work-'.length);
    if (!same(work, paths(target, id).work)) uncertain();
    maintain(target, shortcut, id, process.argv[2]);
    console.log(message('完成', '完成', 'Done'));
  } catch (err) {
    process.exitCode = err.exit || 13;
    console.log(err.exit ? err.message : message('检查或写入失败，已停止操作。请检查文件锁、客户端配置和存储状态。', '檢查或寫入失敗，已停止。請檢查檔案鎖、用戶端設定與儲存狀態。', 'Operation stopped. Check file locks, client settings and storage.'));
  }
}
