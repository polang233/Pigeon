// Windows 的项目频道由用户选择目录产生。目录不伪装成对话，只有派活后才进入记录。
import { chanIdOf, projectKey, channelsOf, mentionsOf } from '../core/channels.js';
import { pathKey, destinations } from '../core/destination.js';
import { t } from '../i18n.js';

function typedPath() {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'project-dialog';
    dialog.setAttribute('aria-label', t('chan.project.open'));
    const form = document.createElement('form'), label = document.createElement('label');
    label.textContent = t('chan.project.path');
    const input = document.createElement('input');
    input.placeholder = 'C:\\Projects\\Pigeon';
    input.className = 'field2';
    input.autocomplete = 'off';
    input.required = true;
    label.append(input);
    const cancel = document.createElement('button'), submit = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ghost';
    cancel.textContent = t('common.cancel');
    cancel.onclick = () => dialog.close();
    submit.className = 'btn';
    submit.textContent = t('chan.project.open');
    form.onsubmit = e => { e.preventDefault(); dialog.close(input.value.trim()); };
    form.append(label, cancel, submit);
    dialog.append(form);
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue); };
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

function choose() {
  const native = globalThis.chrome?.webview;
  if (!native?.postMessage) return typedPath();
  // 登录、文件夹选择和超时后的旧对话框共用一条原生消息通道。只接收当前请求的回执。
  const id = crypto.randomUUID();
  const prefix = `project:${id}:`;
  return new Promise((resolve, reject) => {
    const done = (path, error = '') => {
      native.removeEventListener('message', reply);
      clearTimeout(timer);
      if (error) reject(Error(t(error))); else resolve(path);
    };
    const reply = e => {
      if (typeof e.data !== 'string' || !e.data.startsWith(prefix)) return;
      const path = e.data.slice(prefix.length);
      if (path === 'busy') return done('', 'chan.project.busy');
      if (path === 'manual') return done(typedPath());
      if (path === 'failed') return done('', 'chan.project.failed');
      done(path);
    };
    const timer = setTimeout(() => done('', 'chan.project.failed'), 180000);
    native.addEventListener('message', reply);
    try { native.postMessage('choose-project:' + id); } catch { done('', 'chan.project.failed'); }
  });
}

export async function openProject(ctx, validate, target, chooser = choose) {
  const { state, ui, m } = ctx;
  if (ui.chan.choosing) return;
  ui.chan.choosing = true;
  try {
    const path = await chooser();
    if (!path) return;
    const project = await validate(path);
    const key = projectKey(project.path);
    if (!key) throw Error(t('chan.destination.missing'));
    const folders = ui.chan.folders ??= [];
    if (!folders.some(p => pathKey(p) === pathKey(project.path))) folders.push(project.path);
    const id = chanIdOf(key);
    const channel = channelsOf(state, ui.chan.extra).find(ch => ch.id === id);
    if (!channel) throw Error(t('chan.destination.missing'));
    const fresh = mentionsOf(state, channel).filter(recipient => recipient.fresh);
    const recipient = target && fresh.find(item => item.k === target);
    if (target && !recipient) throw Error(t('chan.pick.unavailable'));
    // 在空输入框重新选目录时，不沿用上次的收件人。已有草稿不能随目录切换而改投。
    const draft = !!ui.chan.drafts[id]?.trim();
    const pending = !!ui.chan.unchecked[id]?.size;
    const folder = destinations(state,channel,state.home).find(p => pathKey(p.path) === pathKey(project.path));
    if (!folder) throw Error(t('chan.destination.changed'));
    if (!draft && !pending) {
      if (recipient) {
        m.setPicks([{ ...recipient, destinationId:folder.id, picked:true }], id);
      } else {
        m.setPicks([], id);
        if (channel.paths.length > 1) ui.chan.requirePick[id] = true;
      }
    } else if (!pending) {
      // 保留文字，但只有主动重选对象后才能把旧草稿发出去。
      const existing = ui.chan.picks[id] || ui.chan.draftTargets[id] || [];
      if (existing.some(x => x.destinationId !== folder.id || (target && x.k !== target))) {
        m.setPicks([], id);
        ui.chan.requirePick[id] = true;
      }
    }
    ui.chan.mode = 'task';
    m.setChan(id);
    if (ui.view !== 'tasks') m.setView('tasks');
    if (pending) return t('chan.order.checkFirst');
    if (draft && ui.chan.requirePick[id]) return t('chan.project.draft');
    return fresh.length ? '' : t('chan.project.noAgent');
  } finally { ui.chan.choosing = false; }
}
