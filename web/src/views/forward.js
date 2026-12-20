// 只引用一条回信；转交前让用户决定要保留的内容。取消不会清空原有草稿或收件人。
import { html } from '../html.js';
import { t } from '../i18n.js';

const previewLength = 480;
export function excerpt(message, selected = '') {
  const body = String(message || '').trim();
  if (selected.trim() && body.includes(selected.trim())) return selected.trim();
  return Array.from(body).slice(0,previewLength).join('');
}

export function quotedDraft(draft, name, excerpt) {
  const quote = String(excerpt || '').trim().split(/\r\n?|\n/).map(line => '> ' + line).join('\n');
  const before = draft.trimEnd();
  return (before ? before + '\n\n' : '') + t('chan.reply.quote',{name}) + '\n' + quote + '\n@';
}

export function forwardDialog({ name, message, selected, preview, insert, done }) {
  const dialog = document.createElement('dialog');
  dialog.className='ch-forward';
  dialog.setAttribute('aria-labelledby','fwd-title');
  const text = String(message).trim(), part = excerpt(text,selected);
  dialog.innerHTML = html`<form method="dialog">
    <h3 id="fwd-title">${t('forward.title',{name})}</h3>
    <p>${t(preview ? 'forward.partial' : 'forward.scope')}</p>
    <textarea aria-label="${t('forward.content')}" rows="7" spellcheck="false"></textarea>
    <div class="fwd-meta"><small></small>${part!==text ? html`<button class="linkbtn" type="button">${t('forward.all')}</button>` : ''}</div>
    <footer><button class="ghost sm" value="cancel">${t('common.cancel')}</button>
      <button class="btn sm" value="insert">${t('forward.insert')}</button></footer>
  </form>`;
  const input=dialog.querySelector('textarea'), submit=dialog.querySelector('[value="insert"]');
  const measure=()=>{
    dialog.querySelector('small').textContent=t('forward.count',{n:Array.from(input.value).length,total:Array.from(text).length});
    submit.disabled=!input.value.trim();
  };
  input.value=part;
  input.addEventListener('input',measure);
  dialog.querySelector('.linkbtn')?.addEventListener('click',e=>{
    input.value=text;measure();input.focus();e.currentTarget.hidden=true;
  });
  dialog.addEventListener('close',()=>{
    const value=input.value.trim(), use=dialog.returnValue==='insert';
    dialog.remove();done?.();
    if (use && value) insert(value);
  },{once:true});
  document.body.append(dialog);
  measure();
  dialog.showModal();
  input.focus();
  return () => { dialog.returnValue='cancel'; dialog.close(); };
}
